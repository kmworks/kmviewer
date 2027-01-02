//! GPU-oriented PDF access: tile rasterization at any scale, document outline
//! and clickable link annotations.
//!
//! Unlike the archive image path, nothing is written to disk: `hayro` renders
//! straight into RGBA8 tiles for `kmviewer-native`'s GPU page pipeline, and
//! the shader applies the reader's paper/ink theme.

use crate::pdf_text;
use hayro::hayro_interpret::{InterpreterSettings, TransformExt};
use hayro::hayro_syntax::object::{Array, Dict, MaybeRef, Name, Number, Object, ObjectIdentifier};
use hayro::hayro_syntax::{DecryptionError, LoadPdfError, Pdf};
use hayro::kurbo::{Affine, Point};
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::vello_cpu::{Pixmap, RasterizerSettings, RenderContext, Resources, TargetInit};
use kmviewer_core::TextBlock;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::Arc;

/// Largest tile side handed to the GPU.
pub const MAX_TILE_SIDE: u32 = 2048;
/// Caps for untrusted outline trees.
const MAX_OUTLINE_ITEMS: usize = 5_000;
const MAX_OUTLINE_DEPTH: u32 = 8;

/// A rasterized page or tile in sRGB RGBA8.
pub struct PdfRaster {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// One flattened PDF outline (bookmark) entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdfOutlineItem {
    pub label: String,
    pub depth: u32,
    /// 0-based page index, or `-1` when the destination cannot be resolved.
    pub page: i32,
}

/// A clickable link annotation on a PDF page in normalized top-left coordinates.
#[derive(Debug, Clone, PartialEq)]
pub struct PdfLink {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// `"page"` or `"external"`.
    pub kind: &'static str,
    /// Target page index for `"page"`, else `-1`.
    pub target_page: i32,
    /// URL for `"external"`.
    pub url: String,
}

/// An open PDF ready for on-demand GPU tile rasterization.
pub struct PdfDocument {
    pdf: Arc<Pdf>,
    /// Page sizes in PDF points (after crop box and rotation), index-aligned.
    sizes: Vec<(f32, f32)>,
    /// Maps a page dictionary's object id to its 0-based page index.
    page_ids: HashMap<ObjectIdentifier, usize>,
}

impl PdfDocument {
    /// Opens `path`, decrypting with `password` when needed. Error strings keep
    /// the archive password prefixes so the UI prompts as for other formats.
    pub fn open(path: &Path, password: Option<&str>) -> Result<Self, String> {
        let bytes =
            fs::read(path).map_err(|e| format!("Could not read {}: {e}", path.display()))?;
        Self::from_bytes(bytes, password)
    }

    pub fn from_bytes(bytes: Vec<u8>, password: Option<&str>) -> Result<Self, String> {
        let pdf = Pdf::new_with_password(bytes, password.unwrap_or("")).map_err(|e| match e {
            LoadPdfError::Decryption(DecryptionError::PasswordProtected) => {
                if password.is_none() {
                    kmviewer_core::ERR_PASSWORD_REQUIRED.to_owned()
                } else {
                    kmviewer_core::ERR_INVALID_PASSWORD.to_owned()
                }
            }
            other => format!("Could not read PDF: {other}"),
        })?;
        Self::from_pdf(Arc::new(pdf))
    }

    /// Wraps a document already parsed by [`crate::ComicArchive`] so opening a
    /// PDF reads and parses the file only once.
    pub fn from_pdf(pdf: Arc<Pdf>) -> Result<Self, String> {
        let pages = pdf.pages();
        if pages.is_empty() {
            return Err("No pages found in PDF".to_owned());
        }
        let mut sizes = Vec::with_capacity(pages.len());
        let mut page_ids = HashMap::with_capacity(pages.len());
        for (index, page) in pages.iter().enumerate() {
            let (w, h) = page.render_dimensions();
            sizes.push((w.max(1.0), h.max(1.0)));
            if let Some(id) = page.raw().obj_id() {
                page_ids.insert(id, index);
            }
        }
        Ok(Self {
            pdf,
            sizes,
            page_ids,
        })
    }

    pub fn page_count(&self) -> usize {
        self.sizes.len()
    }

    /// Page sizes in PDF points (unscaled layout units).
    pub fn sizes(&self) -> &[(f32, f32)] {
        &self.sizes
    }

    /// Embedded text lines of `index`, or an empty list for scanned pages.
    pub fn page_text(&self, index: usize) -> Vec<TextBlock> {
        pdf_text::extract_page_text(&self.pdf, index)
    }

