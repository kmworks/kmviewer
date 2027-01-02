//! `kmviewer`'s native comic engine: archive reading (CBZ, CBR, CB7, CBT and
//! image folders), background page extraction with prefetching, and persistent
//! reading progress and recent books.

mod epub_book;
mod gpu_page;
mod ocr;

use kmviewer_archive as archive;
pub use kmviewer_core::{
    OpenProgress, OpenStage, PageText, TextBlock, TextSearchBatch, TextSearchHit,
};
use kmviewer_store as store;

use archive::{ComicArchive, prune_cache, touch_dir};
use nsh_core::access::file_url_path;
use nsh_core::element::pick_paths;
use nsh_core::file_dialog::{FileFilter, OpenDialog};
use nsh_core::prelude::*;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use store::{StoredPreferences, StoredProgress, StoredSettings};

const DEFAULT_PREFETCH_BEFORE: usize = 3;
const DEFAULT_PREFETCH_AFTER: usize = 5;
const MAX_PREFETCH_REACH: usize = 12;
const MAX_CACHE_BYTES: u64 = 512 * 1024 * 1024;
/// Local copies of books opened from network volumes (LRU-bounded).
const MAX_STAGED_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// What the nshm exports to TSX, imported from `kmviewer-native`.
#[native_module("kmviewer-native")]
fn native(registry: &mut Registry) {
    use nsh_gpu::GpuRegistry;
    registry
        .module::<Comic>()
        .class::<ComicBook>()
        .gpu_renderer(gpu_page::RENDERER_NAME, gpu_page::RasterPageRenderer::new);
}

/// Page turning direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ReadingDirection {
    /// Left to right (Western comics).
    Ltr,
    /// Right to left (manga).
    Rtl,
}

impl ReadingDirection {
    fn as_str(self) -> &'static str {
        match self {
            Self::Ltr => "ltr",
            Self::Rtl => "rtl",
        }
    }

    fn parse(s: &str) -> Self {
        if s == "ltr" { Self::Ltr } else { Self::Rtl }
    }
}

/// How pages are laid out in the viewport.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum LayoutMode {
    /// One page at a time.
    Single,
    /// Two-page spreads of known portrait pages when the viewport is wide
    /// enough; falls back to a single page in narrow or portrait windows.
    Auto,
    /// Two-page spreads; wide pages and optionally the cover stand alone.
    Double,
    /// Vertical continuous scroll (webtoon).
    Continuous,
}

impl LayoutMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Single => "single",
            Self::Auto => "auto",
            Self::Double => "double",
            Self::Continuous => "continuous",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "auto" => Self::Auto,
            "double" => Self::Double,
            "continuous" => Self::Continuous,
            _ => Self::Single,
        }
    }
}

/// How a page fits the viewport before user zoom.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum FitMode {
    /// Fit the whole page inside the viewport.
    Page,
    /// Match the viewport width.
    Width,
    /// Match the viewport height.
    Height,
    /// Natural pixel size (1:1 at 1x scale).
    Original,
}

impl FitMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Page => "page",
            Self::Width => "width",
            Self::Height => "height",
            Self::Original => "original",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "width" => Self::Width,
            "height" => Self::Height,
            "original" => Self::Original,
            _ => Self::Page,
        }
    }
}

/// App-wide light/dark appearance preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ColorSchemePreference {
    /// Follow the operating system's appearance.
    System,
    /// Always use light mode.
    Light,
    /// Always use dark mode.
    Dark,
}

impl ColorSchemePreference {
    fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "light" => Self::Light,
            "dark" => Self::Dark,
            _ => Self::System,
        }
    }
}

/// Unified reader theme choice across comics, PDFs and EPUBs; each choice
/// resolves to a light or dark paper/ink palette following the color scheme.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ReaderThemeChoice {
    /// Crisp white paper in light mode, deep near-black in dark mode.
    Default,
    /// Soft off-white paper in light mode, muted charcoal in dark mode.
    Quiet,
    /// Warm sepia paper in light mode, warm dark brown in dark mode.
    Sepia,
    /// Soft eye-care green in light mode, deep forest green in dark mode.
    Green,
}

impl ReaderThemeChoice {
    fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Quiet => "quiet",
            Self::Sepia => "sepia",
            Self::Green => "green",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "quiet" => Self::Quiet,
            "sepia" => Self::Sepia,
            "green" => Self::Green,
            _ => Self::Default,
        }
    }
}

fn migrate_color_scheme(p: &StoredPreferences) -> ColorSchemePreference {
    if !p.color_scheme.is_empty() {
        return ColorSchemePreference::parse(&p.color_scheme);
    }
    match p.background_style.as_str() {
        "white" | "sepia" => ColorSchemePreference::Light,
        _ => ColorSchemePreference::Dark,
    }
}

fn migrate_reader_theme(p: &StoredPreferences) -> ReaderThemeChoice {
    if !p.reader_theme.is_empty() {
        return ReaderThemeChoice::parse(&p.reader_theme);
    }
    match p.background_style.as_str() {
        "sepia" => ReaderThemeChoice::Sepia,
        "gray" => ReaderThemeChoice::Quiet,
        _ => match p.epub_theme.as_str() {
            "sepia" => ReaderThemeChoice::Sepia,
            _ => ReaderThemeChoice::Default,
        },
    }
}

fn legacy_background_style(
    theme: ReaderThemeChoice,
    scheme: ColorSchemePreference,
    blurred: bool,
) -> &'static str {
    if blurred {
        return "blurred";
    }
    match (theme, scheme) {
        (ReaderThemeChoice::Sepia, _) => "sepia",
        (ReaderThemeChoice::Quiet, _) => "gray",
        (_, ColorSchemePreference::Light) => "white",
        _ => "dark",
    }
}

fn legacy_epub_theme(theme: ReaderThemeChoice, scheme: ColorSchemePreference) -> &'static str {
    match (theme, scheme) {
        (ReaderThemeChoice::Sepia, ColorSchemePreference::Dark) => "night",
        (ReaderThemeChoice::Sepia, _) => "sepia",
        (_, ColorSchemePreference::Light) => "day",
        _ => "night",
    }
}

/// Animation used when turning between adjacent pages in paged layouts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PageTransitionStyle {
    /// The outgoing page slides away like a cover over the stationary next page.
    Cover,
    /// Outgoing and incoming pages scroll together as a continuous strip.
    Scroll,
    /// A soft band sweeps across from the incoming edge, refreshing into the next page.
    Refresh,
    /// The incoming page cross-fades in place over the current page.
    Fade,
    /// Instant page swap without animation.
    None,
}

impl PageTransitionStyle {
    fn as_str(self) -> &'static str {
        match self {
            Self::Cover => "cover",
            Self::Scroll => "scroll",
            Self::Refresh => "refresh",
            Self::Fade => "fade",
            Self::None => "none",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "scroll" => Self::Scroll,
            "refresh" => Self::Refresh,
            "fade" => Self::Fade,
            "none" => Self::None,
            _ => Self::Cover,
        }
    }
}

/// How aggressively nearby pages are extracted and decoded ahead of turns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PreloadProfile {
    /// Minimal window (1 back, 3 ahead) to reduce memory usage.
    LowMemory,
    /// Default window (3 back, 5 ahead).
    Balanced,
    /// Wide window (5 back, 7 ahead) for instant page turns.
    FastTurns,
}

impl PreloadProfile {
    fn as_str(self) -> &'static str {
        match self {
            Self::LowMemory => "lowMemory",
            Self::Balanced => "balanced",
            Self::FastTurns => "fastTurns",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "lowMemory" => Self::LowMemory,
            "fastTurns" => Self::FastTurns,
            _ => Self::Balanced,
        }
    }
}

/// Normalizes a rotation angle to `0`, `90`, `180` or `270` degrees clockwise.
fn normalize_rotation(degrees: u32) -> u32 {
    match degrees % 360 {
        90 => 90,
        180 => 180,
        270 => 270,
        _ => 0,
    }
}

/// Reader settings saved per book and as defaults for new books.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ReaderSettings {
    /// Page turning direction.
    pub direction: ReadingDirection,
    /// Page layout mode.
    pub layout: LayoutMode,
    /// Initial fit mode.
    pub fit: FitMode,
    /// In double-page mode, show page 1 alone on the right (or left).
    pub cover_alone: bool,
    /// Clockwise page rotation in degrees: `0`, `90`, `180` or `270`.
    pub rotation: u32,
    /// In double-page mode, shift pairing by one page to fix misaligned spreads.
    pub spread_offset: bool,
    /// 0-based page indices hidden from reading order.
    pub hidden_pages: Vec<u32>,
}

impl From<StoredSettings> for ReaderSettings {
    fn from(s: StoredSettings) -> Self {
        Self {
            direction: ReadingDirection::parse(&s.direction),
            layout: LayoutMode::parse(&s.layout),
            fit: FitMode::parse(&s.fit),
            cover_alone: s.cover_alone,
            rotation: normalize_rotation(s.rotation),
            spread_offset: s.spread_offset,
            hidden_pages: s.hidden_pages,
        }
    }
}

impl From<ReaderSettings> for StoredSettings {
    fn from(s: ReaderSettings) -> Self {
        Self {
            direction: s.direction.as_str().to_owned(),
            layout: s.layout.as_str().to_owned(),
            fit: s.fit.as_str().to_owned(),
            cover_alone: s.cover_alone,
            rotation: normalize_rotation(s.rotation),
            spread_offset: s.spread_offset,
            hidden_pages: s.hidden_pages,
        }
    }
}

