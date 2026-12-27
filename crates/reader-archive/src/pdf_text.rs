//! Native text-layer extraction for PDFs via hayro's interpreter.
//!
//! Text PDFs carry exact characters (through encodings and ToUnicode CMaps)
//! and glyph positions, so we read them directly instead of rasterizing the
//! page and running OCR. Output uses the same normalized top-left `TextBlock`
//! coordinates as OCR, so selection, copy, speech and Find work unchanged.

use hayro::hayro_interpret::font::{Glyph, GlyphRun};
use hayro::hayro_interpret::hayro_cmap::{BfString, WritingMode};
use hayro::hayro_interpret::hayro_syntax::Pdf;
use hayro::hayro_interpret::hayro_syntax::page::Page;
use hayro::hayro_interpret::{
    BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps,
    InterpreterCache, InterpreterSettings, SoftMask, TransformExt, interpret_page,
};
use hayro::kurbo::{Affine, BezPath, Rect, Shape};
use kmviewer_core::{TextBlock, TextChar};

struct GlyphItem {
    text: String,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    /// Font size normalized along the advance axis (page width for horizontal
    /// text, page height for vertical text), matching gap units.
    em: f64,
    vertical: bool,
}

impl GlyphItem {
    fn width(&self) -> f64 {
        (self.x1 - self.x0).max(0.0)
    }

    fn height(&self) -> f64 {
        (self.y1 - self.y0).max(0.0)
    }

    fn cx(&self) -> f64 {
        (self.x0 + self.x1) * 0.5
    }

    fn cy(&self) -> f64 {
        (self.y0 + self.y1) * 0.5
    }
}

struct TextCollector {
    page_w: f64,
    page_h: f64,
    items: Vec<GlyphItem>,
}

impl TextCollector {
    fn glyph_rect(&self, glyph: &Glyph<'_>, m: Affine, vertical: bool) -> Rect {
        if let Glyph::Outline(outline) = glyph {
            let path = outline.outline();
            if !path.elements().is_empty() {
                let bb = path.bounding_box();
                if bb.width() > 0.0 && bb.height() > 0.0 {
                    return transform_bbox(m, bb);
                }
            }
        }
        // Spaces, Type 3 glyphs and empty outlines have no outline box; approximate
        // from the advance width and a typical ascender/descender box in glyph space.
        // Glyph space is 1000 units per em (matching `PositionedGlyph::transform`).
        let adv = match glyph {
            Glyph::Outline(o) => o.advance_width().unwrap_or(500.0) as f64,
            Glyph::Type3(t) => t.advance_width().unwrap_or(500.0) as f64,
        }
        .clamp(200.0, 2000.0);
        let local = if vertical {
            Rect::new(0.0, -adv, 1000.0, 200.0)
        } else {
            Rect::new(0.0, -200.0, adv, 850.0)
        };
        transform_bbox(m, local)
    }
}

fn transform_bbox(m: Affine, r: Rect) -> Rect {
    let pts = [
        m * kurbo_pt(r.x0, r.y0),
        m * kurbo_pt(r.x1, r.y0),
        m * kurbo_pt(r.x0, r.y1),
        m * kurbo_pt(r.x1, r.y1),
    ];
    let x0 = pts.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
    let y0 = pts.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
    let x1 = pts.iter().map(|p| p.x).fold(f64::NEG_INFINITY, f64::max);
    let y1 = pts.iter().map(|p| p.y).fold(f64::NEG_INFINITY, f64::max);
    Rect::new(x0, y0, x1, y1)
}

fn kurbo_pt(x: f64, y: f64) -> hayro::kurbo::Point {
    hayro::kurbo::Point::new(x, y)
}

impl<'a> Device<'a> for TextCollector {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'a>, _: &DrawMode) {}
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(
        &mut self,
        _: f32,
        _: Option<SoftMask<'a>>,
        _: BlendMode,
        _: bool,
        _: bool,
    ) {
    }
    fn draw_image(&mut self, _: Image<'a, '_>, _: ImageDrawProps<'a>) {}
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}

