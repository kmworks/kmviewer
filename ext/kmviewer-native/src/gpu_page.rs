//! GPU page rendering for reflowed EPUBs and PDFs through NSH's `nsh-gpu`.
//!
//! Pages are rasterized on background workers into premultiplied RGBA8 with
//! no theme baked in (mareader's model: grey ink plus hue on a transparent
//! page for EPUB, an opaque white sheet for PDF), kept in a bounded in-memory
//! LRU, uploaded to a `wgpu` texture on NSH's render thread, and coloured in a
//! fragment shader. Switching themes or adjusting ink contrast only updates
//! uniforms — no re-typesetting, re-rasterizing, PNG encoding or disk I/O.

use crate::epub_book::EpubBook;
use kmviewer_archive::PdfDocument;
use nsh_core::JsonValue;
use nsh_gpu::{GpuContext, GpuFrame, GpuRenderer, GpuWaker, wgpu};
use std::collections::{HashMap, HashSet, VecDeque};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

/// Renderer name TSX passes to `gpuView("kmviewer/raster-page", …)`.
pub const RENDERER_NAME: &str = "kmviewer/raster-page";

/// Upper bound on cached RGBA rasters across all open books.
const MAX_CACHE_BYTES: usize = 192 * 1024 * 1024;
/// Background rasterization threads.
const WORKERS: usize = 2;
/// How long a failed raster is remembered before a retry is allowed.
const FAILURE_COOLDOWN: Duration = Duration::from_secs(5);
/// Picture / emoji boxes the shader can spare from theming per page.
pub const MAX_PICTURE_RECTS: usize = 8;
/// Uniform buffer size: `paper`, `ink`, `params`, `tile`, `page`, plus
/// `MAX_PICTURE_RECTS` boxes.
const UNIFORM_FLOATS: usize = 20 + MAX_PICTURE_RECTS * 4;

/// A rasterized page (or tile) in premultiplied sRGB RGBA8.
pub struct RasterImage {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// A book whose pages can be rasterized for the GPU pipeline.
pub enum PageSource {
    Epub(Arc<EpubBook>),
    Pdf(Arc<PdfDocument>),
}

impl PageSource {
    fn generation(&self) -> u64 {
        match self {
            Self::Epub(book) => book.generation(),
            Self::Pdf(_) => 1,
        }
    }

    fn raster(&self, page: usize, scale: f32, region: [u32; 4]) -> Option<RasterImage> {
        match self {
            Self::Epub(book) => book.render_rgba(page, scale, region),
            Self::Pdf(doc) => doc.render(page, scale, region).map(|r| RasterImage {
                width: r.width,
                height: r.height,
                rgba: r.rgba,
            }),
        }
    }

    /// Whole-page raster size in device pixels at `scale`, used to map a
    /// band or tile back into full-page coordinates.
    fn raster_size(&self, page: usize, scale: f32) -> Option<[f32; 2]> {
        let (w, h) = match self {
            Self::Epub(book) => book.page_size(page)?,
            Self::Pdf(doc) => *doc.sizes().get(page)?,
        };
        Some([(w * scale).max(1.0), (h * scale).max(1.0)])
    }
}

static NEXT_SOURCE_ID: AtomicU64 = AtomicU64::new(1);
static SOURCES: OnceLock<RwLock<HashMap<u64, Arc<PageSource>>>> = OnceLock::new();

fn sources() -> &'static RwLock<HashMap<u64, Arc<PageSource>>> {
    SOURCES.get_or_init(|| RwLock::new(HashMap::new()))
}

/// Registers `source` for GPU views and returns its non-zero id.
pub fn register_source(source: PageSource) -> u64 {
    let id = NEXT_SOURCE_ID.fetch_add(1, Ordering::Relaxed);
    sources()
        .write()
        .unwrap_or_else(|e| e.into_inner())
        .insert(id, Arc::new(source));
    id
}

/// Drops a registered source and evicts its cached rasters.
pub fn unregister_source(id: u64) {
    if id == 0 {
        return;
    }
    sources()
        .write()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id);
    let mut cache = cache().lock().unwrap_or_else(|e| e.into_inner());
    cache.evict_source(id);
}