/// App-wide preferences edited in the Settings window.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AppPreferences {
    /// Never scale pages larger than their pixel size in fit modes.
    pub constrain_upscale: bool,
    /// Turn pages with a two-finger horizontal trackpad swipe.
    pub swipe_paging: bool,
    /// Double-click a page to toggle between fit and zoomed-in at the pointer.
    pub double_click_zoom: bool,
    /// Hide the mouse pointer in full screen while controls are hidden.
    pub hide_cursor_fullscreen: bool,
    /// Keep the floating controls visible in full screen.
    pub always_show_hud_fullscreen: bool,
    /// Loupe diameter in points (120–320).
    pub loupe_diameter: u32,
    /// Loupe magnification factor (1.5–4.0).
    pub loupe_zoom: f64,
    /// App-wide color scheme (`"system"`, `"light"` or `"dark"`).
    pub color_scheme: ColorSchemePreference,
    /// Unified reader theme across comics, PDFs and EPUBs (`"default"`, `"quiet"`, `"sepia"` or `"green"`).
    pub reader_theme: ReaderThemeChoice,
    /// Fill the comic reader backdrop with a blurred, dimmed copy of the current page.
    pub blurred_background: bool,
    /// Recognize text on pages for selection and search (macOS).
    pub live_text: bool,
    /// Reopen the books that were open when the app last quit.
    pub reopen_windows: bool,
    /// Open new reader windows in full screen (remembers the last window mode).
    pub full_screen: bool,
    /// Page turn transition style in paged layouts.
    pub page_transition: PageTransitionStyle,
    /// Animate click and keyboard page turns.
    pub animate_page_turns: bool,
    /// Show a quiet page number badge on pages (or a footer for text EPUBs).
    pub show_page_number: bool,
    /// Draw a soft shadow around pages and under sliding cover pages.
    pub show_page_shadow: bool,
    /// Show a thin reading progress bar along the bottom edge while controls are hidden.
    pub show_progress_bar: bool,
    /// Draw a soft dark gradient behind the top and bottom reader controls.
    pub controls_gradient: bool,
    /// Image preloading window profile.
    pub preload_profile: PreloadProfile,
    /// Page column width in continuous scroll, as a percentage of the viewport (50–100).
    pub webtoon_page_width: f64,
    /// Vertical gap between pages in continuous scroll, in points (0–32).
    pub webtoon_page_gap: f64,
    /// EPUB font family (`""` publisher default, `"serif"`, `"sans"`, or a custom font URL).
    pub epub_font_family: String,
    /// EPUB font size multiplier (0.7–2.0; 1.0 keeps the publisher size).
    pub epub_font_size: f64,
    /// EPUB line height (0 keeps the publisher value; otherwise 1.2–2.2).
    pub epub_line_height: f64,
    /// EPUB side margin in points (8–64).
    pub epub_page_margins: f64,
    /// EPUB text alignment: `"auto"`, `"left"` or `"justify"`.
    pub epub_text_align: String,
}

fn finite_or(v: f64, lo: f64, hi: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        fallback
    }
}

fn one_of(value: &str, allowed: &[&str], fallback: &str) -> String {
    if allowed.contains(&value) {
        value.to_owned()
    } else {
        fallback.to_owned()
    }
}

impl From<StoredPreferences> for AppPreferences {
    fn from(p: StoredPreferences) -> Self {
        Self {
            constrain_upscale: p.constrain_upscale,
            swipe_paging: p.swipe_paging,
            double_click_zoom: p.double_click_zoom,
            hide_cursor_fullscreen: p.hide_cursor_fullscreen,
            always_show_hud_fullscreen: p.always_show_hud_fullscreen,
            loupe_diameter: p.loupe_diameter.clamp(120, 320),
            loupe_zoom: finite_or(p.loupe_zoom, 1.5, 4.0, 2.0),
            color_scheme: migrate_color_scheme(&p),
            reader_theme: migrate_reader_theme(&p),
            blurred_background: p.blurred_background || p.background_style == "blurred",
            live_text: p.live_text,
            reopen_windows: p.reopen_windows,
            full_screen: p.full_screen,
            page_transition: PageTransitionStyle::parse(&p.page_transition),
            animate_page_turns: p.animate_page_turns,
            show_page_number: p.show_page_number,
            show_page_shadow: p.show_page_shadow,
            show_progress_bar: p.show_progress_bar,
            controls_gradient: p.controls_gradient,
            preload_profile: PreloadProfile::parse(&p.preload_profile),
            webtoon_page_width: finite_or(p.webtoon_page_width, 50.0, 100.0, 100.0),
            webtoon_page_gap: finite_or(p.webtoon_page_gap, 0.0, 32.0, 0.0),
            epub_font_family: p.epub_font_family,
            epub_font_size: finite_or(p.epub_font_size, 0.7, 2.0, 1.0),
            epub_line_height: if p.epub_line_height <= 0.0 {
                0.0
            } else {
                finite_or(p.epub_line_height, 1.2, 2.2, 0.0)
            },
            epub_page_margins: finite_or(p.epub_page_margins, 8.0, 64.0, 28.0),
            epub_text_align: one_of(&p.epub_text_align, &["auto", "left", "justify"], "auto"),
        }
    }
}

impl From<AppPreferences> for StoredPreferences {
    fn from(p: AppPreferences) -> Self {
        let clamped = AppPreferences::from(StoredPreferences {
            constrain_upscale: p.constrain_upscale,
            swipe_paging: p.swipe_paging,
            double_click_zoom: p.double_click_zoom,
            hide_cursor_fullscreen: p.hide_cursor_fullscreen,
            always_show_hud_fullscreen: p.always_show_hud_fullscreen,
            loupe_diameter: p.loupe_diameter,
            loupe_zoom: p.loupe_zoom,
            color_scheme: p.color_scheme.as_str().to_owned(),
            reader_theme: p.reader_theme.as_str().to_owned(),
            blurred_background: p.blurred_background,
            background_style: legacy_background_style(
                p.reader_theme,
                p.color_scheme,
                p.blurred_background,
            )
            .to_owned(),
            live_text: p.live_text,
            reopen_windows: p.reopen_windows,
            full_screen: p.full_screen,
            page_transition: p.page_transition.as_str().to_owned(),
            animate_page_turns: p.animate_page_turns,
            show_page_number: p.show_page_number,
            show_page_shadow: p.show_page_shadow,
            show_progress_bar: p.show_progress_bar,
            controls_gradient: p.controls_gradient,
            preload_profile: p.preload_profile.as_str().to_owned(),
            webtoon_page_width: p.webtoon_page_width,
            webtoon_page_gap: p.webtoon_page_gap,
            epub_theme: legacy_epub_theme(p.reader_theme, p.color_scheme).to_owned(),
            epub_font_family: p.epub_font_family,
            epub_font_size: p.epub_font_size,
            epub_line_height: p.epub_line_height,
            epub_page_margins: p.epub_page_margins,
            epub_text_align: p.epub_text_align,
        });
        Self {
            constrain_upscale: clamped.constrain_upscale,
            swipe_paging: clamped.swipe_paging,
            double_click_zoom: clamped.double_click_zoom,
            hide_cursor_fullscreen: clamped.hide_cursor_fullscreen,
            always_show_hud_fullscreen: clamped.always_show_hud_fullscreen,
            loupe_diameter: clamped.loupe_diameter,
            loupe_zoom: clamped.loupe_zoom,
            color_scheme: clamped.color_scheme.as_str().to_owned(),
            reader_theme: clamped.reader_theme.as_str().to_owned(),
            blurred_background: clamped.blurred_background,
            background_style: legacy_background_style(
                clamped.reader_theme,
                clamped.color_scheme,
                clamped.blurred_background,
            )
            .to_owned(),
            live_text: clamped.live_text,
            reopen_windows: clamped.reopen_windows,
            full_screen: clamped.full_screen,
            page_transition: clamped.page_transition.as_str().to_owned(),
            animate_page_turns: clamped.animate_page_turns,
            show_page_number: clamped.show_page_number,
            show_page_shadow: clamped.show_page_shadow,
            show_progress_bar: clamped.show_progress_bar,
            controls_gradient: clamped.controls_gradient,
            preload_profile: clamped.preload_profile.as_str().to_owned(),
            webtoon_page_width: clamped.webtoon_page_width,
            webtoon_page_gap: clamped.webtoon_page_gap,
            epub_theme: legacy_epub_theme(clamped.reader_theme, clamped.color_scheme).to_owned(),
            epub_font_family: clamped.epub_font_family,
            epub_font_size: clamped.epub_font_size,
            epub_line_height: clamped.epub_line_height,
            epub_page_margins: clamped.epub_page_margins,
            epub_text_align: clamped.epub_text_align,
        }
    }
}

/// Pixel dimensions of a page (`0` while not yet known).
#[derive(Debug, Clone, Copy, PartialEq, Eq, JsObject)]
pub struct PageSize {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
}

/// Metadata of an opened comic book.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct BookInfo {
    /// Absolute path of the archive or folder.
    pub path: String,
    /// Display title (file or folder name without extension).
    pub title: String,
    /// Source format: `"cbz"`, `"cbr"`, `"cb7"`, `"cbt"`, `"lha"`, `"pdf"` or `"folder"`.
    pub format: String,
    /// Filename encoding id used for archive entry names (`"auto"` by default).
    pub encoding: String,
    /// Total number of image pages.
    pub page_count: u32,
    /// Saved page index to resume at (0-based).
    pub initial_page: u32,
    /// Settings saved for this book, or the app defaults.
    pub settings: ReaderSettings,
    /// Local path of the cached cover image (`""` until loaded).
    pub cover_path: String,
    /// Known page sizes from earlier reads (index-aligned).
    pub sizes: Vec<PageSize>,
    /// Present for text and rich fixed-layout EPUBs rendered natively.
    pub epub: Option<EpubManifest>,
    /// Saved EPUB anchor (`"block:offset"`) to resume at, if any.
    pub initial_locator: Option<String>,
    /// GPU raster source id for `<GpuPage>` (`0` for image comics shown by `<Image>`).
    pub gpu_source_id: u64,
    /// How pages are drawn: `"epub"`, `"pdf"`, or `""` for `<Image>` comics.
    pub gpu_kind: String,
}