    fn draw_glyph_run(&mut self, glyph_run: &GlyphRun<'_, 'a>, props: DrawProps<'a>, _: &DrawMode) {
        let vertical = glyph_run.writing_mode() == WritingMode::Vertical;
        for glyph in glyph_run.glyphs() {
            let Some(uni) = glyph.as_unicode() else {
                continue;
            };
            let text = match uni {
                BfString::Char(c) => c.to_string(),
                BfString::String(s) => s,
            };
            // Drop control characters (some producers map glyphs to NUL); keep spaces.
            let text: String = text.chars().filter(|c| !c.is_control()).collect();
            if text.is_empty() {
                continue;
            }
            let m = props.transform * glyph.transform();
            let [a, b, c, d, _, _] = m.as_coeffs();
            // `glyph.transform()` scales 1000-unit glyph space into page points.
            let font_size = a.hypot(b).max(c.hypot(d)) * 1000.0;
            if font_size < 1.0 {
                continue;
            }
            let r = self.glyph_rect(glyph, m, vertical);
            let (x0, y0) = (r.x0 / self.page_w, r.y0 / self.page_h);
            let (x1, y1) = (r.x1 / self.page_w, r.y1 / self.page_h);
            if x1 <= 0.0 || y1 <= 0.0 || x0 >= 1.0 || y0 >= 1.0 {
                continue;
            }
            self.items.push(GlyphItem {
                text,
                x0: x0.clamp(0.0, 1.0),
                y0: y0.clamp(0.0, 1.0),
                x1: x1.clamp(0.0, 1.0),
                y1: y1.clamp(0.0, 1.0),
                em: font_size / if vertical { self.page_h } else { self.page_w },
                vertical,
            });
        }
    }
}

fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x3000..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
            | 0x20000..=0x2FA1F
    )
}

fn overlap(a0: f64, a1: f64, b0: f64, b1: f64) -> f64 {
    let inter = (a1.min(b1) - a0.max(b0)).max(0.0);
    let smaller = (a1 - a0).min(b1 - b0);
    if smaller <= 0.0 { 0.0 } else { inter / smaller }
}

fn finish_block(
    text: String,
    chars: Vec<TextChar>,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    out: &mut Vec<TextBlock>,
) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return;
    }
    let width = (x1 - x0).max(0.0);
    let height = (y1 - y0).max(0.0);
    if width <= 0.0 || height <= 0.0 {
        return;
    }
    let y = y0.clamp(0.0, 1.0);
    let h = height.min(1.0 - y);
    // Drop leading/trailing spaces so caret offsets line up with `text`.
    let lead = text.len() - text.trim_start().len();
    let trail = text.trim_end().len();
    let chars: Vec<TextChar> = chars
        .into_iter()
        .skip(lead)
        .take(trail.saturating_sub(lead))
        .collect();
    out.push(TextBlock {
        text: trimmed.to_owned(),
        x: x0.clamp(0.0, 1.0),
        y,
        width: width.min(1.0 - x0.clamp(0.0, 1.0)),
        height: h,
        chars,
        joins_next: false,
    });
}

/// Pushes each character of `g` with a share of its box, plus a synthetic
/// space box when `space_before` spans a visual gap.
fn push_glyph_chars(g: &GlyphItem, space_before: Option<(f64, f64)>, chars: &mut Vec<TextChar>) {
    if let Some((sx, sw)) = space_before
        && sw > 0.0
    {
        chars.push(TextChar {
            ch: " ".to_owned(),
            x: sx.clamp(0.0, 1.0),
            y: g.y0.clamp(0.0, 1.0),
            width: sw.min(1.0 - sx.clamp(0.0, 1.0)),
            height: g.height().min(1.0 - g.y0.clamp(0.0, 1.0)),
        });
    }
    let count = g.text.chars().count().max(1) as f64;
    let x = g.x0.clamp(0.0, 1.0);
    let y = g.y0.clamp(0.0, 1.0);
    let h = g.height().min(1.0 - y);
    if g.vertical {
        let step = g.height() / count;
        for (i, ch) in g.text.chars().enumerate() {
            let cy = (g.y0 + step * i as f64).clamp(0.0, 1.0);
            chars.push(TextChar {
                ch: ch.to_string(),
                x,
                y: cy,
                width: g.width().min(1.0 - x),
                height: step.min(1.0 - cy),
            });
        }
    } else {
        let step = g.width() / count;
        for (i, ch) in g.text.chars().enumerate() {
            let cx = (g.x0 + step * i as f64).clamp(0.0, 1.0);
            chars.push(TextChar {
                ch: ch.to_string(),
                x: cx,
                y,
                width: step.min(1.0 - cx),
                height: h,
            });
        }
    }
}