    /// Rasterizes `region` (device pixels `[x, y, w, h]`; all zero for the
    /// whole page) of `index` at `scale` pixels per PDF point onto white.
    pub fn render(&self, index: usize, scale: f32, region: [u32; 4]) -> Option<PdfRaster> {
        let page = self.pdf.pages().get(index)?;
        let (pw, ph) = *self.sizes.get(index)?;
        let scale = if scale.is_finite() {
            scale.clamp(0.25, 8.0)
        } else {
            2.0
        };
        let full_w = (pw * scale).ceil().max(1.0) as u32;
        let full_h = (ph * scale).ceil().max(1.0) as u32;
        let [x, y, w, h] = match region {
            [0, 0, 0, 0] => {
                // Keep whole-page renders inside GPU texture limits.
                let cap = (MAX_TILE_SIDE as f32 / full_w.max(full_h) as f32).min(1.0);
                let effective = (scale * cap).max(0.1);
                let w = ((pw * effective).ceil() as u32).clamp(1, MAX_TILE_SIDE);
                let h = ((ph * effective).ceil() as u32).clamp(1, MAX_TILE_SIDE);
                return self.render_area(page, effective, 0, 0, w, h);
            }
            [x, y, w, h] => {
                let x = x.min(full_w.saturating_sub(1));
                let y = y.min(full_h.saturating_sub(1));
                let w = w.min(MAX_TILE_SIDE).min(full_w - x).max(1);
                let h = h.min(MAX_TILE_SIDE).min(full_h - y).max(1);
                [x, y, w, h]
            }
        };
        self.render_area(page, scale, x, y, w, h)
    }

    fn render_area(
        &self,
        page: &hayro::hayro_syntax::page::Page<'_>,
        scale: f32,
        x: u32,
        y: u32,
        w: u32,
        h: u32,
    ) -> Option<PdfRaster> {
        let w = w.clamp(1, MAX_TILE_SIDE);
        let h = h.clamp(1, MAX_TILE_SIDE);
        let mut ctx = RenderContext::new(w as u16, h as u16);
        let transform = Affine::translate((-f64::from(x), -f64::from(y)))
            * Affine::scale(f64::from(scale))
            * page.initial_transform(true).to_kurbo();
        hayro::render_into(
            page,
            &hayro::RenderCache::new(),
            &InterpreterSettings::default(),
            &hayro::RenderSettings::default(),
            &mut ctx,
            transform,
        );
        ctx.flush();
        let mut pixmap = Pixmap::new(w as u16, h as u16);
        ctx.render_with(
            &mut pixmap,
            &mut Resources::default(),
            RasterizerSettings {
                target_init: TargetInit::Clear(WHITE),
                ..Default::default()
            },
        );
        Some(PdfRaster {
            width: w,
            height: h,
            rgba: pixmap.data_as_u8_slice().to_vec(),
        })
    }

    /// Resolves a PDF destination object (explicit array or named) to a page index.
    fn resolve_dest(&self, dest: Object<'_>) -> Option<usize> {
        match dest {
            Object::Array(array) => self.dest_array(&array),
            Object::Name(name) => self.named_dest(name.as_str()),
            Object::String(s) => self.named_dest(&decode_pdf_text(s.as_bytes())),
            _ => None,
        }
    }

    fn dest_array(&self, array: &Array<'_>) -> Option<usize> {
        match array.raw_iter().next()? {
            // The common form: an indirect reference to the page dictionary.
            MaybeRef::Ref(r) => self.page_ids.get(&ObjectIdentifier::from(r)).copied(),
            // Some writers store a plain 0-based page number or an inline dict.
            MaybeRef::NotRef(Object::Number(n)) => {
                let i = n.as_i64();
                (i >= 0 && (i as usize) < self.sizes.len()).then_some(i as usize)
            }
            MaybeRef::NotRef(Object::Dict(d)) => {
                d.obj_id().and_then(|id| self.page_ids.get(&id).copied())
            }
            _ => None,
        }
    }

    fn named_dest(&self, name: &str) -> Option<usize> {
        let root: Dict<'_> = self.pdf.xref().get(self.pdf.xref().root_id())?;
        // PDF 1.2+ name tree: /Root /Names /Dests.
        if let Some(names) = root.get::<Dict<'_>>(b"Names")
            && let Some(tree) = names.get::<Dict<'_>>(b"Dests")
            && let Some(found) = self.find_in_name_tree(&tree, name, 0)
        {
            return Some(found);
        }
        // PDF 1.1 dictionary: /Root /Dests.
        if let Some(dests) = root.get::<Dict<'_>>(b"Dests")
            && let Some(entry) = dests.get::<Object<'_>>(name.as_bytes())
        {
            return self.resolve_dest_entry(entry);
        }
        None
    }