/// A normalized box (`0..1`, top-left origin) on a rendered page.
#[derive(Debug, Clone, Copy, PartialEq, JsObject)]
pub struct MediaRect {
    /// Left edge (0–1).
    pub x: f64,
    /// Top edge (0–1).
    pub y: f64,
    /// Width (0–1).
    pub width: f64,
    /// Height (0–1).
    pub height: f64,
}

/// One flattened table-of-contents entry of an EPUB.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct EpubTocItem {
    /// Entry title.
    pub label: String,
    /// Nesting depth (0 for top-level entries).
    pub depth: u32,
    /// Rendered page index the entry lands on.
    pub chapter: i32,
    /// Unused fragment placeholder (`""`).
    pub fragment: String,
}

/// Summary of a natively rendered EPUB.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct EpubManifest {
    /// `"reflowable"` or `"pre-paginated"`.
    pub layout: String,
    /// Right-to-left reading progression.
    pub rtl: bool,
    /// Whether the book uses vertical (CJK) writing.
    pub vertical: bool,
    /// Primary language tag (`""` when undeclared).
    pub language: String,
    /// Flattened table of contents with rendered page indices.
    pub toc: Vec<EpubTocItem>,
}

/// A clickable link or footnote on a rendered EPUB page (normalized rects).
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct EpubLink {
    /// Left edge (0–1).
    pub x: f64,
    /// Top edge (0–1).
    pub y: f64,
    /// Width (0–1).
    pub width: f64,
    /// Height (0–1).
    pub height: f64,
    /// `"page"`, `"note"` or `"external"`.
    pub kind: String,
    /// Target page index for `"page"` / `"note"`, else `-1`.
    pub target_page: i32,
    /// Footnote text for `"note"`.
    pub text: String,
    /// External URL for `"external"`.
    pub url: String,
}

/// Result of re-typesetting an EPUB after typography or viewport changes.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct EpubRelayout {
    /// Page index the previous page's anchor moved to.
    pub page: u32,
    /// New total page count.
    pub page_count: u32,
    /// New page sizes (index-aligned).
    pub sizes: Vec<PageSize>,
    /// Layout generation (changes whenever cached page images are invalidated).
    pub generation: u32,
}

/// A saved bookmark inside an EPUB.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct EpubBookmark {
    /// Stable identifier used to remove the bookmark.
    pub id: String,
    /// Display label (chapter title or excerpt).
    pub label: String,
    /// Readium-style locator JSON.
    pub locator: String,
    /// Spine chapter index.
    pub chapter: u32,
    /// 0-based global position index.
    pub position: u32,
}

/// One filename encoding offered in the View menu.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct EncodingOption {
    /// Encoding id passed to `ComicBook.setEncoding` (`"auto"` for default).
    pub id: String,
    /// Human-readable label.
    pub label: String,
}

/// One `ComicInfo.xml` metadata field.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct ComicInfoField {
    /// Tag name (`"Title"`, `"Writer"`, …).
    pub label: String,
    /// Tag text.
    pub value: String,
}

/// A text note bundled with the book (a `.txt`/`.nfo`/`.md` entry or the
/// archive comment).
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct TextNote {
    /// Entry file name or `"Archive comment"`.
    pub name: String,
    /// Decoded text content.
    pub text: String,
}

/// Metadata and text notes bundled with an opened book.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct BookNotes {
    /// Parsed `ComicInfo.xml` fields (empty when absent).
    pub info: Vec<ComicInfoField>,
    /// Reading direction declared by `ComicInfo.xml`'s `<Manga>` tag.
    pub right_to_left: Option<bool>,
    /// Text notes in natural file order.
    pub notes: Vec<TextNote>,
}

fn read_book_notes(archive: &ComicArchive) -> BookNotes {
    let (info, notes) = archive.read_notes();
    let (fields, right_to_left) = match info {
        Some(d) => (
            d.fields
                .into_iter()
                .map(|(label, value)| ComicInfoField { label, value })
                .collect(),
            d.right_to_left,
        ),
        None => (Vec::new(), None),
    };
    BookNotes {
        info: fields,
        right_to_left,
        notes: notes
            .into_iter()
            .map(|(name, text)| TextNote { name, text })
            .collect(),
    }
}

/// One extracted page ready for `<Image src={page.path} />`.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct LoadedPage {
    /// 0-based page index.
    pub index: u32,
    /// Absolute path of the extracted image file.
    pub path: String,
    /// Pixel width (`0` when the header could not be probed).
    pub width: u32,
    /// Pixel height (`0` when the header could not be probed).
    pub height: u32,
}

#[derive(Debug, Clone, Copy)]
struct PrefetchRequest {
    epoch: u64,
    center: usize,
    before: usize,
    after: usize,
}

/// Builds the forward-first extraction order around `center`.
fn prefetch_order(center: usize, count: usize, before: usize, after: usize) -> Vec<usize> {
    if count == 0 {
        return Vec::new();
    }
    let center = center.min(count - 1);
    let end = center.saturating_add(after).min(count - 1);
    let start = center.saturating_sub(before);
    (center..=end).chain((start..center).rev()).collect()
}

/// An entry in the recent books list.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct RecentBook {
    /// Absolute path of the archive or folder.
    pub path: String,
    /// Display title.
    pub title: String,
    /// Source format.
    pub format: String,
    /// Total number of pages.
    pub page_count: u32,
    /// Last read page index (0-based).
    pub last_page: u32,
    /// Unix timestamp (seconds) of the last read.
    pub updated_at: f64,
    /// Local path of the cached cover image (`""` if none).
    pub cover_path: String,
}

/// Comic file dialogs, opening books, defaults and recent history.
#[module]
pub struct Comic;