/// Groups horizontal glyphs into top-to-bottom lines, splitting columns on wide gaps.
fn group_horizontal(mut items: Vec<GlyphItem>) -> Vec<TextBlock> {
    items.sort_by(|a, b| a.cy().total_cmp(&b.cy()).then(a.x0.total_cmp(&b.x0)));
    let mut lines: Vec<Vec<GlyphItem>> = Vec::new();
    for item in items {
        let joins = lines.last_mut().is_some_and(|line| {
            let ly0 = line.iter().map(|g| g.y0).fold(f64::INFINITY, f64::min);
            let ly1 = line.iter().map(|g| g.y1).fold(f64::NEG_INFINITY, f64::max);
            let lcy = (ly0 + ly1) * 0.5;
            overlap(ly0, ly1, item.y0, item.y1) >= 0.5
                || (item.cy() - lcy).abs() <= 0.45 * (ly1 - ly0).max(item.height())
        });
        if joins {
            lines.last_mut().unwrap().push(item);
        } else {
            lines.push(vec![item]);
        }
    }

    let mut out = Vec::new();
    for mut line in lines {
        line.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        // Gap thresholds follow the font size, not the outline height, so
        // letter side bearings never turn into spaces.
        let em = line.iter().map(|g| g.em).fold(0.0, f64::max);
        let mut text = String::new();
        let mut chars: Vec<TextChar> = Vec::new();
        let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, 0.0_f64, 0.0_f64);
        for g in line {
            let gap = if text.is_empty() { 0.0 } else { g.x0 - x1 };
            let mut space = None;
            if !text.is_empty() && gap > 1.5 * em {
                finish_block(
                    std::mem::take(&mut text),
                    std::mem::take(&mut chars),
                    x0,
                    y0,
                    x1,
                    y1,
                    &mut out,
                );
                x0 = f64::INFINITY;
                y0 = f64::INFINITY;
                y1 = 0.0;
            } else if gap > 0.24 * em
                && !text.ends_with(char::is_whitespace)
                && !g.text.starts_with(char::is_whitespace)
                && !text.chars().next_back().is_some_and(is_cjk)
                && !g.text.chars().next().is_some_and(is_cjk)
            {
                text.push(' ');
                space = Some((x1, gap));
            }
            if !(text.ends_with(' ') && g.text.chars().all(|c| c == ' ')) {
                text.push_str(&g.text);
                push_glyph_chars(&g, space, &mut chars);
            }
            x0 = x0.min(g.x0);
            y0 = y0.min(g.y0);
            x1 = x1.max(g.x1);
            y1 = y1.max(g.y1);
        }
        finish_block(text, chars, x0, y0, x1, y1, &mut out);
    }
    out
}

/// Groups vertical glyphs into right-to-left columns read top to bottom.
fn group_vertical(mut items: Vec<GlyphItem>) -> Vec<TextBlock> {
    items.sort_by(|a, b| b.cx().total_cmp(&a.cx()).then(a.y0.total_cmp(&b.y0)));
    let mut cols: Vec<Vec<GlyphItem>> = Vec::new();
    for item in items {
        let joins = cols.last_mut().is_some_and(|col| {
            let cx0 = col.iter().map(|g| g.x0).fold(f64::INFINITY, f64::min);
            let cx1 = col.iter().map(|g| g.x1).fold(f64::NEG_INFINITY, f64::max);
            let ccx = (cx0 + cx1) * 0.5;
            overlap(cx0, cx1, item.x0, item.x1) >= 0.5
                || (item.cx() - ccx).abs() <= 0.45 * (cx1 - cx0).max(item.width())
        });
        if joins {
            cols.last_mut().unwrap().push(item);
        } else {
            cols.push(vec![item]);
        }
    }

    let mut out = Vec::new();
    for mut col in cols {
        col.sort_by(|a, b| a.y0.total_cmp(&b.y0));
        let em = col.iter().map(|g| g.em).fold(0.0, f64::max);
        let mut text = String::new();
        let mut chars: Vec<TextChar> = Vec::new();
        let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, 0.0_f64, 0.0_f64);
        for g in col {
            let gap = if text.is_empty() { 0.0 } else { g.y0 - y1 };
            if !text.is_empty() && gap > 1.5 * em {
                finish_block(
                    std::mem::take(&mut text),
                    std::mem::take(&mut chars),
                    x0,
                    y0,
                    x1,
                    y1,
                    &mut out,
                );
                x0 = f64::INFINITY;
                y0 = f64::INFINITY;
                y1 = 0.0;
            }
            text.push_str(&g.text);
            push_glyph_chars(&g, None, &mut chars);
            x0 = x0.min(g.x0);
            y0 = y0.min(g.y0);
            x1 = x1.max(g.x1);
            y1 = y1.max(g.y1);
        }
        finish_block(text, chars, x0, y0, x1, y1, &mut out);
    }
    out
}