    fn find_in_name_tree(&self, node: &Dict<'_>, wanted: &str, depth: u32) -> Option<usize> {
        if depth > 16 {
            return None;
        }
        if let Some(names) = node.get::<Array<'_>>(b"Names") {
            let mut iter = names.iter::<Object<'_>>();
            while let Some(key) = iter.next() {
                let Some(value) = iter.next() else { break };
                let key_text = match key {
                    Object::String(s) => decode_pdf_text(s.as_bytes()),
                    Object::Name(n) => n.as_str().to_owned(),
                    _ => continue,
                };
                if key_text == wanted {
                    return self.resolve_dest_entry(value);
                }
            }
        }
        if let Some(kids) = node.get::<Array<'_>>(b"Kids") {
            for kid in kids.filter_iter::<Dict<'_>>() {
                if let Some(found) = self.find_in_name_tree(&kid, wanted, depth + 1) {
                    return Some(found);
                }
            }
        }
        None
    }

    fn resolve_dest_entry(&self, entry: Object<'_>) -> Option<usize> {
        match entry {
            Object::Array(a) => self.dest_array(&a),
            Object::Dict(d) => self.resolve_dest(d.get::<Object<'_>>(b"D")?),
            _ => None,
        }
    }

    /// Resolves an annotation or outline item's target: explicit `/Dest` or an
    /// `/A` action (`/GoTo` internal, `/URI` external).
    fn resolve_target(&self, dict: &Dict<'_>) -> Option<(Option<usize>, Option<String>)> {
        if let Some(dest) = dict.get::<Object<'_>>(b"Dest")
            && let Some(page) = self.resolve_dest(dest)
        {
            return Some((Some(page), None));
        }
        let action = dict.get::<Dict<'_>>(b"A")?;
        let kind = action.get::<Name<'_>>(b"S")?;
        match kind.as_str() {
            "GoTo" => {
                let dest = action.get::<Object<'_>>(b"D")?;
                self.resolve_dest(dest).map(|p| (Some(p), None))
            }
            "URI" => {
                let uri = action.get::<hayro::hayro_syntax::object::String<'_>>(b"URI")?;
                let url = decode_pdf_text(uri.as_bytes());
                let lower = url.trim().to_ascii_lowercase();
                (lower.starts_with("http://") || lower.starts_with("https://"))
                    .then_some((None, Some(url)))
            }
            _ => None,
        }
    }

    /// Flattens the document outline (`/Outlines`) into depth-tagged entries.
    pub fn outline(&self) -> Vec<PdfOutlineItem> {
        let mut out = Vec::new();
        let Some(root) = self.pdf.xref().get::<Dict<'_>>(self.pdf.xref().root_id()) else {
            return out;
        };
        let Some(outlines) = root.get::<Dict<'_>>(b"Outlines") else {
            return out;
        };
        let mut seen = HashSet::new();
        self.walk_outline(&outlines, 0, &mut seen, &mut out);
        out
    }

    fn walk_outline(
        &self,
        parent: &Dict<'_>,
        depth: u32,
        seen: &mut HashSet<ObjectIdentifier>,
        out: &mut Vec<PdfOutlineItem>,
    ) {
        if depth > MAX_OUTLINE_DEPTH || out.len() >= MAX_OUTLINE_ITEMS {
            return;
        }
        let mut cursor = parent.get_ref(b"First");
        while let Some(node_ref) = cursor {
            if out.len() >= MAX_OUTLINE_ITEMS {
                return;
            }
            let id = ObjectIdentifier::from(node_ref);
            if !seen.insert(id) {
                return;
            }
            let Some(node) = self.pdf.xref().get::<Dict<'_>>(id) else {
                return;
            };
            let label = node
                .get::<hayro::hayro_syntax::object::String<'_>>(b"Title")
                .map(|s| decode_pdf_text(s.as_bytes()))
                .unwrap_or_default();
            let page = self
                .resolve_target(&node)
                .and_then(|(p, _)| p)
                .map_or(-1, |p| p as i32);
            if !label.trim().is_empty() {
                out.push(PdfOutlineItem { label, depth, page });
            }
            self.walk_outline(&node, depth + 1, seen, out);
            cursor = node.get_ref(b"Next");
        }
    }

    /// Clickable link annotations on `index`, in normalized top-left page space.
    pub fn page_links(&self, index: usize) -> Vec<PdfLink> {
        let Some(page) = self.pdf.pages().get(index) else {
            return Vec::new();
        };
        let Some((pw, ph)) = self.sizes.get(index).copied() else {
            return Vec::new();
        };
        let Some(annots) = page.raw().get::<Array<'_>>(b"Annots") else {
            return Vec::new();
        };
        // The same user-space → rendered-page transform hayro renders with, so
        // crop boxes and page rotation are handled identically.
        let to_page = page.initial_transform(true).to_kurbo();
        let mut out = Vec::new();
        for annot in annots.filter_iter::<Dict<'_>>() {
            if annot
                .get::<Name<'_>>(b"Subtype")
                .map(|n| n.as_str() == "Link")
                != Some(true)
            {
                continue;
            }
            let Some(rect) = annot.get::<Array<'_>>(b"Rect") else {
                continue;
            };
            let nums: Vec<f64> = rect.filter_iter::<Number>().map(|n| n.as_f64()).collect();
            if nums.len() != 4 {
                continue;
            }
            let p0 = to_page * Point::new(nums[0], nums[1]);
            let p1 = to_page * Point::new(nums[2], nums[3]);
            let (x0, x1) = (p0.x.min(p1.x), p0.x.max(p1.x));
            let (y0, y1) = (p0.y.min(p1.y), p0.y.max(p1.y));
            let nx = (x0 / f64::from(pw)).clamp(0.0, 1.0);
            let ny = (y0 / f64::from(ph)).clamp(0.0, 1.0);
            let nw = ((x1 - x0) / f64::from(pw)).clamp(0.0, 1.0 - nx);
            let nh = ((y1 - y0) / f64::from(ph)).clamp(0.0, 1.0 - ny);
            if nw <= 0.0 || nh <= 0.0 {
                continue;
            }
            match self.resolve_target(&annot) {
                Some((Some(target), _)) => out.push(PdfLink {
                    x: nx,
                    y: ny,
                    width: nw,
                    height: nh,
                    kind: "page",
                    target_page: target as i32,
                    url: String::new(),
                }),
                Some((None, Some(url))) => out.push(PdfLink {
                    x: nx,
                    y: ny,
                    width: nw,
                    height: nh,
                    kind: "external",
                    target_page: -1,
                    url,
                }),
                _ => {}
            }
        }
        out
    }
}