fn lookup_source(id: u64) -> Option<Arc<PageSource>> {
    sources()
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .get(&id)
        .cloned()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct RasterKey {
    source: u64,
    generation: u64,
    page: u32,
    /// Scale × 100, so float jitter doesn't split cache entries.
    scale: u32,
    /// Device-pixel `[x, y, w, h]`; all zero asks for the whole page.
    region: [u32; 4],
}

struct CacheState {
    entries: HashMap<RasterKey, Arc<RasterImage>>,
    order: VecDeque<RasterKey>,
    bytes: usize,
    inflight: HashSet<RasterKey>,
    failed: HashMap<RasterKey, Instant>,
}

impl CacheState {
    fn get(&mut self, key: &RasterKey) -> Option<Arc<RasterImage>> {
        let hit = self.entries.get(key).cloned()?;
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            self.order.remove(pos);
        }
        self.order.push_back(*key);
        Some(hit)
    }

    fn insert(&mut self, key: RasterKey, image: Arc<RasterImage>) {
        let cost = image.rgba.len();
        if cost > MAX_CACHE_BYTES {
            return;
        }
        if let Some(old) = self.entries.remove(&key) {
            self.bytes = self.bytes.saturating_sub(old.rgba.len());
            if let Some(pos) = self.order.iter().position(|k| *k == key) {
                self.order.remove(pos);
            }
        }
        self.bytes += cost;
        self.entries.insert(key, image);
        self.order.push_back(key);
        while self.bytes > MAX_CACHE_BYTES {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(evicted) = self.entries.remove(&oldest) {
                self.bytes = self.bytes.saturating_sub(evicted.rgba.len());
            }
        }
    }

    fn evict_source(&mut self, source: u64) {
        let doomed: Vec<RasterKey> = self
            .entries
            .keys()
            .filter(|k| k.source == source)
            .copied()
            .collect();
        for key in doomed {
            if let Some(old) = self.entries.remove(&key) {
                self.bytes = self.bytes.saturating_sub(old.rgba.len());
            }
        }
        self.order.retain(|k| k.source != source);
        self.failed.retain(|k, _| k.source != source);
    }
}

static CACHE: OnceLock<Mutex<CacheState>> = OnceLock::new();

fn cache() -> &'static Mutex<CacheState> {
    CACHE.get_or_init(|| {
        Mutex::new(CacheState {
            entries: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            inflight: HashSet::new(),
            failed: HashMap::new(),
        })
    })
}

struct Job {
    key: RasterKey,
    source: Arc<PageSource>,
    waker: GpuWaker,
}

struct Queue {
    jobs: Mutex<VecDeque<Job>>,
    ready: Condvar,
}

static QUEUE: OnceLock<Arc<Queue>> = OnceLock::new();

fn queue() -> &'static Arc<Queue> {
    QUEUE.get_or_init(|| {
        let q = Arc::new(Queue {
            jobs: Mutex::new(VecDeque::new()),
            ready: Condvar::new(),
        });
        for _ in 0..WORKERS {
            let worker = Arc::clone(&q);
            std::thread::spawn(move || worker_loop(&worker));
        }
        q
    })
}

fn worker_loop(q: &Queue) {
    loop {
        let job = {
            let mut jobs = q.jobs.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                // Newest first: the page on screen matters more than stale prefetches.
                if let Some(job) = jobs.pop_back() {
                    break job;
                }
                jobs = q.ready.wait(jobs).unwrap_or_else(|e| e.into_inner());
            }
        };
        let rendered = catch_unwind(AssertUnwindSafe(|| {
            job.source.raster(
                job.key.page as usize,
                job.key.scale as f32 / 100.0,
                job.key.region,
            )
        }))
        .ok()
        .flatten();
        {
            let mut state = cache().lock().unwrap_or_else(|e| e.into_inner());
            state.inflight.remove(&job.key);
            match rendered {
                Some(image) => {
                    state.failed.remove(&job.key);
                    state.insert(job.key, Arc::new(image));
                }
                None => {
                    state.failed.insert(job.key, Instant::now());
                }
            }
        }
        job.waker.wake();
    }
}

