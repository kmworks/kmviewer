//! Native reflowable / fixed-layout EPUB rendering via `mareader-epub`.
//!
//! Pages are laid out by `parley` onto mareader's fixed A4 card and rasterized
//! on the CPU by `vello_cpu` as theme-neutral grey + hue pixels. Colouring
//! happens on the GPU in [`crate::gpu_page`], so themes, ink contrast and
//! zoom never re-typeset the book and never touch the disk.

use crate::gpu_page::{MAX_PICTURE_RECTS, RasterImage};
use crate::{AppPreferences, EpubLink, EpubTocItem};
use kmviewer_core::{OpenProgress, OpenStage, TextBlock, TextChar, TextSearchBatch, TextSearchHit};
use mareader_epub::{Book, Destination};
use mareader_reflow::{Anchor, Content, Design, Faces, Family, Kind, Typography};
use std::path::Path;
use std::sync::RwLock;

/// Largest side a single page raster may have, matching `mareader_reflow`.
const MAX_RASTER_SIDE: u32 = 4096;

const _: fn() = || {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<Book>();
};

struct EpubState {
    book: Book,
    typo: Typography,
    generation: u64,
}

pub struct EpubBook {
    bytes: std::sync::Arc<Vec<u8>>,
    state: RwLock<EpubState>,
}