/// Decodes a PDF text string: UTF-16BE with BOM, else PDFDocEncoding ≈ Latin-1.
fn decode_pdf_text(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = rest
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_be_bytes(*c))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_owned(),
        Err(_) => bytes.iter().map(|&b| b as char).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PdfDocument {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures/text.pdf");
        PdfDocument::open(&path, None).unwrap()
    }

    #[test]
    fn renders_whole_pages_and_tiles() {
        let doc = fixture();
        assert_eq!(doc.page_count(), 2);
        assert_eq!(doc.sizes()[0], (400.0, 600.0));

        let full = doc.render(0, 2.0, [0; 4]).unwrap();
        assert_eq!((full.width, full.height), (800, 1200));
        assert_eq!(full.rgba.len(), (800 * 1200 * 4) as usize);

        let tile = doc.render(0, 2.0, [100, 100, 256, 256]).unwrap();
        assert_eq!((tile.width, tile.height), (256, 256));
        // The top-left of the page is white paper; a tile over the title is not.
        let title = doc.render(0, 2.0, [90, 140, 300, 80]).unwrap();
        assert!(title.rgba.as_chunks::<4>().0.iter().any(|p| p[0] < 128));
    }

    #[test]
    fn reads_text_with_glyph_boxes_outline_and_links() {
        let doc = fixture();
        let lines = doc.page_text(0);
        let hello = lines
            .iter()
            .find(|l| l.text.contains("HELLO KMVIEWER"))
            .expect("title line");
        assert_eq!(hello.chars.len(), hello.text.chars().count());

        let outline = doc.outline();
        assert_eq!(outline.len(), 2);
        assert_eq!(outline[0].label, "Chapter One");
        assert_eq!(outline[0].page, 0);
        assert_eq!(outline[1].label, "Second Chapter");
        assert_eq!(outline[1].page, 1);

        let links = doc.page_links(0);
        assert_eq!(links.len(), 2);
        let internal = links.iter().find(|l| l.kind == "page").expect("page link");
        assert_eq!(internal.target_page, 1);
        assert!(internal.y < 0.3, "top-of-page link normalizes near y=0");
        let external = links
            .iter()
            .find(|l| l.kind == "external")
            .expect("external link");
        assert_eq!(external.url, "https://example.com/");
    }
}