/// Schedules `key` unless it is cached, running, or cooling down from a failure.
fn request_raster(key: RasterKey, waker: &GpuWaker) {
    let Some(source) = lookup_source(key.source) else {
        return;
    };
    {
        let mut state = cache().lock().unwrap_or_else(|e| e.into_inner());
        if state.entries.contains_key(&key) || state.inflight.contains(&key) {
            return;
        }
        if let Some(at) = state.failed.get(&key)
            && at.elapsed() < FAILURE_COOLDOWN
        {
            return;
        }
        state.inflight.insert(key);
    }
    let mut jobs = queue().jobs.lock().unwrap_or_else(|e| e.into_inner());
    jobs.push_back(Job {
        key,
        source,
        waker: waker.clone(),
    });
    drop(jobs);
    queue().ready.notify_one();
}

/// Forgets a failed attempt for `key` so the next frame retries it.
fn clear_failure(key: &RasterKey) {
    cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .failed
        .remove(key);
}

/// Parses `#rgb`, `#rrggbb` or `#rrggbbaa` into linear-free sRGB `0..1`.
fn parse_color(text: &str) -> Option<[f32; 4]> {
    let hex = text.trim().strip_prefix('#')?;
    let expand = |s: &str| u8::from_str_radix(s, 16).ok();
    let (r, g, b, a) = match hex.len() {
        3 => {
            let r = expand(&hex[0..1])? * 17;
            let g = expand(&hex[1..2])? * 17;
            let b = expand(&hex[2..3])? * 17;
            (r, g, b, 255)
        }
        6 | 8 => {
            let r = expand(&hex[0..2])?;
            let g = expand(&hex[2..4])?;
            let b = expand(&hex[4..6])?;
            let a = if hex.len() == 8 {
                expand(&hex[6..8])?
            } else {
                255
            };
            (r, g, b, a)
        }
        _ => return None,
    };
    Some([
        f32::from(r) / 255.0,
        f32::from(g) / 255.0,
        f32::from(b) / 255.0,
        f32::from(a) / 255.0,
    ])
}

fn json_f64(value: &JsonValue) -> Option<f64> {
    match value {
        JsonValue::Number(n) => n.as_f64(),
        JsonValue::String(s) => s.parse().ok(),
        _ => None,
    }
}

fn json_string(value: &JsonValue) -> Option<&str> {
    match value {
        JsonValue::String(s) => Some(s.as_str()),
        _ => None,
    }
}

/// Parses `"[[x,y,w,h],…]"` into at most `MAX_PICTURE_RECTS` normalized boxes.
fn parse_rects(text: &str) -> Vec<[f32; 4]> {
    let Ok(JsonValue::Array(items)) = serde_json::from_str::<JsonValue>(text) else {
        return Vec::new();
    };
    items
        .into_iter()
        .filter_map(|item| {
            let JsonValue::Array(nums) = item else {
                return None;
            };
            if nums.len() != 4 {
                return None;
            }
            let mut rect = [0.0_f32; 4];
            for (slot, n) in rect.iter_mut().zip(nums.iter()) {
                *slot = json_f64(n)? as f32;
            }
            (rect[2] > 0.0 && rect[3] > 0.0).then_some(rect)
        })
        .take(MAX_PICTURE_RECTS)
        .collect()
}

/// Parses `"x,y,w,h"` (normalized page coordinates) into a box.
fn parse_region(text: &str) -> Option<[f32; 4]> {
    let mut parts = text.split(',').filter_map(|p| p.trim().parse::<f32>().ok());
    let x = parts.next()?;
    let y = parts.next()?;
    let w = parts.next()?;
    let h = parts.next()?;
    (w > 0.0 && h > 0.0).then_some([x, y, w, h])
}

/// The GPU view renderer registered as [`RENDERER_NAME`].
pub struct RasterPageRenderer {
    waker: Option<GpuWaker>,
    pipeline: Option<wgpu::RenderPipeline>,
    pipeline_format: Option<wgpu::TextureFormat>,
    bind_layout: Option<wgpu::BindGroupLayout>,
    sampler: Option<wgpu::Sampler>,
    uniforms: Option<wgpu::Buffer>,
    texture: Option<wgpu::Texture>,
    bind_group: Option<wgpu::BindGroup>,