#[module]
impl Comic {
    /// File extensions `kmviewer` opens.
    pub fn supported_extensions() -> Vec<String> {
        [
            "cbz", "cbr", "cb7", "cbt", "zip", "rar", "7z", "tar", "lha", "lzh", "pdf",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect()
    }

    /// Filename encodings available for re-reading archive entry names.
    pub fn supported_encodings() -> Vec<EncodingOption> {
        archive::ENCODINGS
            .iter()
            .map(|(id, label)| EncodingOption {
                id: (*id).to_owned(),
                label: (*label).to_owned(),
            })
            .collect()
    }

    /// Shows the system open dialog filtered to comics, PDF and EPUB; resolves with
    /// the chosen path or `null` when cancelled.
    pub async fn pick_file() -> Result<Option<String>, String> {
        let picked = pick_paths(
            OpenDialog::files()
                .title("Open Comic")
                .button_label("Open")
                .filter(FileFilter::new(
                    "Comics, PDF & EPUB",
                    [
                        "cbz", "cbr", "cb7", "cbt", "zip", "rar", "7z", "tar", "lha", "lzh", "pdf",
                        "epub",
                    ],
                )),
        )
        .await?;
        Ok(picked
            .and_then(|mut paths| paths.drain(..).next())
            .map(|p| p.to_string_lossy().into_owned()))
    }

    /// Shows the system folder dialog to open a folder of images; resolves
    /// with the chosen path or `null` when cancelled.
    pub async fn pick_folder() -> Result<Option<String>, String> {
        let picked = pick_paths(
            OpenDialog::folders()
                .title("Open Image Folder")
                .button_label("Open"),
        )
        .await?;
        Ok(picked
            .and_then(|mut paths| paths.drain(..).next())
            .map(|p| p.to_string_lossy().into_owned()))
    }

    /// Converts a `file://` URL (from drag-and-drop) to a local path, or
    /// returns `path_or_uri` unchanged when it is already a path.
    pub fn path_from_uri(path_or_uri: String) -> String {
        normalize_path(&path_or_uri).to_string_lossy().into_owned()
    }

    /// Shows the comic file or folder at `path` selected in the system file
    /// manager (Finder, File Explorer, or the desktop's file manager). Runs
    /// natively so books reopened from history work without extra JS grants.
    pub async fn reveal_path(path: String) -> Result<(), String> {
        let target = normalize_path(&path);
        if !target.exists() {
            return Err(format!("`{}` does not exist", target.display()));
        }
        nsh_core::prelude::reveal_path(target)
            .await
            .map_err(|e| format!("Could not show in file manager: {e}"))
    }

    /// Installed system font families offered in the EPUB font picker.
    pub fn epub_font_families() -> Vec<String> {
        epub_book::system_font_families()
    }

    /// Opens a comic archive or image folder and returns a session handle.
    /// Pass `password` to open an encrypted archive; errors starting with
    /// `ERR_PASSWORD_REQUIRED` or `ERR_INVALID_PASSWORD` ask for one.
    /// `on_progress` hears stage and byte updates while the book opens (for
    /// example while a network-volume file is copied into the local cache).
    pub async fn open_book(
        path_or_uri: String,
        password: Option<String>,
        on_progress: Option<Callback<OpenProgress>>,
    ) -> Result<ComicBook, String> {
        let path = normalize_path(&path_or_uri);
        let cache_root = cache_root_dir();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<OpenProgress>();
        let mut work = std::pin::pin!(blocking(move || {
            ComicBook::open_blocking(path, cache_root, password, &|progress| {
                let _ = tx.send(progress);
            })
        }));
        let post = |progress: OpenProgress| {
            if let Some(cb) = &on_progress {
                cb.post(progress);
            }
        };
        let result = loop {
            tokio::select! {
                biased;
                result = &mut work => break result,
                Some(progress) = rx.recv() => post(progress),
            }
        };
        while let Ok(progress) = rx.try_recv() {
            post(progress);
        }
        result.map_err(|e| format!("Failed to open book: {e}"))?
    }

    /// The books read recently, newest first (missing files are skipped).
    pub async fn recent_books() -> Result<Vec<RecentBook>, String> {
        blocking(|| {
            store::recent_books()
                .into_iter()
                .map(|r| RecentBook {
                    path: r.path,
                    title: r.title,
                    format: r.format,
                    page_count: r.page_count,
                    last_page: r.last_page,
                    updated_at: r.updated_at,
                    cover_path: r.cover_path,
                })
                .collect()
        })
        .await
        .map_err(|e| format!("Failed to read recent books: {e}"))
    }

    /// Removes one book from the recent list (its progress is kept).
    pub async fn remove_recent(path: String) -> Result<(), String> {
        blocking(move || store::remove_recent(&path))
            .await
            .map_err(|e| format!("Failed to update recent books: {e}"))
    }

    /// Default reader settings applied to books opened for the first time.
    pub async fn default_settings() -> Result<ReaderSettings, String> {
        blocking(|| store::defaults().into())
            .await
            .map_err(|e| format!("Failed to read settings: {e}"))
    }

    /// Saves default reader settings for newly opened books.
    pub async fn save_default_settings(settings: ReaderSettings) -> Result<(), String> {
        blocking(move || store::save_defaults(settings.into()))
            .await
            .map_err(|e| format!("Failed to save settings: {e}"))
    }

    /// App-wide preferences.
    pub async fn preferences() -> Result<AppPreferences, String> {
        blocking(|| store::preferences().into())
            .await
            .map_err(|e| format!("Failed to read preferences: {e}"))
    }

    /// Saves app-wide preferences.
    pub async fn save_preferences(preferences: AppPreferences) -> Result<(), String> {
        blocking(move || store::save_preferences(preferences.into()))
            .await
            .map_err(|e| format!("Failed to save preferences: {e}"))
    }

    /// Book paths that were open in reader windows when last saved.
    pub async fn open_books() -> Result<Vec<String>, String> {
        blocking(store::open_books)
            .await
            .map_err(|e| format!("Failed to read open books: {e}"))
    }

    /// Saves the book paths currently open in reader windows for session restore.
    pub async fn save_open_books(paths: Vec<String>) -> Result<(), String> {
        blocking(move || store::save_open_books(paths))
            .await
            .map_err(|e| format!("Failed to save open books: {e}"))
    }

    /// Whether on-device text recognition (Live Text and Find) is available
    /// on this platform (macOS only for now).
    pub fn ocr_available() -> bool {
        ocr::available()
    }

    /// Speaks `text` aloud, stopping any speech in progress.
    pub fn speak(text: String) {
        ocr::speak(&text);
    }

    /// Stops any speech in progress.
    pub fn stop_speaking() {
        ocr::stop_speaking();
    }
}

/// An open comic book: extracts pages into a local cache with background
/// prefetching and persists reading progress.
#[class]
pub struct ComicBook {
    info: BookInfo,
    key: String,
    book_cache: PathBuf,
    password: Option<String>,
    archive: Arc<std::sync::RwLock<Arc<ComicArchive>>>,
    sizes: Arc<std::sync::Mutex<Vec<PageSize>>>,
    prefetch_gen: Arc<AtomicU64>,
    prefetch_tx: Sender<PrefetchRequest>,
    /// Bumped whenever cached pages are invalidated (e.g. filename encoding change).
    content_epoch: Arc<AtomicU64>,
    epub: Option<Arc<epub_book::EpubBook>>,
    pdf: Option<Arc<archive::PdfDocument>>,
    /// Registered GPU raster source (`0` for image comics).
    gpu_source_id: u64,
    gpu_kind: &'static str,
}

impl Drop for ComicBook {
    fn drop(&mut self) {
        // Closing the channel ends the prefetch worker.
        let (dead_tx, _) = channel();
        self.prefetch_tx = dead_tx;
        gpu_page::unregister_source(self.gpu_source_id);
    }
}

#[class]
impl ComicBook {
    /// Metadata of the opened book.
    #[getter]
    pub fn info(&self) -> BookInfo {
        self.info.clone()
    }

    /// Builds the book's cover image in the background for the Recent list
    /// and blurred backdrop, so opening never waits on archive decompression
    /// (notably solid 7z) or CPU PDF rasterization. Resolves with the local
    /// cover path, or `""` when the book has none.
    pub async fn ensure_cover(this: Instance<Self>) -> Result<String, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let (archive, book_cache, key, existing) = this.with(|book| {
            (
                book.current_archive(),
                book.book_cache.clone(),
                book.key.clone(),
                book.info.cover_path.clone(),
            )
        });
        if !existing.is_empty() && Path::new(&existing).is_file() {
            return Ok(existing);
        }
        blocking(move || {
            let cover = build_cover(&archive, &book_cache).unwrap_or_default();
            if !cover.is_empty() {
                store::set_cover(&key, &cover);
            }
            cover
        })
        .await
        .map_err(|e| format!("Failed to build cover: {e}"))
    }