/// Builds `Typography` from app preferences using mareader's fixed A4 card.
///
/// `book_layout` mirrors mareader's spread gutter and must only be enabled
/// when spreads pair from page 0 (`[0,1]`, `[2,3]`), otherwise the wide
/// gutter lands on the outer edge instead of the spine.
pub fn typography_for(
    prefs: &AppPreferences,
    language: Option<&str>,
    book_layout: bool,
) -> Typography {
    // The Margins slider narrows or widens the text column on the fixed card.
    let margin = prefs.epub_page_margins.clamp(8.0, 64.0);
    let mut typo = Typography {
        font_size: 17.0 * prefs.epub_font_size.clamp(0.7, 2.0) as f32,
        line_height: if prefs.epub_line_height > 0.0 {
            prefs.epub_line_height.clamp(1.2, 2.2) as f32
        } else {
            Typography::default().line_height
        },
        column_scale: (1.0 - (margin - 28.0) / 100.0).clamp(0.6, 1.4) as f32,
        justify: prefs.epub_text_align == "justify",
        book_layout,
        // Keep the book's own designed chapters in every theme: the GPU page
        // pass adapts colours to the theme paper and ink.
        design: Design::Auto,
        language: language
            .filter(|l| !l.is_empty())
            .map_or_else(|| Typography::default().language, str::to_owned),
        ..Typography::default()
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
    /// Opens and lays out the whole book once. `language` comes from the OPF
    /// already parsed by `ComicArchive`, avoiding a second layout pass.
    #[cfg(test)]
    pub fn open(
        path: &Path,
        prefs: &AppPreferences,
        language: Option<&str>,
        book_layout: bool,
    ) -> Result<Self, String> {
        Self::open_with_progress(path, prefs, language, book_layout, &|_| {})
    }

    /// Opens and lays out the whole book once, reporting file-read and
    /// typesetting progress. `language` comes from the OPF already parsed by
    /// `ComicArchive`, avoiding a second layout pass.
    pub fn open_with_progress(
        path: &Path,
        prefs: &AppPreferences,
        language: Option<&str>,
        book_layout: bool,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        let bytes = std::sync::Arc::new(kmviewer_archive::read_file_with_progress(
            path,
            &|done, total| on_progress(OpenProgress::bytes(OpenStage::Read, done, total)),
        )?);
        on_progress(OpenProgress::indeterminate(OpenStage::Layout));
        let typo = typography_for(prefs, language, book_layout);
        let book =
            Book::open(bytes.clone(), &typo).map_err(|e| format!("Could not open EPUB: {e}"))?;
        Ok(Self {
            bytes,
            state: RwLock::new(EpubState {
                book,
                typo,
                generation: 1,
            }),
        })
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
        self.read(|s| page_sizes(&s.book))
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

    /// Layout size of page `index` in layout units.
    pub fn page_size(&self, index: usize) -> Option<(f32, f32)> {
        self.read(|s| (index < s.book.page_count()).then(|| s.book.size(index)))
    }

    /// Rasterizes `region` of `index` at `scale` into theme-neutral premultiplied
    /// RGBA8. A zero `region` renders the whole page.
    pub fn render_rgba(&self, index: usize, scale: f32, region: [u32; 4]) -> Option<RasterImage> {
        let scale = if scale.is_finite() {
            scale.clamp(0.25, 6.0)
        } else {
            2.0
        };
        self.read(|s| {
            if index >= s.book.page_count() {
                return None;
            }
            let area = match region {
                [0, 0, 0, 0] => {
                    let (w, h) = s.book.size(index);
                    [
                        0,
                        0,
                        ((w * scale).ceil() as u32).clamp(1, MAX_RASTER_SIDE),
                        ((h * scale).ceil() as u32).clamp(1, MAX_RASTER_SIDE),
                    ]
                }
                [x, y, w, h] => [
                    x,
                    y,
                    w.clamp(1, MAX_RASTER_SIDE),
                    h.clamp(1, MAX_RASTER_SIDE),
                ],
            };
            let pixels = s.book.render(index, scale, area)?;
            Some(RasterImage {
                width: pixels.width,
                height: pixels.height,
                rgba: pixels.rgba,
            })
        })
    }

    /// Normalized stream band `[x, y, w, h]` of every page: the column cut to
    /// its text (plus slack for overhanging glyphs), laid edge to edge in
    /// continuous scroll so the book reads as one column without page gaps.
    pub fn bands(&self) -> Vec<[f32; 4]> {
        const SLACK: f32 = 24.0;
        self.read(|s| {
            let count = s.book.page_count();
            let bands = s.book.bands();
            (0..count)
                .map(|p| {
                    let (pw, ph) = s.book.size(p);
                    let (pw, ph) = (pw.max(1.0), ph.max(1.0));
                    let Some(band) = bands.get(p) else {
                        return [0.0, 0.0, 1.0, 1.0];
                    };
                    let x = (band.x - SLACK).max(0.0);
                    let y = (band.y - SLACK).max(0.0);
                    let right = (band.x + band.width + SLACK).min(pw);
                    let bottom = (band.y + band.height + SLACK).min(ph);
                    let w = (right - x).max(1.0);
                    let h = (bottom - y).max(1.0);
                    [x / pw, y / ph, (w / pw).min(1.0), (h / ph).min(1.0)]
                })
                .collect()
        })
    }

    /// Straight-alpha RGBA (at most `side` on its long edge) of the picture
    /// under normalized point `(nx, ny)` on `index`, for the image viewer.
    pub fn picture_at(
        &self,
        index: usize,
        nx: f32,
        ny: f32,
        side: u32,
    ) -> Option<(u32, u32, Vec<u8>)> {
        self.read(|s| {
            if index >= s.book.page_count() {
                return None;
            }
            let (pw, ph) = s.book.size(index);
            let picture = s.book.picture_at(index, nx * pw, ny * ph)?;
            picture.thumbnail(side)
        })
    }

    /// Normalized boxes of pictures and colour emoji on `index` that the GPU
    /// page pass must leave untoned (so greyscale art is never recoloured).
    pub fn page_media(&self, index: usize) -> Vec<[f32; 4]> {
        self.read(|s| {
            if index >= s.book.page_count() {
                return Vec::new();
            }
            let (pw, ph) = s.book.size(index);
            let (pw, ph) = (pw.max(1.0), ph.max(1.0));
            s.book
                .pictures(index)
                .into_iter()
                .chain(s.book.emojis(index))
                .filter_map(|[x, y, w, h]| {
                    let nx = (x / pw).clamp(0.0, 1.0);
                    let ny = (y / ph).clamp(0.0, 1.0);
                    let nw = (w / pw).clamp(0.0, 1.0 - nx);
                    let nh = (h / ph).clamp(0.0, 1.0 - ny);
                    (nw > 0.0 && nh > 0.0).then_some([nx, ny, nw, nh])
                })
                .take(MAX_PICTURE_RECTS)
                .collect()
        })
    }

    /// Text lines of `index` in normalized top-left page coordinates, keeping
    /// per-character boxes and paragraph-wrap flags for precise selection.
    pub fn page_lines(&self, index: usize) -> Vec<TextBlock> {
        self.read(|s| {
            if index >= s.book.page_count() {
                return Vec::new();
            }
            let (pw, ph) = s.book.size(index);
            let (pw, ph) = (pw.max(1.0) as f64, ph.max(1.0) as f64);
            let lines = s.book.text(index);
            let mut out: Vec<TextBlock> = Vec::with_capacity(lines.len());
            for (i, line) in lines.iter().enumerate() {
                let mut text = String::with_capacity(line.chars.len());
                let mut chars = Vec::with_capacity(line.chars.len());
                let (mut x0, mut y0) = (f32::INFINITY, f32::INFINITY);
                let (mut x1, mut y1) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
                for ch in &line.chars {
                    let [x, y, w, h] = ch.rect;
                    x0 = x0.min(x);
                    y0 = y0.min(y);
                    x1 = x1.max(x + w);
                    y1 = y1.max(y + h);
                    if ch.ch == '\u{00ad}' {
                        continue;
                    }
                    text.push(ch.ch);
                    let cx = (f64::from(x) / pw).clamp(0.0, 1.0);
                    let cy = (f64::from(y) / ph).clamp(0.0, 1.0);
                    chars.push(TextChar {
                        ch: ch.ch.to_string(),
                        x: cx,
                        y: cy,
                        width: (f64::from(w) / pw).clamp(0.0, 1.0 - cx),
                        height: (f64::from(h) / ph).clamp(0.0, 1.0 - cy),
                    });
                }
                if text.trim().is_empty() || !x0.is_finite() {
                    continue;
                }
                let x = (f64::from(x0) / pw).clamp(0.0, 1.0);
                let y = (f64::from(y0) / ph).clamp(0.0, 1.0);
                let joins_next = lines.get(i + 1).is_some_and(|next| next.wraps);
                out.push(TextBlock {
                    text: text.trim_end().to_owned(),
                    x,
                    y,
                    width: (f64::from(x1 - x0) / pw).clamp(0.0, 1.0 - x),
                    height: (f64::from(y1 - y0) / ph).clamp(0.0, 1.0 - y),
                    chars,
                    joins_next,
                });
            }
            out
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
    /// Each hit lands on the page holding the match itself, not its block start.
    pub fn search(&self, query: &str, start: u32, limit: u32) -> TextSearchBatch {
        let needle = query.trim().to_lowercase();
        let (raw, end, done): (Vec<(u32, String)>, u32, bool) = self.read(|s| {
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
                    let offset = floor_boundary(&text, pos);
                    let page = s.book.locate(Anchor {
                        block: block_index as usize,
                        offset,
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
            .into_iter()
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

    /// Re-typesets for new preferences / spread gutter, keeping `current_page`'s
    /// anchor. Returns `(new_page, page_count, sizes)`.
    pub fn retypeset(
        &self,
        prefs: &AppPreferences,
        book_layout: bool,
        current_page: usize,
    ) -> (usize, usize, Vec<(u32, u32)>) {
        let mut guard = self.state.write().unwrap_or_else(|e| e.into_inner());
        let language = guard.book.language().map(str::to_owned);
        let typo = typography_for(prefs, language.as_deref(), book_layout);
        if guard.typo == typo {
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
            guard.generation += 1;
            drop(guard);
            return self.read(|s| {
                let page = anchor.map(|a| s.book.locate(a)).unwrap_or(0);
                (page, s.book.page_count(), page_sizes(&s.book))
            });
        }
        let count = guard.book.page_count();
        let sizes = page_sizes(&guard.book);
        (current_page.min(count.saturating_sub(1)), count, sizes)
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

    fn fixture(name: &str) -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/fixtures")
            .join(name)
    }

    #[test]
    fn opens_renders_searches_and_retypesets_novel() {
        let prefs = AppPreferences::from(store::StoredPreferences::default());
        let book = EpubBook::open(&fixture("novel.epub"), &prefs, Some("en"), false).unwrap();
        assert!(book.page_count() >= 3);
        assert_eq!(book.title().as_deref(), Some("Novel EPUB"));
        assert!(book.toc().iter().any(|t| t.label == "Chapter Two"));

        let rendered = book.render_rgba(1, 2.0, [0; 4]).unwrap();
        assert!(rendered.width > 500 && rendered.height > 500);
        assert_eq!(
            rendered.rgba.len(),
            (rendered.width * rendered.height * 4) as usize
        );
        let lines = book.page_lines(1);
        let fox = lines
            .iter()
            .find(|l| l.text.contains("quick brown fox"))
            .expect("fixture line");
        assert!(!fox.chars.is_empty(), "character boxes are preserved");
        assert!(
            book.page_links(1)
                .iter()
                .any(|l| l.kind == "note" && l.text.contains("fox"))
        );

        // Stream bands cover every page and trim the card's blank margins.
        let bands = book.bands();
        assert_eq!(bands.len(), book.page_count());
        assert!(bands[1][3] > 0.0 && bands[1][3] < 1.0);

        // The fixture illustration sits on page 1 and opens at full size.
        let media = book.page_media(1);
        let art = media.first().expect("fixture illustration");
        let picture = book
            .picture_at(1, art[0] + art[2] / 2.0, art[1] + art[3] / 2.0, 512)
            .expect("picture under its own box");
        assert!(picture.0 > 0 && picture.1 > 0);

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
        let (moved, count, sizes) = book.retypeset(&bigger, false, hit_page);
        assert!(sizes.len() == count && moved < count);
    }
}