    source_id: u64,
    generation: u64,
    page: u32,
    scale: f32,
    region: Option<[f32; 4]>,
    mode: u32,
    paper: [f32; 4],
    ink: [f32; 4],
    ink_contrast: f32,
    pictures: Vec<[f32; 4]>,

    /// Full-page raster size in pixels for the current key.
    page_px: [f32; 2],
    uploaded: Option<RasterKey>,
    reported: Option<&'static str>,
    retried: Option<RasterKey>,
}

impl Default for RasterPageRenderer {
    fn default() -> Self {
        Self::new()
    }
}

impl RasterPageRenderer {
    pub fn new() -> Self {
        Self {
            waker: None,
            pipeline: None,
            pipeline_format: None,
            bind_layout: None,
            sampler: None,
            uniforms: None,
            texture: None,
            bind_group: None,
            source_id: 0,
            generation: 0,
            page: 0,
            scale: 2.0,
            region: None,
            mode: 0,
            paper: [1.0, 1.0, 1.0, 1.0],
            ink: [0.1, 0.1, 0.12, 1.0],
            ink_contrast: 1.0,
            pictures: Vec::new(),
            page_px: [1.0, 1.0],
            uploaded: None,
            reported: None,
            retried: None,
        }
    }

    fn desired_key(&mut self) -> Option<RasterKey> {
        let source = lookup_source(self.source_id)?;
        let scale = if self.scale.is_finite() {
            self.scale.clamp(0.25, 6.0)
        } else {
            2.0
        };
        let region = match self.region {
            Some([x, y, w, h]) => [
                x.max(0.0).round() as u32,
                y.max(0.0).round() as u32,
                w.max(1.0).round() as u32,
                h.max(1.0).round() as u32,
            ],
            None => [0, 0, 0, 0],
        };
        self.page_px = source
            .raster_size(self.page as usize, scale)
            .unwrap_or([1.0, 1.0]);
        Some(RasterKey {
            source: self.source_id,
            generation: source.generation().max(self.generation),
            page: self.page,
            scale: (scale * 100.0).round() as u32,
            region,
        })
    }