    /// Extracts image-comic page `index` if needed and resolves with its local
    /// path and pixel size. EPUB and PDF pages render directly on the GPU and
    /// have no file path. Does not re-center background prefetching, so
    /// neighbor and thumbnail loads never cancel an active prefetch window.
    pub async fn load_page(this: Instance<Self>, index: u32) -> Result<LoadedPage, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let (archive, sizes, gpu_kind) =
            this.with(|book| (book.current_archive(), book.sizes.clone(), book.gpu_kind));
        if !gpu_kind.is_empty() {
            return Err("Page renders on the GPU and has no image file".to_owned());
        }
        extract_page_with_sizes(archive, sizes, index).await
    }

    /// Extracts `indices` in priority order on a worker, updates known page
    /// sizes, and schedules background prefetching around `center` (`before`
    /// pages back, `after` pages ahead). Already-cached pages resolve
    /// immediately; missing pages that fail are skipped.
    pub async fn warm_pages(
        this: Instance<Self>,
        indices: Vec<u32>,
        center: u32,
        before: u32,
        after: u32,
    ) -> Result<Vec<LoadedPage>, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let (archive, sizes, tx, gen_epoch, content_epoch, gpu_kind) = this.with(|book| {
            book.schedule_prefetch(center as usize, before as usize, after as usize);
            (
                book.current_archive(),
                book.sizes.clone(),
                book.prefetch_tx.clone(),
                book.prefetch_gen.clone(),
                book.content_epoch.clone(),
                book.gpu_kind,
            )
        });
        let _ = tx.send(PrefetchRequest {
            epoch: gen_epoch.load(Ordering::Relaxed),
            center: center as usize,
            before: (before as usize).min(MAX_PREFETCH_REACH),
            after: (after as usize).min(MAX_PREFETCH_REACH),
        });

        let mut seen = HashSet::new();
        let wanted: Vec<u32> = indices
            .into_iter()
            .filter(|i| seen.insert(*i))
            .take(MAX_PREFETCH_REACH * 2 + 4)
            .collect();

        // GPU-rendered books rasterize on demand into the GPU page cache.
        if !gpu_kind.is_empty() {
            return Ok(Vec::new());
        }

        let count = archive.page_count() as u32;
        let content = content_epoch.load(Ordering::Relaxed);
        blocking(move || {
            let mut out = Vec::with_capacity(wanted.len());
            for index in wanted {
                if index >= count || content_epoch.load(Ordering::Relaxed) != content {
                    continue;
                }
                if let Ok(extracted) = archive.extract_page(index as usize) {
                    if extracted.width > 0 && extracted.height > 0 {
                        let mut guard = sizes.lock().unwrap_or_else(|e| e.into_inner());
                        guard[index as usize] = PageSize {
                            width: extracted.width,
                            height: extracted.height,
                        };
                    }
                    out.push(LoadedPage {
                        index,
                        path: extracted.path.to_string_lossy().into_owned(),
                        width: extracted.width,
                        height: extracted.height,
                    });
                }
            }
            Ok(out)
        })
        .await
        .map_err(|e| format!("Failed to warm pages: {e}"))?
    }

    /// Hints that the reader is now around page `center` so nearby pages
    /// extract ahead of time using the default window.
    pub fn prefetch(&self, center: u32) {
        self.prefetch_window(
            center,
            DEFAULT_PREFETCH_BEFORE as u32,
            DEFAULT_PREFETCH_AFTER as u32,
        );
    }

    /// Hints that the reader is now around page `center` with an explicit
    /// preload window (`before` pages back, `after` pages ahead).
    pub fn prefetch_window(&self, center: u32, before: u32, after: u32) {
        self.schedule_prefetch(center as usize, before as usize, after as usize);
        let epoch = self.prefetch_gen.load(Ordering::Relaxed);
        let _ = self.prefetch_tx.send(PrefetchRequest {
            epoch,
            center: center as usize,
            before: (before as usize).min(MAX_PREFETCH_REACH),
            after: (after as usize).min(MAX_PREFETCH_REACH),
        });
    }

    /// Currently known page sizes (index-aligned; `0×0` where not probed yet).
    pub fn page_sizes(&self) -> Vec<PageSize> {
        self.sizes.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Original entry name of page `index` inside the archive or folder, or
    /// `null` when out of range.
    pub fn page_file_name(&self, index: u32) -> Option<String> {
        let archive = self.current_archive();
        let name = archive.page_name(index as usize)?;
        Some(name.rsplit('/').next().unwrap_or(name).to_owned())
    }

    /// Copies page `index` as its original image file to `dest` and resolves
    /// with the written path.
    pub async fn export_page(
        this: Instance<Self>,
        index: u32,
        dest: String,
    ) -> Result<String, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let archive = this.with(|book| book.current_archive());
        let page = extract_on_worker(archive, index).await?;
        let target = PathBuf::from(dest);
        blocking(move || {
            if let Some(parent) = target.parent()
                && !parent.as_os_str().is_empty()
            {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Could not create folder: {e}"))?;
            }
            if page.path != target {
                std::fs::copy(&page.path, &target)
                    .map_err(|e| format!("Could not save page: {e}"))?;
            }
            Ok(target.to_string_lossy().into_owned())
        })
        .await
        .map_err(|e| format!("Failed to export page: {e}"))?
    }

    /// Returns the text lines of page `index` (cached on disk per page): read
    /// directly from the PDF text layer for text PDFs, or recognized with
    /// on-device OCR for image pages and scanned PDFs.
    pub async fn recognize_page_text(this: Instance<Self>, index: u32) -> Result<PageText, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let (archive, book_cache, epub, pdf) = this.with(|book| {
            (
                book.current_archive(),
                book.book_cache.clone(),
                book.epub.clone(),
                book.pdf.clone(),
            )
        });
        let blocks = blocking(move || match (epub, pdf) {
            (Some(epub), _) => Ok(epub.page_lines(index as usize)),
            // Read the PDF text layer directly so glyph boxes are never stale.
            (None, Some(pdf)) => {
                let blocks = pdf.page_text(index as usize);
                if !blocks.is_empty() || !ocr::available() {
                    Ok(blocks)
                } else {
                    page_text_blocks(&archive, &book_cache, index)
                }
            }
            (None, None) => page_text_blocks(&archive, &book_cache, index),
        })
        .await
        .map_err(|e| format!("Text recognition failed: {e}"))??;
        Ok(PageText { index, blocks })
    }

    /// Scans up to `limit` pages starting at `start` for lines containing
    /// `query` (case-insensitive), recognizing pages on demand. Call again
    /// with `next_index` until `done` to search the whole book in batches.
    pub async fn search_text(
        this: Instance<Self>,
        query: String,
        start: u32,
        limit: u32,
    ) -> Result<TextSearchBatch, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let (archive, book_cache, count, epub) = this.with(|book| {
            (
                book.current_archive(),
                book.book_cache.clone(),
                book.info.page_count,
                book.epub.clone(),
            )
        });
        if let Some(epub) = epub {
            return blocking(move || Ok(epub.search(&query, start, limit.max(4096))))
                .await
                .map_err(|e| format!("EPUB search failed: {e}"))?;
        }
        blocking(move || {
            let needle = query.trim().to_lowercase();
            let end = start.saturating_add(limit.max(1)).min(count);
            let mut hits = Vec::new();
            let mut first_error: Option<String> = None;
            let mut recognized_any = false;
            if !needle.is_empty() {
                for index in start..end {
                    let blocks = match page_text_blocks(&archive, &book_cache, index) {
                        Ok(blocks) => {
                            recognized_any = true;
                            blocks
                        }
                        Err(e) => {
                            first_error.get_or_insert(e);
                            continue;
                        }
                    };
                    let matched: Vec<TextBlock> = blocks
                        .into_iter()
                        .filter(|b| b.text.to_lowercase().contains(&needle))
                        .collect();
                    if let Some(first) = matched.first() {
                        hits.push(TextSearchHit {
                            page: index,
                            excerpt: first.text.clone(),
                            blocks: matched,
                        });
                    }
                }
            }
            if !recognized_any
                && start < end
                && let Some(err) = first_error
            {
                return Err(err);
            }
            Ok(TextSearchBatch {
                hits,
                next_index: end,
                done: end >= count,
            })
        })
        .await
        .map_err(|e| format!("Search failed: {e}"))?
    }

    /// Reads `ComicInfo.xml` metadata and bundled text notes (translation or
    /// release notes, archive comment).
    pub async fn notes(this: Instance<Self>) -> Result<BookNotes, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let archive = this.with(|book| book.current_archive());
        blocking(move || read_book_notes(&archive))
            .await
            .map_err(|e| format!("Failed to read notes: {e}"))
    }

    /// Puts page `index` on the system clipboard as an image.
    pub async fn copy_page(this: Instance<Self>, index: u32) -> Result<(), String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let archive = this.with(|book| book.current_archive());
        let page = extract_on_worker(archive, index).await?;
        let uri = blocking(move || {
            let bytes =
                std::fs::read(&page.path).map_err(|e| format!("Could not read page: {e}"))?;
            let ext = page
                .path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("png")
                .to_ascii_lowercase();
            Ok::<_, String>(format!(
                "data:{};base64,{}",
                image_mime(&ext),
                base64_encode(&bytes)
            ))
        })
        .await
        .map_err(|e| format!("Failed to copy page: {e}"))??;
        nsh_core::prelude::set_clipboard_image(uri);
        Ok(())
    }

    /// Saves reading progress and reader settings for this book.
    pub async fn save_progress(
        this: Instance<Self>,
        page: u32,
        settings: ReaderSettings,
    ) -> Result<(), String> {
        if this.is_disposed() {
            return Ok(());
        }
        let (key, count, archive) = this.with(|book| {
            (
                book.key.clone(),
                book.info.page_count,
                book.current_archive(),
            )
        });
        let clamped = page.min(count.saturating_sub(1));
        blocking(move || {
            let cover = archive
                .extract_page(0)
                .ok()
                .map(|p| p.path.to_string_lossy().into_owned());
            let enc_id = archive.encoding_id();
            store::save_progress(
                &key,
                StoredProgress {
                    page: clamped,
                    direction: settings.direction.as_str().to_owned(),
                    layout: settings.layout.as_str().to_owned(),
                    fit: settings.fit.as_str().to_owned(),
                    cover_alone: settings.cover_alone,
                    rotation: normalize_rotation(settings.rotation),
                    spread_offset: settings.spread_offset,
                    hidden_pages: settings.hidden_pages,
                    locator: None,
                    encoding: (enc_id != "auto").then(|| enc_id.to_owned()),
                    updated_at: 0.0,
                },
                cover.as_deref(),
            );
        })
        .await
        .map_err(|e| format!("Failed to save progress: {e}"))
    }

    /// Saves an EPUB reading position: Readium-style locator JSON plus the
    /// 0-based position index shown in recents.
    pub async fn save_epub_progress(
        this: Instance<Self>,
        locator: String,
        position: u32,
    ) -> Result<(), String> {
        if this.is_disposed() {
            return Ok(());
        }
        let (key, info, book_cache, archive) = this.with(|book| {
            (
                book.key.clone(),
                book.info.clone(),
                book.book_cache.clone(),
                book.current_archive(),
            )
        });
        blocking(move || {
            let clamped = position.min(info.page_count.saturating_sub(1));
            let cover = extract_epub_cover(&archive, &book_cache);
            let s = &info.settings;
            store::save_progress(
                &key,
                StoredProgress {
                    page: clamped,
                    direction: s.direction.as_str().to_owned(),
                    layout: s.layout.as_str().to_owned(),
                    fit: s.fit.as_str().to_owned(),
                    cover_alone: s.cover_alone,
                    rotation: s.rotation,
                    spread_offset: s.spread_offset,
                    hidden_pages: s.hidden_pages.clone(),
                    encoding: None,
                    locator: Some(locator),
                    updated_at: 0.0,
                },
                cover.as_deref(),
            );
        })
        .await
        .map_err(|e| format!("Failed to save progress: {e}"))
    }

    /// Links and footnotes on rendered EPUB page `index` (empty for other formats).
    pub async fn epub_links(this: Instance<Self>, index: u32) -> Result<Vec<EpubLink>, String> {
        let epub = this.with(|book| book.epub.clone());
        let Some(epub) = epub else {
            return Ok(Vec::new());
        };
        blocking(move || epub.page_links(index as usize))
            .await
            .map_err(|e| format!("Failed to read EPUB links: {e}"))
    }

    /// Clickable links on PDF page `index` (normalized top-left rects; empty
    /// for other formats).
    pub async fn pdf_links(this: Instance<Self>, index: u32) -> Result<Vec<EpubLink>, String> {
        let pdf = this.with(|book| book.pdf.clone());
        let Some(pdf) = pdf else {
            return Ok(Vec::new());
        };
        blocking(move || {
            pdf.page_links(index as usize)
                .into_iter()
                .map(|l| EpubLink {
                    x: l.x,
                    y: l.y,
                    width: l.width,
                    height: l.height,
                    kind: l.kind.to_owned(),
                    target_page: l.target_page,
                    text: String::new(),
                    url: l.url,
                })
                .collect()
        })
        .await
        .map_err(|e| format!("Failed to read PDF links: {e}"))
    }

    /// Document outline (PDF bookmarks or EPUB contents) flattened with depth
    /// and resolved page indices; empty when the document has none.
    pub async fn document_outline(this: Instance<Self>) -> Result<Vec<EpubTocItem>, String> {
        let (epub, pdf) = this.with(|book| (book.epub.clone(), book.pdf.clone()));
        blocking(move || match (epub, pdf) {
            (Some(epub), _) => epub.toc(),
            (None, Some(pdf)) => pdf
                .outline()
                .into_iter()
                .map(|o| EpubTocItem {
                    label: o.label,
                    depth: o.depth,
                    chapter: o.page,
                    fragment: String::new(),
                })
                .collect(),
            (None, None) => Vec::new(),
        })
        .await
        .map_err(|e| format!("Failed to read document outline: {e}"))
    }

    /// Anchor (`"block:offset"`) of rendered EPUB page `page` for progress saving.
    pub async fn epub_anchor(this: Instance<Self>, page: u32) -> Result<Option<String>, String> {
        let epub = this.with(|book| book.epub.clone());
        let Some(epub) = epub else {
            return Ok(None);
        };
        blocking(move || epub.anchor(page as usize))
            .await
            .map_err(|e| format!("Failed to read EPUB anchor: {e}"))
    }

    /// Table of contents with page indices resolved against the current layout
    /// (re-typesetting changes page numbers).
    pub async fn epub_toc(this: Instance<Self>) -> Result<Vec<EpubTocItem>, String> {
        let epub = this.with(|book| book.epub.clone());
        let Some(epub) = epub else {
            return Ok(Vec::new());
        };
        blocking(move || epub.toc())
            .await
            .map_err(|e| format!("Failed to read EPUB contents: {e}"))
    }

    /// Chapter title shown in the HUD for rendered EPUB page `page`.
    pub async fn epub_chapter_title(this: Instance<Self>, page: u32) -> Result<String, String> {
        let epub = this.with(|book| book.epub.clone());
        let Some(epub) = epub else {
            return Ok(String::new());
        };
        blocking(move || epub.chapter_title(page as usize))
            .await
            .map_err(|e| format!("Failed to read chapter title: {e}"))
    }

    /// Normalized boxes of pictures and colour emoji on EPUB page `index`
    /// that the GPU page pass leaves untoned.
    pub async fn epub_page_media(
        this: Instance<Self>,
        index: u32,
    ) -> Result<Vec<MediaRect>, String> {
        let epub = this.with(|book| book.epub.clone());
        let Some(epub) = epub else {
            return Ok(Vec::new());
        };
        blocking(move || {
            epub.page_media(index as usize)
                .into_iter()
                .map(|[x, y, width, height]| MediaRect {
                    x: f64::from(x),
                    y: f64::from(y),
                    width: f64::from(width),
                    height: f64::from(height),
                })
                .collect()
        })
        .await
        .map_err(|e| format!("Failed to read EPUB media boxes: {e}"))
    }

    /// Normalized stream band of every EPUB page, for gapless continuous scroll.
    pub async fn epub_bands(this: Instance<Self>) -> Result<Vec<MediaRect>, String> {
        let epub = this.with(|book| book.epub.clone());
        let Some(epub) = epub else {
            return Ok(Vec::new());
        };
        blocking(move || {
            epub.bands()
                .into_iter()
                .map(|[x, y, width, height]| MediaRect {
                    x: f64::from(x),
                    y: f64::from(y),
                    width: f64::from(width),
                    height: f64::from(height),
                })
                .collect()
        })
        .await
        .map_err(|e| format!("Failed to read EPUB stream bands: {e}"))
    }

    /// Extracts the EPUB illustration under normalized point `(x, y)` on page
    /// `index` to a cached PNG for the full-size image viewer, or `null` when
    /// no picture sits there.
    pub async fn epub_picture_at(
        this: Instance<Self>,
        index: u32,
        x: f64,
        y: f64,
    ) -> Result<Option<LoadedPage>, String> {
        let (epub, book_cache) = this.with(|book| (book.epub.clone(), book.book_cache.clone()));
        let Some(epub) = epub else {
            return Ok(None);
        };
        blocking(move || {
            const MAX_SIDE: u32 = 2048;
            let Some((width, height, rgba)) =
                epub.picture_at(index as usize, x as f32, y as f32, MAX_SIDE)
            else {
                return Ok(None);
            };
            let dir = book_cache.join("pictures");
            std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create folder: {e}"))?;
            let dest = dir.join(format!("p{index:05}-{width}x{height}.png"));
            if !dest.is_file() {
                let mut buf = Vec::new();
                let encoder = image::codecs::png::PngEncoder::new_with_quality(
                    &mut buf,
                    image::codecs::png::CompressionType::Fast,
                    image::codecs::png::FilterType::Adaptive,
                );
                image::ImageEncoder::write_image(
                    encoder,
                    &rgba,
                    width,
                    height,
                    image::ExtendedColorType::Rgba8,
                )
                .map_err(|e| format!("Could not encode picture: {e}"))?;
                let tmp = dest.with_extension("png.tmp");
                std::fs::write(&tmp, buf).map_err(|e| format!("Could not save picture: {e}"))?;
                let _ = std::fs::rename(&tmp, &dest);
            }
            Ok(Some(LoadedPage {
                index,
                path: dest.to_string_lossy().into_owned(),
                width,
                height,
            }))
        })
        .await
        .map_err(|e| format!("Failed to read EPUB picture: {e}"))?
    }

    /// Re-typesets an EPUB for new typography preferences and spread gutter
    /// (`book_layout`), keeping `current_page`'s reading anchor. Page geometry
    /// is a fixed card, so viewport size never triggers re-typesetting.
    pub async fn retypeset_epub(
        this: Instance<Self>,
        prefs: AppPreferences,
        book_layout: bool,
        current_page: u32,
    ) -> Result<EpubRelayout, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let epub = this
            .with(|book| book.epub.clone())
            .ok_or_else(|| "Not an EPUB book".to_owned())?;
        let ((page, count, sizes), generation) = blocking(move || {
            let result = epub.retypeset(&prefs, book_layout, current_page as usize);
            (result, epub.generation())
        })
        .await
        .map_err(|e| format!("Failed to re-typeset EPUB: {e}"))?;
        Ok(EpubRelayout {
            page: page as u32,
            page_count: count as u32,
            sizes: sizes
                .into_iter()
                .map(|(width, height)| PageSize { width, height })
                .collect(),
            generation: generation as u32,
        })
    }

    /// Lists the bookmarks saved for this EPUB or PDF in reading order. EPUB
    /// positions are re-resolved from their text anchors against the current
    /// layout so they stay accurate after re-typesetting.
    pub async fn epub_bookmarks(this: Instance<Self>) -> Result<Vec<EpubBookmark>, String> {
        let (key, epub) = this.with(|book| (book.key.clone(), book.epub.clone()));
        blocking(move || {
            let mut list: Vec<EpubBookmark> = store::bookmarks(&key)
                .into_iter()
                .map(|b| {
                    let position = epub
                        .as_ref()
                        .and_then(|e| e.locate(&b.locator))
                        .map_or(b.position, |p| p as u32);
                    EpubBookmark {
                        id: b.id,
                        label: b.label,
                        locator: b.locator,
                        chapter: b.chapter,
                        position,
                    }
                })
                .collect();
            list.sort_by_key(|b| b.position);
            list
        })
        .await
        .map_err(|e| format!("Failed to read bookmarks: {e}"))
    }

    /// Adds a bookmark at `locator` and resolves with the stored bookmark.
    pub async fn add_epub_bookmark(
        this: Instance<Self>,
        label: String,
        locator: String,
        chapter: u32,
        position: u32,
    ) -> Result<EpubBookmark, String> {
        let key = this.with(|book| book.key.clone());
        blocking(move || {
            let b = store::add_bookmark(&key, label, locator, chapter, position);
            EpubBookmark {
                id: b.id,
                label: b.label,
                locator: b.locator,
                chapter: b.chapter,
                position: b.position,
            }
        })
        .await
        .map_err(|e| format!("Failed to save bookmark: {e}"))
    }

    /// Removes the bookmark with `id` from this EPUB.
    pub async fn remove_epub_bookmark(this: Instance<Self>, id: String) -> Result<(), String> {
        let key = this.with(|book| book.key.clone());
        blocking(move || store::remove_bookmark(&key, &id))
            .await
            .map_err(|e| format!("Failed to remove bookmark: {e}"))
    }

    /// Re-reads archive entry names with `encoding` (`"auto"` or an id from
    /// `Comic.supportedEncodings`), clears cached pages and resolves with the
    /// updated book info.
    pub async fn set_encoding(this: Instance<Self>, encoding: String) -> Result<BookInfo, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let (path, key, book_cache, password) = this.with(|book| {
            (
                PathBuf::from(&book.info.path),
                book.key.clone(),
                book.book_cache.clone(),
                book.password.clone(),
            )
        });
        let enc = archive::resolve_encoding(&encoding);
        let encoding_arg = encoding.clone();
        let (new_archive, sizes) = blocking(move || {
            let archive = ComicArchive::open(&path, book_cache.clone(), password.as_deref(), enc)?;
            clear_cached_pages(&book_cache);
            let count = archive.page_count();
            let sizes = initial_sizes(&archive, &book_cache, count);
            store::set_encoding(&key, (encoding_arg != "auto").then_some(encoding_arg));
            Ok::<_, String>((archive, sizes))
        })
        .await
        .map_err(|e| format!("Failed to change encoding: {e}"))??;

        Ok(this.with_mut(|book| {
            let new_archive = Arc::new(new_archive);
            let encoding_id = new_archive.encoding_id().to_owned();
            *book.archive.write().unwrap_or_else(|e| e.into_inner()) = new_archive;
            *book.sizes.lock().unwrap_or_else(|e| e.into_inner()) = sizes.clone();
            book.content_epoch.fetch_add(1, Ordering::Relaxed);
            book.schedule_prefetch(0, DEFAULT_PREFETCH_BEFORE, DEFAULT_PREFETCH_AFTER);
            let info = BookInfo {
                page_count: sizes.len() as u32,
                encoding: encoding_id,
                cover_path: String::new(),
                sizes,
                ..book.info.clone()
            };
            book.info = info.clone();
            info
        }))
    }
}