/// Extracts the embedded text lines of page `index` in normalized top-left
/// coordinates. Returns an empty list for pages without a text layer.
pub fn extract_page_text(pdf: &Pdf, index: usize) -> Vec<TextBlock> {
    let Some(page) = pdf.pages().get(index) else {
        return Vec::new();
    };
    extract_from_page(page)
}

fn extract_from_page(page: &Page<'_>) -> Vec<TextBlock> {
    let (w, h) = page.render_dimensions();
    let (page_w, page_h) = (w.max(1.0) as f64, h.max(1.0) as f64);
    let transform = page.initial_transform(true).to_kurbo();
    let cache = InterpreterCache::new();
    let mut ctx = Context::new(
        transform,
        Rect::new(0.0, 0.0, page_w, page_h),
        &cache,
        page.xref(),
        InterpreterSettings::default(),
    );
    let mut collector = TextCollector {
        page_w,
        page_h,
        items: Vec::new(),
    };
    interpret_page(page, &mut ctx, &mut collector);

    let (vertical, horizontal): (Vec<_>, Vec<_>) =
        collector.items.into_iter().partition(|g| g.vertical);
    let mut blocks = group_horizontal(horizontal);
    blocks.extend(group_vertical(vertical));
    blocks
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds a minimal Helvetica PDF with one content stream per page.
    fn text_pdf(pages: &[&str]) -> Vec<u8> {
        let mut objs: Vec<String> = Vec::new();
        let kids: Vec<String> = (0..pages.len())
            .map(|i| format!("{} 0 R", 4 + i * 2))
            .collect();
        objs.push("<< /Type /Catalog /Pages 2 0 R >>".into());
        objs.push(format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            pages.len()
        ));
        objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into());
        for (i, stream) in pages.iter().enumerate() {
            let content_id = 5 + i * 2;
            objs.push(format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >>"
            ));
            objs.push(format!(
                "<< /Length {} >>\nstream\n{stream}\nendstream",
                stream.len()
            ));
        }
        let mut out = String::from("%PDF-1.4\n");
        let mut offsets = Vec::new();
        for (i, body) in objs.iter().enumerate() {
            offsets.push(out.len());
            out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
        }
        let xref = out.len();
        out.push_str(&format!(
            "xref\n0 {}\n0000000000 65535 f \n",
            objs.len() + 1
        ));
        for off in offsets {
            out.push_str(&format!("{off:010} 00000 n \n"));
        }
        out.push_str(&format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objs.len() + 1
        ));
        out.into_bytes()
    }

    #[test]
    fn extracts_lines_in_reading_order_with_normalized_boxes() {
        let bytes = text_pdf(&[
            "BT /F1 24 Tf 50 500 Td (HELLO KMVIEWER) Tj ET BT /F1 16 Tf 50 440 Td (THIS IS PAGE ONE) Tj ET",
            "BT /F1 20 Tf 40 520 Td (SECOND) Tj ( CHAPTER) Tj ET",
            "0 0 1 rg 10 10 100 100 re f",
        ]);
        let pdf = Pdf::new(bytes).unwrap();
        let p1 = extract_page_text(&pdf, 0);
        assert_eq!(
            p1.iter().map(|b| b.text.as_str()).collect::<Vec<_>>(),
            ["HELLO KMVIEWER", "THIS IS PAGE ONE"]
        );
        // 50pt from the left of a 400pt page; baseline 500pt from the bottom of 600pt.
        assert!((p1[0].x - 0.125).abs() < 0.02, "x = {}", p1[0].x);
        assert!(p1[0].y > 0.08 && p1[0].y < 0.2, "y = {}", p1[0].y);
        assert!(p1[0].width > 0.3 && p1[0].height > 0.02);
        assert!(p1[1].y > p1[0].y + 0.05);

        let p2 = extract_page_text(&pdf, 1);
        assert_eq!(p2.len(), 1);
        assert_eq!(p2[0].text, "SECOND CHAPTER");

        assert!(extract_page_text(&pdf, 2).is_empty());
    }
}
