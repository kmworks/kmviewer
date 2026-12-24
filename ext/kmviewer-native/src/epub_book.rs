//! Native reflowable / fixed-layout EPUB rendering via `mareader-epub`.
//!
//! Pages are laid out by `parley` for the reader's viewport and rasterized on
//! the CPU by `vello_cpu`. `mareader` draws text as greyscale inks over a
//! transparent page so themes recolor without re-typesetting: we composite each
//! page onto the theme's paper color and map greys to the theme ink, then cache
//! the PNG on disk for NSH's `<Image>` — the same pipeline as PDF pages.

use crate::{AppPreferences, EpubLink, EpubTocItem};
use kmviewer_core::{ExtractedPage, TextBlock, TextSearchBatch, TextSearchHit};
use mareader_epub::{Book, Destination};
use mareader_reflow::{Anchor, Content, Design, Faces, Family, Kind, Typography};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

/// Base render scale (pixels per layout unit): crisp on Retina displays.
pub const BASE_SCALE: f32 = 2.0;
/// Default page size before the reader reports its viewport.
pub const DEFAULT_SHEET: (f32, f32) = (760.0, 1000.0);

const _: fn() = || {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<Book>();
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EpubTheme {
    pub paper: [u8; 3],
    pub ink: [u8; 3],
    /// Cache key fragment (`day`, `sepia`, `night`, `publisher`).
    pub id: &'static str,
}

impl EpubTheme {
    pub fn from_id(id: &str) -> Self {
        match id {
            // Publisher keeps the book's own colors on white paper.
            "publisher" => Self {
                paper: [255, 255, 255],
                ink: [26, 26, 30],
                id: "publisher",
            },
            "day" => Self {
                paper: [255, 255, 255],
                ink: [26, 26, 30],
                id: "day",
            },
            "sepia" => Self {
                paper: [244, 236, 216],
                ink: [75, 58, 38],
                id: "sepia",
            },
            _ => Self {
                paper: [18, 18, 21],
                ink: [216, 216, 222],
                id: "night",
            },
        }
    }
}

struct EpubState {
    book: Book,
    typo: Typography,
    sheet: (f32, f32),
    generation: u64,
}

pub struct EpubBook {
    bytes: std::sync::Arc<Vec<u8>>,
    state: RwLock<EpubState>,
    cache_dir: PathBuf,
    /// Active reading theme in memory (updated ahead of async preference saves).
    theme: RwLock<EpubTheme>,
}

/// Builds `Typography` from app preferences and the reader's page box.
pub fn typography_for(
    prefs: &AppPreferences,
    language: Option<&str>,
    sheet: (f32, f32),
) -> Typography {
    let mut typo = Typography::default();
    let margin = prefs.epub_page_margins.clamp(8.0, 64.0) as f32;
    typo.sheet = Some((sheet.0.max(240.0), sheet.1.max(240.0)));
    typo.margins = ((margin * 1.6).max(44.0), margin);
    typo.font_size = 17.0 * prefs.epub_font_size.clamp(0.7, 2.0) as f32;
    if prefs.epub_line_height > 0.0 {
        typo.line_height = prefs.epub_line_height.clamp(1.2, 2.2) as f32;
    }
    typo.justify = prefs.epub_text_align == "justify";
    typo.book_layout = true;
    typo.max_line = if language.is_some_and(|l| {
        let l = l.to_ascii_lowercase();
        l.starts_with("zh") || l.starts_with("ja") || l.starts_with("ko")
    }) {
        // CJK glyphs are ~1em wide; 40em keeps lines comfortable.
        typo.font_size * 40.0
    } else {
        720.0
    };
    if let Some(lang) = language.filter(|l| !l.is_empty()) {
        typo.language = lang.to_owned();
    }
    typo.design = if prefs.epub_theme == "publisher" {
        Design::Auto
    } else {
        Design::Off
    };
    match prefs.epub_font_family.as_str() {
        "" => typo.override_font = false,
        "serif" => {
            typo.override_font = true;
            typo.faces = Faces {
                body: vec![Family::Named(mareader_reflow::SERIF.to_owned())],
                heading: vec![Family::Named(mareader_reflow::SERIF.to_owned())],
                mono: vec![Family::Named(mareader_reflow::MONO.to_owned())],
            };
        }
        "sans" => {
            typo.override_font = true;
            typo.faces = Faces {
                body: vec![Family::Named(mareader_reflow::SANS.to_owned())],
                heading: vec![Family::Named(mareader_reflow::SANS.to_owned())],
                mono: vec![Family::Named(mareader_reflow::MONO.to_owned())],
            };
        }
        "system-serif" => {
            typo.override_font = true;
            typo.faces.body = vec![Family::Generic(Kind::Serif)];
            typo.faces.heading = vec![Family::Generic(Kind::Serif)];
        }
        "system-sans" => {
            typo.override_font = true;
            typo.faces.body = vec![Family::Generic(Kind::Sans)];
            typo.faces.heading = vec![Family::Generic(Kind::Sans)];
        }
        custom => {
            let name = custom.strip_prefix("family:").unwrap_or(custom);
            typo.override_font = true;
            typo.faces.body = vec![Family::Named(name.to_owned()), Family::Generic(Kind::Serif)];
            typo.faces.heading = vec![Family::Named(name.to_owned()), Family::Generic(Kind::Sans)];
        }
    }
    typo
}

impl EpubBook {
    pub fn open(
        path: &Path,
        book_cache: &Path,
        prefs: &AppPreferences,
        sheet: (f32, f32),
    ) -> Result<Self, String> {
        let bytes = std::sync::Arc::new(
            std::fs::read(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?,
        );
        let typo = typography_for(prefs, None, sheet);
        let book =
            Book::open(bytes.clone(), &typo).map_err(|e| format!("Could not open EPUB: {e}"))?;
        let typo = typography_for(prefs, book.language(), sheet);
        let book = book.retypeset(&typo).unwrap_or(book);
        let cache_dir = book_cache.join("epub-pages");
        std::fs::create_dir_all(&cache_dir)
            .map_err(|e| format!("Could not create EPUB cache: {e}"))?;
        Ok(Self {
            bytes,
            state: RwLock::new(EpubState {
                book,
                typo,
                sheet,
                generation: 1,
            }),
            cache_dir,
            theme: RwLock::new(EpubTheme::from_id(&prefs.epub_theme)),
        })
    }

    pub fn set_theme(&self, id: &str) {
        *self.theme.write().unwrap_or_else(|e| e.into_inner()) = EpubTheme::from_id(id);
    }

    pub fn current_theme(&self) -> EpubTheme {
        *self.theme.read().unwrap_or_else(|e| e.into_inner())
    }

    fn read<T>(&self, f: impl FnOnce(&EpubState) -> T) -> T {
        let guard = self.state.read().unwrap_or_else(|e| e.into_inner());
        f(&guard)
    }

    pub fn generation(&self) -> u64 {
        self.read(|s| s.generation)
    }

    pub fn page_count(&self) -> usize {
        self.read(|s| s.book.page_count())
    }

    pub fn rtl(&self) -> bool {
        self.read(|s| s.book.right_to_left())
    }

    pub fn language(&self) -> Option<String> {
        self.read(|s| s.book.language().map(str::to_owned))
    }

    pub fn has_vertical(&self) -> bool {
        self.read(|s| (0..s.book.page_count().min(20)).any(|p| s.book.turned(p)))
    }

    pub fn is_fixed(&self) -> bool {
        self.read(|s| (0..s.book.page_count()).any(|p| s.book.fixed(p)))
    }

    pub fn title(&self) -> Option<String> {
        self.read(|s| s.book.title().map(str::to_owned))
    }

    /// Layout sizes (rounded layout units) of every page, index-aligned.
    pub fn sizes(&self) -> Vec<(u32, u32)> {
        self.read(|s| {
            (0..s.book.page_count())
                .map(|p| {
                    let (w, h) = s.book.size(p);
                    (w.round().max(1.0) as u32, h.round().max(1.0) as u32)
                })
                .collect()
        })
    }

    pub fn toc(&self) -> Vec<EpubTocItem> {
        self.read(|s| {
            s.book
                .toc()
                .iter()
                .map(|e| EpubTocItem {
                    label: e.title.clone(),
                    depth: e.depth as u32,
                    chapter: s.book.locate(e.at) as i32,
                    fragment: String::new(),
                })
                .collect()
        })
    }

    /// Nearest table-of-contents title at or before `page`.
    pub fn chapter_title(&self, page: usize) -> String {
        self.read(|s| {
            let mut best = "";
            for entry in s.book.toc() {
                if entry.depth == 0 && s.book.locate(entry.at) <= page && !entry.title.is_empty() {
                    best = entry.title.as_str();
                }
            }
            best.to_owned()
        })
    }

    pub fn anchor(&self, page: usize) -> Option<String> {
        self.read(|s| {
            s.book
                .anchor(page)
                .map(|a| format!("{}:{}", a.block, a.offset))
        })
    }

    pub fn locate(&self, anchor: &str) -> Option<usize> {
        let (block, offset) = anchor.split_once(':')?;
        let at = Anchor {
            block: block.parse().ok()?,
            offset: offset.parse().ok()?,
        };
        Some(self.read(|s| s.book.locate(at)))
    }

    /// Renders `index` at `scale` composited for `theme`, caching the PNG.
    pub fn render_page(
        &self,
        index: usize,
        scale: f32,
        theme: EpubTheme,
    ) -> Result<ExtractedPage, String> {
        let scale = if scale.is_finite() {
            scale.clamp(1.0, 4.0)
        } else {
            BASE_SCALE
        };
        let scale_key = (scale * 100.0).round() as u32;
        let generation = self.read(|s| {
            if index >= s.book.page_count() {
                return Err(format!("Page {} is out of range", index + 1));
            }
            Ok(s.generation)
        })?;
        let dest = self.cache_dir.join(format!(
            "g{generation}-p{index:05}-s{scale_key}-{}.png",
            theme.id
        ));
        // Check the disk cache before rasterizing so warm-cache hits stay O(1).
        if dest.is_file() {
            let (width, height) = imagesize::size(&dest)
                .map(|d| (d.width as u32, d.height as u32))
                .unwrap_or((0, 0));
            return Ok(ExtractedPage {
                path: dest,
                width,
                height,
            });
        }
        let pixels = self
            .read(|s| {
                let (w, h) = s.book.size(index);
                let region = [0, 0, (w * scale).ceil() as u32, (h * scale).ceil() as u32];
                s.book.render(index, scale, region)
            })
            .ok_or_else(|| format!("Could not render EPUB page {}", index + 1))?;
        let (width, height) = (pixels.width, pixels.height);
        let composited = composite(&pixels.rgba, theme);
        let png = encode_png(width, height, &composited)?;
        let tmp = dest.with_extension("png.tmp");
        std::fs::write(&tmp, png).map_err(|e| format!("Could not cache EPUB page: {e}"))?;
        if std::fs::rename(&tmp, &dest).is_err() && !dest.is_file() {
            let _ = std::fs::remove_file(&tmp);
            return Err("Could not store cached EPUB page".to_owned());
        }
        Ok(ExtractedPage {
            path: dest,
            width,
            height,
        })
    }

    /// Text lines of `index` in normalized top-left page coordinates.
    pub fn page_lines(&self, index: usize) -> Vec<TextBlock> {
        self.read(|s| {
            if index >= s.book.page_count() {
                return Vec::new();
            }
            let (pw, ph) = s.book.size(index);
            let (pw, ph) = (pw.max(1.0) as f64, ph.max(1.0) as f64);
            s.book
                .text(index)
                .into_iter()
                .filter_map(|line| {
                    let mut text = String::with_capacity(line.chars.len());
                    let (mut x0, mut y0) = (f32::INFINITY, f32::INFINITY);
                    let (mut x1, mut y1) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
                    for ch in &line.chars {
                        text.push(ch.ch);
                        let [x, y, w, h] = ch.rect;
                        x0 = x0.min(x);
                        y0 = y0.min(y);
                        x1 = x1.max(x + w);
                        y1 = y1.max(y + h);
                    }
                    let trimmed = text.trim();
                    if trimmed.is_empty() || !x0.is_finite() {
                        return None;
                    }
                    let x = (x0 as f64 / pw).clamp(0.0, 1.0);
                    let y = (y0 as f64 / ph).clamp(0.0, 1.0);
                    Some(TextBlock {
                        text: trimmed.to_owned(),
                        x,
                        y,
                        width: ((x1 - x0) as f64 / pw).clamp(0.0, 1.0 - x),
                        height: ((y1 - y0) as f64 / ph).clamp(0.0, 1.0 - y),
                    })
                })
                .collect()
        })
    }

    /// Clickable links and footnotes on `index` with normalized rects.
    pub fn page_links(&self, index: usize) -> Vec<EpubLink> {
        self.read(|s| {
            if index >= s.book.page_count() {
                return Vec::new();
            }
            let (pw, ph) = s.book.size(index);
            let (pw, ph) = (pw.max(1.0), ph.max(1.0));
            s.book
                .links(index)
                .into_iter()
                .filter_map(|link| {
                    let [x, y, w, h] = link.rect;
                    let base = EpubLink {
                        x: (x / pw).clamp(0.0, 1.0) as f64,
                        y: (y / ph).clamp(0.0, 1.0) as f64,
                        width: (w / pw).clamp(0.0, 1.0) as f64,
                        height: (h / ph).clamp(0.0, 1.0) as f64,
                        kind: String::new(),
                        target_page: -1,
                        text: String::new(),
                        url: String::new(),
                    };
                    match link.to {
                        Destination::Page(p) => Some(EpubLink {
                            kind: "page".to_owned(),
                            target_page: p as i32,
                            ..base
                        }),
                        Destination::Note { page, text } => Some(EpubLink {
                            kind: "note".to_owned(),
                            target_page: page as i32,
                            text,
                            ..base
                        }),
                        Destination::Outside(url) => Some(EpubLink {
                            kind: "external".to_owned(),
                            url,
                            ..base
                        }),
                        _ => None,
                    }
                })
                .collect()
        })
    }

    /// Case-insensitive search over `limit` blocks starting at `start`.
    pub fn search(&self, query: &str, start: u32, limit: u32) -> TextSearchBatch {
        let needle = query.trim().to_lowercase();
        let (mut raw, end, done): (Vec<(u32, String)>, u32, bool) = self.read(|s| {
            let blocks = s.book.blocks();
            let end = start.saturating_add(limit.max(1)).min(blocks.len() as u32);
            let mut raw: Vec<(u32, String)> = Vec::new();
            if !needle.is_empty() {
                for block_index in start..end {
                    let block = &blocks[block_index as usize];
                    let text: String = match &block.content {
                        Content::Text(t) => t.text.clone(),
                        Content::Table(table) => table
                            .rows
                            .iter()
                            .flat_map(|r| r.cells.iter().map(|c| c.text.as_str()))
                            .collect::<Vec<_>>()
                            .join(" "),
                        _ => continue,
                    };
                    let lower = text.to_lowercase();
                    let Some(pos) = lower.find(&needle) else {
                        continue;
                    };
                    let page = s.book.locate(Anchor {
                        block: block_index as usize,
                        offset: 0,
                    }) as u32;
                    let start_byte = floor_boundary(&text, pos.saturating_sub(40));
                    let end_byte = ceil_boundary(&text, (pos + needle.len() + 60).min(text.len()));
                    let mut excerpt = text[start_byte..end_byte].to_owned();
                    if start_byte > 0 {
                        excerpt.insert(0, '…');
                    }
                    if end_byte < text.len() {
                        excerpt.push('…');
                    }
                    if !raw.iter().any(|(p, _)| *p == page) {
                        raw.push((page, excerpt));
                    }
                }
            }
            (raw, end, end >= blocks.len() as u32)
        });
        let hits = raw
            .drain(..)
            .map(|(page, excerpt)| TextSearchHit {
                page,
                excerpt,
                blocks: self
                    .page_lines(page as usize)
                    .into_iter()
                    .filter(|b| b.text.to_lowercase().contains(&needle))
                    .collect(),
            })
            .collect();
        TextSearchBatch {
            hits,
            next_index: end,
            done,
        }
    }

    /// Re-typesets for new preferences / page box, keeping `current_page`'s anchor.
    /// Returns `(new_page, page_count, sizes)`.
    pub fn retypeset(
        &self,
        prefs: &AppPreferences,
        sheet: (f32, f32),
        current_page: usize,
    ) -> (usize, usize, Vec<(u32, u32)>) {
        let sheet = (sheet.0.max(240.0), sheet.1.max(240.0));
        let mut guard = self.state.write().unwrap_or_else(|e| e.into_inner());
        let language = guard.book.language().map(str::to_owned);
        let typo = typography_for(prefs, language.as_deref(), sheet);
        let rounded_same =
            (guard.sheet.0 - sheet.0).abs() < 24.0 && (guard.sheet.1 - sheet.1).abs() < 24.0;
        if guard.typo == typo && rounded_same {
            let count = guard.book.page_count();
            let sizes = page_sizes(&guard.book);
            return (current_page.min(count.saturating_sub(1)), count, sizes);
        }
        let anchor = guard.book.anchor(current_page);
        let next = guard
            .book
            .retypeset(&typo)
            .or_else(|| Book::open(self.bytes.clone(), &typo).ok());
        if let Some(book) = next {
            guard.book = book;
            guard.typo = typo;
            guard.sheet = sheet;
            guard.generation += 1;
            let old_gen = guard.generation - 1;
            drop(guard);
            self.clear_generation(old_gen);
            return self.read(|s| {
                let page = anchor.map(|a| s.book.locate(a)).unwrap_or(0);
                (page, s.book.page_count(), page_sizes(&s.book))
            });
        }
        let count = guard.book.page_count();
        let sizes = page_sizes(&guard.book);
        (current_page.min(count.saturating_sub(1)), count, sizes)
    }

    fn clear_generation(&self, generation: u64) {
        let prefix = format!("g{generation}-");
        if let Ok(entries) = std::fs::read_dir(&self.cache_dir) {
            for entry in entries.flatten() {
                if entry.file_name().to_string_lossy().starts_with(&prefix) {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
}

fn page_sizes(book: &Book) -> Vec<(u32, u32)> {
    (0..book.page_count())
        .map(|p| {
            let (w, h) = book.size(p);
            (w.round().max(1.0) as u32, h.round().max(1.0) as u32)
        })
        .collect()
}

/// Composites premultiplied RGBA over `theme.paper`, mapping greyscale ink
/// pixels (black = body ink) to `theme.ink` like mareader's GPU page pass.
fn composite(rgba: &[u8], theme: EpubTheme) -> Vec<u8> {
    let [pr, pg, pb] = theme.paper.map(u32::from);
    let [ir, ig, ib] = theme.ink.map(u32::from);
    let mut out = Vec::with_capacity(rgba.len());
    for p in rgba.as_chunks::<4>().0 {
        let [r, g, b, a] = p.map(u32::from);
        let (cr, cg, cb) = if a > 0 && r == g && g == b {
            let t = r;
            (
                (ir * (255 - t) + pr * t) / 255,
                (ig * (255 - t) + pg * t) / 255,
                (ib * (255 - t) + pb * t) / 255,
            )
        } else {
            (r, g, b)
        };
        let inv = 255 - a;
        out.extend_from_slice(&[
            (cr + (pr * inv + 127) / 255).min(255) as u8,
            (cg + (pg * inv + 127) / 255).min(255) as u8,
            (cb + (pb * inv + 127) / 255).min(255) as u8,
            255,
        ]);
    }
    out
}

fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new_with_quality(
        &mut buf,
        image::codecs::png::CompressionType::Fast,
        image::codecs::png::FilterType::Adaptive,
    );
    image::ImageEncoder::write_image(
        encoder,
        rgba,
        width,
        height,
        image::ExtendedColorType::Rgba8,
    )
    .map_err(|e| format!("Could not encode EPUB page: {e}"))?;
    Ok(buf)
}

fn floor_boundary(s: &str, mut i: usize) -> usize {
    i = i.min(s.len());
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn ceil_boundary(s: &str, mut i: usize) -> usize {
    i = i.min(s.len());
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

/// Installed system font families usable in the EPUB font picker.
pub fn system_font_families() -> Vec<String> {
    mareader_reflow::families()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store;

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/fixtures")
            .join(name)
    }

    #[test]
    fn opens_renders_searches_and_retypesets_novel() {
        let dir = std::env::temp_dir().join(format!("kmviewer-epub-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let prefs = AppPreferences::from(store::StoredPreferences::default());
        let book = EpubBook::open(&fixture("novel.epub"), &dir, &prefs, DEFAULT_SHEET).unwrap();
        assert!(book.page_count() >= 3);
        assert_eq!(book.title().as_deref(), Some("Novel EPUB"));
        assert!(book.toc().iter().any(|t| t.label == "Chapter Two"));

        let rendered = book
            .render_page(1, BASE_SCALE, EpubTheme::from_id("sepia"))
            .unwrap();
        assert!(rendered.path.is_file() && rendered.width > 500 && rendered.height > 500);
        assert!(
            book.page_lines(1)
                .iter()
                .any(|l| l.text.contains("quick brown fox"))
        );
        assert!(
            book.page_links(1)
                .iter()
                .any(|l| l.kind == "note" && l.text.contains("fox"))
        );

        let hits = book.search("unique needle", 0, 4096);
        assert!(hits.done && hits.hits.len() == 1);
        let hit_page = hits.hits[0].page as usize;
        assert!(book.chapter_title(hit_page).contains("Chapter Two"));

        let anchor = book.anchor(hit_page).unwrap();
        assert_eq!(book.locate(&anchor), Some(hit_page));
        let bigger = AppPreferences {
            epub_font_size: 1.5,
            ..prefs
        };
        let (moved, count, sizes) = book.retypeset(&bigger, DEFAULT_SHEET, hit_page);
        assert!(sizes.len() == count && moved < count);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