async fn extract_on_worker(
    archive: Arc<ComicArchive>,
    index: u32,
) -> Result<archive::ExtractedPage, String> {
    let count = archive.page_count();
    if index as usize >= count {
        return Err(format!("Page {} is out of range (1–{count})", index + 1));
    }
    blocking(move || archive.extract_page(index as usize))
        .await
        .map_err(|e| format!("Failed to load page {}: {e}", index + 1))?
}

async fn extract_page_with_sizes(
    archive: Arc<ComicArchive>,
    sizes: Arc<std::sync::Mutex<Vec<PageSize>>>,
    index: u32,
) -> Result<LoadedPage, String> {
    let count = archive.page_count();
    if index as usize >= count {
        return Err(format!("Page {} is out of range (1–{count})", index + 1));
    }
    blocking(move || {
        let extracted = archive.extract_page(index as usize)?;
        if extracted.width > 0 && extracted.height > 0 {
            let mut guard = sizes.lock().unwrap_or_else(|e| e.into_inner());
            guard[index as usize] = PageSize {
                width: extracted.width,
                height: extracted.height,
            };
        }
        Ok::<_, String>(LoadedPage {
            index,
            path: extracted.path.to_string_lossy().into_owned(),
            width: extracted.width,
            height: extracted.height,
        })
    })
    .await
    .map_err(|e| format!("Failed to load page {}: {e}", index + 1))?
}