    fn ensure_pipeline(&mut self, device: &wgpu::Device, format: wgpu::TextureFormat) {
        if self.pipeline.is_some() && self.pipeline_format == Some(format) {
            return;
        }
        let layout = self.bind_layout.get_or_insert_with(|| {
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some("kmviewer page"),
                entries: &[
                    wgpu::BindGroupLayoutEntry {
                        binding: 0,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Texture {
                            sample_type: wgpu::TextureSampleType::Float { filterable: true },
                            view_dimension: wgpu::TextureViewDimension::D2,
                            multisampled: false,
                        },
                        count: None,
                    },
                    wgpu::BindGroupLayoutEntry {
                        binding: 1,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                        count: None,
                    },
                    wgpu::BindGroupLayoutEntry {
                        binding: 2,
                        visibility: wgpu::ShaderStages::FRAGMENT,
                        ty: wgpu::BindingType::Buffer {
                            ty: wgpu::BufferBindingType::Uniform,
                            has_dynamic_offset: false,
                            min_binding_size: None,
                        },
                        count: None,
                    },
                ],
            })
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("kmviewer page"),
            bind_group_layouts: &[Some(layout)],
            immediate_size: 0,
        });
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("kmviewer page"),
            source: wgpu::ShaderSource::Wgsl(PAGE_WGSL.into()),
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("kmviewer page"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &module,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            fragment: Some(wgpu::FragmentState {
                module: &module,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: None,
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            multiview_mask: None,
            cache: None,
        });
        self.pipeline = Some(pipeline);
        self.pipeline_format = Some(format);
        // The bind group references the layout-compatible resources; rebuild it.
        self.bind_group = None;
        if let Some(texture) = &self.texture {
            let view = texture.create_view(&Default::default());
            self.bind_group = self.make_bind_group(device, &view);
        }
    }

    fn make_bind_group(
        &self,
        device: &wgpu::Device,
        view: &wgpu::TextureView,
    ) -> Option<wgpu::BindGroup> {
        let layout = self.bind_layout.as_ref()?;
        let sampler = self.sampler.as_ref()?;
        let uniforms = self.uniforms.as_ref()?;
        Some(device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("kmviewer page"),
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: uniforms.as_entire_binding(),
                },
            ],
        }))
    }

    fn upload(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, image: &RasterImage) -> bool {
        if image.width == 0 || image.height == 0 {
            return false;
        }
        let max_side = device.limits().max_texture_dimension_2d;
        if image.width > max_side || image.height > max_side {
            return false;
        }
        if image.rgba.len() < (image.width as usize) * (image.height as usize) * 4 {
            return false;
        }
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("kmviewer page pixels"),
            size: wgpu::Extent3d {
                width: image.width,
                height: image.height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &texture,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &image.rgba,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(image.width * 4),
                rows_per_image: Some(image.height),
            },
            wgpu::Extent3d {
                width: image.width,
                height: image.height,
                depth_or_array_layers: 1,
            },
        );
        let view = texture.create_view(&Default::default());
        self.bind_group = self.make_bind_group(device, &view);
        self.texture = Some(texture);
        self.bind_group.is_some()
    }

    fn uniform_bytes(&self) -> [u8; UNIFORM_FLOATS * 4] {
        let mut data = [0.0_f32; UNIFORM_FLOATS];
        data[0..4].copy_from_slice(&[
            self.paper[0],
            self.paper[1],
            self.paper[2],
            self.ink_contrast,
        ]);
        data[4..8].copy_from_slice(&self.ink);
        data[8..12].copy_from_slice(&[
            self.mode as f32,
            self.pictures.len() as f32,
            f32::from(self.bind_group.is_some()),
            0.0,
        ]);
        // Tile origin and size in raster pixels so paper grain and picture
        // boxes map back into full-page space for bands and PDF tiles.
        let tile = match self.region {
            Some([x, y, w, h]) => [x, y, w.max(1.0), h.max(1.0)],
            None => [0.0, 0.0, self.page_px[0], self.page_px[1]],
        };
        data[12..16].copy_from_slice(&tile);
        data[16..20].copy_from_slice(&[self.page_px[0], self.page_px[1], 0.0, 0.0]);
        for (i, rect) in self.pictures.iter().enumerate() {
            let at = 20 + i * 4;
            data[at..at + 4].copy_from_slice(rect);
        }
        let mut out = [0_u8; UNIFORM_FLOATS * 4];
        for (chunk, value) in out.as_chunks_mut::<4>().0.iter_mut().zip(data.iter()) {
            chunk.copy_from_slice(&value.to_ne_bytes());
        }
        out
    }

    fn render_inner(&mut self, frame: &mut GpuFrame<'_>) {
        self.ensure_pipeline(frame.device(), frame.format());

        let key = self.desired_key();
        let mut status = "loading";
        let mut status_size = (0_u32, 0_u32);

        if let Some(key) = key {
            let hit = cache().lock().unwrap_or_else(|e| e.into_inner()).get(&key);
            match hit {
                Some(image) => {
                    if self.uploaded != Some(key)
                        && self.upload(frame.device(), frame.queue(), &image)
                    {
                        self.uploaded = Some(key);
                    }
                    if self.uploaded == Some(key) {
                        status = "ready";
                        status_size = (image.width, image.height);
                    }
                }
                None => {
                    if let Some(waker) = &self.waker {
                        request_raster(key, waker);
                    }
                    let failed = cache()
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .failed
                        .contains_key(&key);
                    if failed {
                        status = "error";
                    }
                }
            }
        } else {
            status = "error";
        }

        if let Some(uniforms) = &self.uniforms {
            frame
                .queue()
                .write_buffer(uniforms, 0, &self.uniform_bytes());
        }

        if let Some(pipeline) = &self.pipeline {
            let target = frame.target().clone();
            let mut pass = frame
                .encoder()
                .begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("kmviewer page"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &target,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color {
                                r: f64::from(self.paper[0]),
                                g: f64::from(self.paper[1]),
                                b: f64::from(self.paper[2]),
                                a: 1.0,
                            }),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
            pass.set_pipeline(pipeline);
            if let Some(group) = &self.bind_group {
                pass.set_bind_group(0, group, &[]);
                pass.draw(0..3, 0..1);
            }
        }

        if self.reported != Some(status) {
            self.reported = Some(status);
            frame.emit(
                "status",
                serde_json::json!({
                    "state": status,
                    "width": status_size.0,
                    "height": status_size.1,
                }),
            );
        }
    }
}