fn image_mime(ext: &str) -> &'static str {
    match ext {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "avif" => "image/avif",
        "heic" | "heif" => "image/heic",
        "jp2" | "j2k" => "image/jp2",
        _ => "image/png",
    }
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// Text lines of one page: PDFs use their embedded text layer (cached under
/// `text/`, without rasterizing); image pages and scanned PDFs without text
/// fall back to on-device OCR where available (cached under `ocr/`).
fn page_text_blocks(
    archive: &ComicArchive,
    book_cache: &Path,
    index: u32,
) -> Result<Vec<TextBlock>, String> {
    if archive.format() == "pdf" {
        let cache_file = book_cache
            .join("text")
            .join(format!("page-{index:05}.json"));
        let cached = std::fs::read_to_string(&cache_file)
            .ok()
            .and_then(|json| serde_json::from_str::<Vec<TextBlock>>(&json).ok());
        let blocks = cached.unwrap_or_else(|| {
            let blocks = archive.pdf_page_text(index as usize).unwrap_or_default();
            if let Some(parent) = cache_file.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(json) = serde_json::to_vec(&blocks) {
                let _ = std::fs::write(&cache_file, json);
            }
            blocks
        });
        if !blocks.is_empty() || !ocr::available() {
            return Ok(blocks);
        }
    }
    let page = archive.extract_page(index as usize)?;
    let cache_file = book_cache.join("ocr").join(format!("page-{index:05}.json"));
    ocr::recognize_page(index, &page.path, &cache_file)
}

/// Writes the book's cover image into `book_cache` (EPUB declared cover, or
/// page 1 rendered / extracted) and returns its local path.
fn build_cover(archive: &ComicArchive, book_cache: &Path) -> Option<String> {
    if let Some(path) = archive.cached_cover_path() {
        return Some(path.to_string_lossy().into_owned());
    }
    if let Some(path) = extract_epub_cover(archive, book_cache) {
        return Some(path);
    }
    if archive.is_epub_reader() {
        return None;
    }
    archive
        .extract_page(0)
        .ok()
        .map(|p| p.path.to_string_lossy().into_owned())
}

/// Writes an EPUB's declared cover image into the book cache.
fn extract_epub_cover(archive: &ComicArchive, book_cache: &Path) -> Option<String> {
    let (pkg, _) = archive.epub()?;
    let cover = pkg.cover.as_ref()?;
    let ext = Path::new(cover).extension()?.to_str()?.to_ascii_lowercase();
    let dest = book_cache.join(format!("cover.{ext}"));
    if dest.is_file() {
        return Some(dest.to_string_lossy().into_owned());
    }
    let (bytes, _) = archive.epub_entry(cover)?;
    let tmp = book_cache.join(format!("cover.{ext}.tmp"));
    std::fs::write(&tmp, bytes).ok()?;
    std::fs::rename(&tmp, &dest).ok()?;
    Some(dest.to_string_lossy().into_owned())
}

fn clear_cached_pages(book_cache: &Path) {
    let _ = std::fs::remove_dir_all(book_cache.join("7z"));
    let _ = std::fs::remove_dir_all(book_cache.join("ocr"));
    let _ = std::fs::remove_dir_all(book_cache.join("text"));
    if let Ok(entries) = std::fs::read_dir(book_cache) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if name.to_string_lossy().starts_with("page-") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

fn initial_sizes(archive: &ComicArchive, book_cache: &Path, count: usize) -> Vec<PageSize> {
    let known = archive.known_sizes();
    (0..count)
        .map(|i| {
            if let Some(&(width, height)) = known.and_then(|k| k.get(i)) {
                return PageSize { width, height };
            }
            let name = archive.page_name(i).unwrap_or("");
            let ext = Path::new(name)
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            let cached = book_cache.join(format!("page-{i:05}.{ext}"));
            if cached.is_file() {
                imagesize::size(&cached)
                    .map(|d| PageSize {
                        width: d.width as u32,
                        height: d.height as u32,
                    })
                    .unwrap_or(PageSize {
                        width: 0,
                        height: 0,
                    })
            } else {
                PageSize {
                    width: 0,
                    height: 0,
                }
            }
        })
        .collect()
}

impl ComicBook {
    fn current_archive(&self) -> Arc<ComicArchive> {
        self.archive
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn open_blocking(
        path: PathBuf,
        cache_root: PathBuf,
        password: Option<String>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        // Progress, recents and session restore stay keyed to the user's
        // original path even when a network file is read from a local copy.
        let key = store::book_key(&path);
        let book_cache = cache_root.join("books").join(&key);
        fs_create_dir(&book_cache)?;
        let staged_dir = if path.is_file() && archive::is_network_path(&path) {
            let dir = cache_root.join("staged").join(&key);
            archive::stage_remote_file(&path, &dir, &|done, total| {
                on_progress(OpenProgress::bytes(OpenStage::Copy, done, total));
            })?;
            Some(dir)
        } else {
            None
        };
        let source_path = staged_dir
            .as_ref()
            .and_then(|dir| path.file_name().map(|name| dir.join(name)))
            .unwrap_or_else(|| path.clone());

        let saved_encoding = store::progress_for(&key).and_then(|p| p.encoding);
        let encoding = saved_encoding
            .as_deref()
            .and_then(archive::resolve_encoding);
        let archive = Arc::new(ComicArchive::open_with_progress(
            &source_path,
            book_cache.clone(),
            password.as_deref(),
            encoding,
            on_progress,
        )?);
        archive.validate_access()?;
        let prefs: AppPreferences = store::preferences().into();
        let saved = store::progress_for(&key);
        let first_open = saved.is_none();
        let is_epub = archive.is_epub_reader();
        let mut settings: ReaderSettings = saved
            .as_ref()
            .map(|p| {
                StoredSettings {
                    direction: p.direction.clone(),
                    layout: p.layout.clone(),
                    fit: p.fit.clone(),
                    cover_alone: p.cover_alone,
                    rotation: p.rotation,
                    spread_offset: p.spread_offset,
                    hidden_pages: p.hidden_pages.clone(),
                }
                .into()
            })
            .unwrap_or_else(|| store::defaults().into());
        // EPUB spreads pair from page 0 (`[0,1]`, `[2,3]`) like mareader, so the
        // book-layout gutter sits at the spine rather than the outer edge.
        if first_open && is_epub {
            settings.cover_alone = false;
        }
        // Only explicit Double bakes in mareader's alternating spine gutter;
        // Auto keeps symmetric margins so its single-page fallback in narrow
        // windows stays centered without re-typesetting on resize.
        let book_layout = matches!(settings.layout, LayoutMode::Double) && !settings.cover_alone;
        let epub = if is_epub {
            let language = archive
                .epub()
                .and_then(|(pkg, _)| pkg.metadata.language.clone());
            Some(Arc::new(epub_book::EpubBook::open_with_progress(
                &source_path,
                &prefs,
                language.as_deref(),
                book_layout,
                on_progress,
            )?))
        } else {
            None
        };
        let epub_manifest = epub.as_ref().map(|book| EpubManifest {
            layout: if book.is_fixed() {
                "pre-paginated".to_owned()
            } else {
                "reflowable".to_owned()
            },
            rtl: book.rtl(),
            vertical: book.has_vertical(),
            language: book.language().unwrap_or_default(),
            toc: book.toc(),
        });
        let count = match &epub {
            Some(book) => book.page_count(),
            None => archive.page_count(),
        };
        let title = archive
            .epub()
            .and_then(|(pkg, _)| pkg.metadata.title.clone())
            .or_else(|| epub.as_ref().and_then(|b| b.title()))
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| display_title(&path));
        let format = archive.format().to_owned();

        let saved_locator = saved.as_ref().and_then(|p| p.locator.clone());
        let initial_page = saved_locator
            .as_deref()
            .and_then(|loc| epub.as_ref().and_then(|b| b.locate(loc)))
            .or_else(|| saved.as_ref().map(|p| p.page as usize))
            .unwrap_or(0)
            .min(count.saturating_sub(1)) as u32;
        let initial_locator = epub
            .as_ref()
            .and_then(|b| b.anchor(initial_page as usize))
            .or(saved_locator);
        // PDFs rasterize on the GPU at any scale; sizes stay in PDF points so
        // zoom re-rasterizes sharply instead of stretching a fixed bitmap.
        // The document parsed by `ComicArchive` is shared, so the file is
        // read and parsed only once.
        let pdf = match archive.pdf_shared() {
            Some(doc) => Some(Arc::new(archive::PdfDocument::from_pdf(doc)?)),
            None => None,
        };
        let sizes: Vec<PageSize> = match (&epub, &pdf) {
            (Some(book), _) => book
                .sizes()
                .into_iter()
                .map(|(width, height)| PageSize { width, height })
                .collect(),
            (None, Some(doc)) => doc
                .sizes()
                .iter()
                .map(|&(w, h)| PageSize {
                    width: w.round().max(1.0) as u32,
                    height: h.round().max(1.0) as u32,
                })
                .collect(),
            (None, None) => initial_sizes(&archive, &book_cache, count),
        };
        // Only reuse a cover already on disk: extracting page 1 here would
        // unpack whole solid 7z archives or rasterize PDFs on the CPU before
        // the reader appears. `ComicBook.ensureCover` fills it in afterwards.
        let cover_path = archive
            .cached_cover_path()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        // On first open, honor ComicInfo.xml / OPF reading direction (skipped
        // for 7z, where reading one entry means a second archive pass).
        let declared_rtl = epub.as_ref().map(|b| b.rtl()).or_else(|| {
            (archive.format() != "cb7")
                .then(|| archive.read_notes().0.and_then(|d| d.right_to_left))
                .flatten()
        });
        if first_open && let Some(rtl) = declared_rtl {
            settings.direction = if rtl {
                ReadingDirection::Rtl
            } else {
                ReadingDirection::Ltr
            };
        }

        let path_string = path.to_string_lossy().into_owned();
        store::record_open(
            &key,
            &path_string,
            &title,
            &format,
            count as u32,
            initial_page,
        );
        store::save_progress(
            &key,
            StoredProgress {
                page: initial_page,
                direction: settings.direction.as_str().to_owned(),
                layout: settings.layout.as_str().to_owned(),
                fit: settings.fit.as_str().to_owned(),
                cover_alone: settings.cover_alone,
                rotation: settings.rotation,
                spread_offset: settings.spread_offset,
                hidden_pages: settings.hidden_pages.clone(),
                encoding: saved_encoding.clone(),
                locator: initial_locator.clone(),
                updated_at: 0.0,
            },
            Some(&cover_path),
        );

        touch_dir(&book_cache);
        let books_root = cache_root.join("books");
        let keep = book_cache.clone();
        std::thread::spawn(move || prune_cache(&books_root, MAX_CACHE_BYTES, &keep));
        if let Some(keep_staged) = staged_dir {
            let staged_root = cache_root.join("staged");
            std::thread::spawn(move || prune_cache(&staged_root, MAX_STAGED_BYTES, &keep_staged));
        }

        let prefetch_gen = Arc::new(AtomicU64::new(0));
        let content_epoch = Arc::new(AtomicU64::new(0));
        let (tx, rx) = channel::<PrefetchRequest>();
        let (gpu_source_id, gpu_kind) = match (&epub, &pdf) {
            (Some(book), _) => (
                gpu_page::register_source(gpu_page::PageSource::Epub(book.clone())),
                "epub",
            ),
            (None, Some(doc)) => (
                gpu_page::register_source(gpu_page::PageSource::Pdf(doc.clone())),
                "pdf",
            ),
            (None, None) => (0, ""),
        };
        let worker_archive = Arc::new(std::sync::RwLock::new(archive.clone()));
        let worker_archive_handle = worker_archive.clone();
        let worker_sizes = Arc::new(std::sync::Mutex::new(sizes.clone()));
        let worker_sizes_out = worker_sizes.clone();
        let worker_gen = prefetch_gen.clone();
        let worker_content = content_epoch.clone();
        std::thread::spawn(move || {
            let mut warmed: HashSet<(u64, usize)> = HashSet::new();
            while let Ok(mut req) = rx.recv() {
                // Coalesce queued requests to the latest one.
                while let Ok(next) = rx.try_recv() {
                    req = next;
                }
                let archive = worker_archive_handle
                    .read()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                let content = worker_content.load(Ordering::Relaxed);
                let count = archive.page_count();
                for index in prefetch_order(req.center, count, req.before, req.after) {
                    if worker_gen.load(Ordering::Relaxed) != req.epoch
                        || worker_content.load(Ordering::Relaxed) != content
                    {
                        break;
                    }
                    if !warmed.insert((content, index)) {
                        continue;
                    }
                    if let Ok(extracted) = archive.extract_page(index)
                        && extracted.width > 0
                        && extracted.height > 0
                    {
                        let mut guard = worker_sizes.lock().unwrap_or_else(|e| e.into_inner());
                        guard[index] = PageSize {
                            width: extracted.width,
                            height: extracted.height,
                        };
                    }
                }
            }
        });

        let info = BookInfo {
            path: path_string,
            title,
            format,
            encoding: archive.encoding_id().to_owned(),
            page_count: count as u32,
            initial_page,
            settings,
            cover_path,
            sizes,
            epub: epub_manifest,
            initial_locator,
            gpu_source_id,
            gpu_kind: gpu_kind.to_owned(),
        };
        Ok(Self {
            info,
            key,
            book_cache,
            password,
            archive: worker_archive,
            sizes: worker_sizes_out,
            epub,
            pdf,
            gpu_source_id,
            gpu_kind,
            prefetch_gen,
            prefetch_tx: tx,
            content_epoch,
        })
    }

    fn schedule_prefetch(&self, _center: usize, _before: usize, _after: usize) {
        self.prefetch_gen.fetch_add(1, Ordering::Relaxed);
    }
}

fn normalize_path(input: &str) -> PathBuf {
    if input.starts_with("file:")
        && let Some(path) = file_url_path(input)
    {
        return path;
    }
    PathBuf::from(input)
}

fn display_title(path: &Path) -> String {
    if path.is_dir() {
        return path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.display().to_string());
    }
    path.file_stem()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}

fn cache_root_dir() -> PathBuf {
    nsh_core::cache_dir().unwrap_or_else(|| {
        std::env::temp_dir()
            .join("date.kmworks.kmviewer")
            .join("cache")
    })
}

fn fs_create_dir(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|e| format!("Could not create cache folder: {e}"))
}

#[cfg(test)]
mod tests {
    use super::{
        AppPreferences, ColorSchemePreference, ComicArchive, ReaderThemeChoice, build_cover,
        prefetch_order,
    };
    use crate::store::StoredPreferences;
    use std::path::{Path, PathBuf};

    fn temp_cache(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kmviewer-cover-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn prefetch_order_walks_forward_before_backward_and_clamps() {
        assert_eq!(prefetch_order(5, 20, 2, 3), vec![5, 6, 7, 8, 4, 3]);
        assert_eq!(prefetch_order(0, 4, 3, 5), vec![0, 1, 2, 3]);
        assert_eq!(prefetch_order(9, 10, 2, 3), vec![9, 8, 7]);
        assert!(prefetch_order(0, 0, 3, 3).is_empty());
    }

    #[test]
    fn fresh_preferences_follow_the_system_color_scheme() {
        let prefs = AppPreferences::from(StoredPreferences::default());
        assert_eq!(prefs.color_scheme, ColorSchemePreference::System);
        assert_eq!(prefs.reader_theme, ReaderThemeChoice::Default);
        assert!(!prefs.blurred_background);
        assert!(!prefs.full_screen);

        let stored = StoredPreferences {
            full_screen: true,
            ..StoredPreferences::default()
        };
        let round_trip: StoredPreferences = AppPreferences::from(stored).into();
        assert!(round_trip.full_screen);
    }

    #[test]
    fn legacy_preferences_migrate_to_color_scheme_and_reader_theme() {
        let legacy: StoredPreferences =
            serde_json::from_str(r#"{"backgroundStyle":"sepia","epubTheme":"night"}"#).unwrap();
        let migrated = AppPreferences::from(legacy);
        assert_eq!(migrated.color_scheme, ColorSchemePreference::Light);
        assert_eq!(migrated.reader_theme, ReaderThemeChoice::Sepia);

        let blurred: StoredPreferences =
            serde_json::from_str(r#"{"backgroundStyle":"blurred","epubTheme":"day"}"#).unwrap();
        let migrated = AppPreferences::from(blurred);
        assert_eq!(migrated.color_scheme, ColorSchemePreference::Dark);
        assert_eq!(migrated.reader_theme, ReaderThemeChoice::Default);
        assert!(migrated.blurred_background);
    }

    #[test]
    fn cover_is_built_after_open_and_then_found_in_cache() {
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures");

        // Comic archive: nothing is extracted during open; the cover is built
        // afterwards from page 1 and then found in the cache directly.
        let cache = temp_cache("cbz");
        let cbz =
            ComicArchive::open(&fixtures.join("sample.cbz"), cache.clone(), None, None).unwrap();
        assert!(cbz.cached_cover_path().is_none());
        let cover = build_cover(&cbz, &cache).expect("comic cover");
        assert!(Path::new(&cover).is_file());
        assert_eq!(cbz.cached_cover_path().as_deref(), Some(Path::new(&cover)));
        let _ = std::fs::remove_dir_all(&cache);

        // Text EPUB: uses the OPF-declared cover image.
        let cache = temp_cache("epub");
        let epub =
            ComicArchive::open(&fixtures.join("novel.epub"), cache.clone(), None, None).unwrap();
        assert!(epub.cached_cover_path().is_none());
        let cover = build_cover(&epub, &cache).expect("epub cover");
        assert!(Path::new(&cover).is_file());
        assert_eq!(epub.cached_cover_path().as_deref(), Some(Path::new(&cover)));
        let _ = std::fs::remove_dir_all(&cache);
    }
}