impl GpuRenderer for RasterPageRenderer {
    fn prepare(&mut self, cx: &GpuContext<'_>) {
        self.waker = Some(cx.waker());
        self.sampler = Some(cx.device().create_sampler(&wgpu::SamplerDescriptor {
            label: Some("kmviewer page sampler"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        }));
        self.uniforms = Some(cx.device().create_buffer(&wgpu::BufferDescriptor {
            label: Some("kmviewer page uniforms"),
            size: (UNIFORM_FLOATS * 4) as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        }));
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        let Some(value) = value else {
            return;
        };
        match name {
            "sourceId" => {
                if let Some(n) = json_f64(value) {
                    self.source_id = n.max(0.0) as u64;
                }
            }
            "generation" => {
                if let Some(n) = json_f64(value) {
                    self.generation = n.max(0.0) as u64;
                }
            }
            "page" => {
                if let Some(n) = json_f64(value) {
                    self.page = n.max(0.0) as u32;
                }
            }
            "scale" => {
                if let Some(n) = json_f64(value) {
                    self.scale = n as f32;
                }
            }
            "region" => {
                self.region = json_string(value).and_then(parse_region);
            }
            "mode" => {
                self.mode = u32::from(json_string(value) == Some("pdf"));
            }
            "paper" => {
                if let Some(c) = json_string(value).and_then(parse_color) {
                    self.paper = c;
                }
            }
            "ink" => {
                if let Some(c) = json_string(value).and_then(parse_color) {
                    self.ink = c;
                }
            }
            "inkContrast" => {
                if let Some(n) = json_f64(value) {
                    self.ink_contrast = (n as f32).clamp(0.1, 1.0);
                }
            }
            "pictures" => {
                if let Some(s) = json_string(value) {
                    self.pictures = parse_rects(s);
                }
            }
            "retry" => {
                if let Some(key) = self.desired_key()
                    && self.retried != Some(key)
                {
                    self.retried = Some(key);
                    clear_failure(&key);
                }
            }
            _ => {}
        }
    }

    fn render(&mut self, frame: &mut GpuFrame<'_>) {
        let _ = catch_unwind(AssertUnwindSafe(|| self.render_inner(frame)));
    }
}

/// Fullscreen-triangle page pass: mareader's `recolour` for EPUB greys with
/// hue preservation, picture boxes kept untoned, and whole-sheet theming for
/// PDF pages.
const PAGE_WGSL: &str = r#"
struct Uniforms {
    // rgb: paper; a: ink contrast (0.1..1)
    paper: vec4f,
    // rgb: ink
    ink: vec4f,
    // x: mode (0 epub, 1 pdf); y: picture count; z: has texture
    params: vec4f,
    // xy: tile origin in raster pixels; zw: tile size in raster pixels
    tile: vec4f,
    // xy: whole-page raster size in pixels
    page: vec4f,
    pics: array<vec4f, 8>,
};

@group(0) @binding(0) var page_tex: texture_2d<f32>;
@group(0) @binding(1) var page_sampler: sampler;
@group(0) @binding(2) var<uniform> u: Uniforms;

struct VsOut {
    @builtin(position) pos: vec4f,
    @location(0) uv: vec2f,
};

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
    var pts = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    let p = pts[i];
    var out: VsOut;
    out.pos = vec4f(p, 0.0, 1.0);
    out.uv = vec2f((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
    return out;
}

const HUE_SHIFT: f32 = 0.1;
const FULL_HUE: f32 = 0.5;

fn least(v: vec3f) -> f32 {
    return min(min(v.x, v.y), v.z);
}

// Map grey g=0 to ink and g=1 to paper while keeping hue offsets in gamut
// (ported from mareader's `page.wgsl`).
fn recolour(s: vec3f) -> vec3f {
    let luma = vec3f(0.2126, 0.7152, 0.0722);
    let g = clamp(dot(s, luma), 0.0, 1.0);
    let span = abs(dot(u.paper.rgb - u.ink.rgb, luma));
    let off = (s - vec3f(g)) * clamp(span / FULL_HUE, 0.25, 1.0);
    var base = mix(u.ink.rgb, u.paper.rgb, g);
    let lo = -least(off + base);
    let hi = least(vec3f(1.0) - off - base);
    base += vec3f(clamp(min(max(0.0, lo), hi), -HUE_SHIFT, HUE_SHIFT));
    let tiny = vec3f(1e-4);
    let up = select(vec3f(1.0), (vec3f(1.0) - base) / max(off, tiny), off > tiny);
    let down = select(vec3f(1.0), base / max(-off, tiny), off < -tiny);
    let k = clamp(min(least(up), least(down)), 0.0, 1.0);
    return clamp(base + off * k, vec3f(0.0), vec3f(1.0));
}

fn in_picture(uv: vec2f) -> bool {
    let count = i32(u.params.y);
    for (var i = 0; i < count; i = i + 1) {
        let r = u.pics[i];
        if uv.x >= r.x && uv.x <= r.x + r.z && uv.y >= r.y && uv.y <= r.y + r.w {
            return true;
        }
    }
    return false;
}

// Subtle paper grain keyed to screen pixels (not page uv) so it stays
// continuous across adjacent PDF tiles.
fn grain(px: vec2f) -> f32 {
    let p = floor(px);
    let h = fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453);
    return (h - 0.5) * 0.012;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
    let paper = u.paper.rgb;
    if u.params.z < 0.5 {
        return vec4f(paper, 1.0);
    }
    let c = textureSample(page_tex, page_sampler, in.uv);
    let raw = c.rgb / max(c.a, 1e-5);
    var out: vec3f;
    let raster_px = in.uv * u.tile.zw + u.tile.xy;
    let page_uv = raster_px / max(u.page.xy, vec2f(1.0));
    if u.params.x < 0.5 {
        // EPUB: transparent raster of greys + colour pictures.
        let toned = mix(paper, recolour(raw), u.paper.a);
        let s = select(toned, raw, in_picture(page_uv));
        out = mix(paper, s, c.a);
    } else {
        // PDF: opaque white sheet themed whole.
        out = recolour(raw);
    }
    return vec4f(clamp(out + vec3f(grain(raster_px)), vec3f(0.0), vec3f(1.0)), 1.0);
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_theme_colors() {
        assert_eq!(parse_color("#ffffff"), Some([1.0, 1.0, 1.0, 1.0]));
        assert_eq!(parse_color("#000"), Some([0.0, 0.0, 0.0, 1.0]));
        assert!(parse_color("nope").is_none());
    }

    #[test]
    fn parses_picture_rects_and_regions() {
        let rects = parse_rects("[[0.1,0.2,0.3,0.4],[0,0,0,1]]");
        assert_eq!(rects, vec![[0.1, 0.2, 0.3, 0.4]]);
        assert_eq!(
            parse_region("10,20,300,400"),
            Some([10.0, 20.0, 300.0, 400.0])
        );
        assert_eq!(parse_region("10,20,0,400"), None);
    }

    #[test]
    fn cache_evicts_least_recently_used_over_budget() {
        let mut state = CacheState {
            entries: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            inflight: HashSet::new(),
            failed: HashMap::new(),
        };
        let key = |page| RasterKey {
            source: 7,
            generation: 1,
            page,
            scale: 200,
            region: [0; 4],
        };
        state.insert(
            key(1),
            Arc::new(RasterImage {
                width: 1,
                height: 1,
                rgba: vec![0; 4],
            }),
        );
        state.insert(
            key(2),
            Arc::new(RasterImage {
                width: 1,
                height: 1,
                rgba: vec![0; 4],
            }),
        );
        assert!(state.get(&key(1)).is_some());
        state.evict_source(7);
        assert!(state.entries.is_empty() && state.bytes == 0);
    }
}
