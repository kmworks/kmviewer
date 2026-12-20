//! `kmviewer`'s native comic engine: archive reading (CBZ, CBR, CB7, CBT and
//! image folders), background page extraction with prefetching, and persistent
//! reading progress and recent books.

mod archive;
mod natural;
mod ocr;
mod pdf_text;
mod store;

pub use ocr::{PageText, TextBlock, TextSearchBatch, TextSearchHit};

use archive::{ComicArchive, ERR_INVALID_PASSWORD, ERR_PASSWORD_REQUIRED, prune_cache};
use nsh_core::access::file_url_path;
use nsh_core::element::pick_paths;
use nsh_core::file_dialog::{FileFilter, OpenDialog};
use nsh_core::prelude::*;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use store::{StoredPreferences, StoredProgress, StoredSettings};

const PREFETCH_RADIUS: usize = 3;
const MAX_CACHE_BYTES: u64 = 512 * 1024 * 1024;

/// What the nshm exports to TSX, imported from `kmviewer-native`.
#[native_module("kmviewer-native")]
fn native(registry: &mut Registry) {
    registry.module::<Comic>().class::<ComicBook>();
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
    /// Two-page spreads; wide pages and optionally the cover stand alone.
    Double,
    /// Vertical continuous scroll (webtoon).
    Continuous,
}

impl LayoutMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Single => "single",
            Self::Double => "double",
            Self::Continuous => "continuous",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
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

/// Reader backdrop style behind pages.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum BackgroundStyle {
    /// Theme reader canvas (near-black).
    Dark,
    /// Pure black.
    Black,
    /// Neutral mid gray.
    Gray,
    /// Blurred, dimmed copy of the current page filling the window.
    Blurred,
}

impl BackgroundStyle {
    fn as_str(self) -> &'static str {
        match self {
            Self::Dark => "dark",
            Self::Black => "black",
            Self::Gray => "gray",
            Self::Blurred => "blurred",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "black" => Self::Black,
            "gray" => Self::Gray,
            "blurred" => Self::Blurred,
            _ => Self::Dark,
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
    /// Hide the mouse pointer in full screen while controls are hidden.
    pub hide_cursor_fullscreen: bool,
    /// Keep the floating controls visible in full screen.
    pub always_show_hud_fullscreen: bool,
    /// Loupe diameter in points (120–320).
    pub loupe_diameter: u32,
    /// Loupe magnification factor (1.5–4.0).
    pub loupe_zoom: f64,
    /// Backdrop behind pages.
    pub background_style: BackgroundStyle,
    /// Recognize text on pages for selection and search (macOS).
    pub live_text: bool,
    /// Reopen the books that were open when the app last quit.
    pub reopen_windows: bool,
}

impl From<StoredPreferences> for AppPreferences {
    fn from(p: StoredPreferences) -> Self {
        Self {
            constrain_upscale: p.constrain_upscale,
            swipe_paging: p.swipe_paging,
            hide_cursor_fullscreen: p.hide_cursor_fullscreen,
            always_show_hud_fullscreen: p.always_show_hud_fullscreen,
            loupe_diameter: p.loupe_diameter.clamp(120, 320),
            loupe_zoom: if p.loupe_zoom.is_finite() {
                p.loupe_zoom.clamp(1.5, 4.0)
            } else {
                2.0
            },
            background_style: BackgroundStyle::parse(&p.background_style),
            live_text: p.live_text,
            reopen_windows: p.reopen_windows,
        }
    }
}

impl From<AppPreferences> for StoredPreferences {
    fn from(p: AppPreferences) -> Self {
        Self {
            constrain_upscale: p.constrain_upscale,
            swipe_paging: p.swipe_paging,
            hide_cursor_fullscreen: p.hide_cursor_fullscreen,
            always_show_hud_fullscreen: p.always_show_hud_fullscreen,
            loupe_diameter: p.loupe_diameter.clamp(120, 320),
            loupe_zoom: if p.loupe_zoom.is_finite() {
                p.loupe_zoom.clamp(1.5, 4.0)
            } else {
                2.0
            },
            background_style: p.background_style.as_str().to_owned(),
            live_text: p.live_text,
            reopen_windows: p.reopen_windows,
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

    /// Shows the system open dialog filtered to comic archives; resolves with
    /// the chosen path or `null` when cancelled.
    pub async fn pick_file() -> Result<Option<String>, String> {
        let picked = pick_paths(
            OpenDialog::files()
                .title("Open Comic")
                .button_label("Open")
                .filter(FileFilter::new(
                    "Comic Archives & PDF",
                    [
                        "cbz", "cbr", "cb7", "cbt", "zip", "rar", "7z", "tar", "lha", "lzh", "pdf",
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

    /// Opens a comic archive or image folder and returns a session handle.
    /// Pass `password` to open an encrypted archive; errors starting with
    /// `ERR_PASSWORD_REQUIRED` or `ERR_INVALID_PASSWORD` ask for one.
    pub async fn open_book(
        path_or_uri: String,
        password: Option<String>,
    ) -> Result<ComicBook, String> {
        let path = normalize_path(&path_or_uri);
        let cache_root = cache_root_dir();
        blocking(move || ComicBook::open_blocking(path, cache_root, password))
            .await
            .map_err(|e| format!("Failed to open book: {e}"))?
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
    prefetch_tx: Sender<(u64, usize)>,
}

impl Drop for ComicBook {
    fn drop(&mut self) {
        // Closing the channel ends the prefetch worker.
        let (dead_tx, _) = channel();
        self.prefetch_tx = dead_tx;
    }
}

#[class]
impl ComicBook {
    /// Metadata of the opened book.
    #[getter]
    pub fn info(&self) -> BookInfo {
        self.info.clone()
    }

    /// Extracts page `index` if needed and resolves with its local path and
    /// pixel size; also schedules prefetching of nearby pages.
    pub async fn load_page(this: Instance<Self>, index: u32) -> Result<LoadedPage, String> {
        if this.is_disposed() {
            return Err("Book is closed".to_owned());
        }
        let (archive, sizes, tx, gen_epoch) = this.with(|book| {
            book.bump_prefetch(index as usize);
            (
                book.current_archive(),
                book.sizes.clone(),
                book.prefetch_tx.clone(),
                book.prefetch_gen.clone(),
            )
        });
        let count = archive.page_count();
        if index as usize >= count {
            return Err(format!("Page {} is out of range (1–{count})", index + 1));
        }
        let archive_for_load = archive.clone();
        let sizes_for_load = sizes.clone();
        let page = blocking(move || {
            let extracted = archive_for_load.extract_page(index as usize)?;
            if extracted.width > 0 && extracted.height > 0 {
                let mut guard = sizes_for_load.lock().unwrap_or_else(|e| e.into_inner());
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
        .map_err(|e| format!("Failed to load page {}: {e}", index + 1))??;

        let current_gen = gen_epoch.load(Ordering::Relaxed);
        let _ = tx.send((current_gen, index as usize));
        Ok(page)
    }

    /// Hints that the reader is now around page `center` so nearby pages
    /// extract ahead of time.
    pub fn prefetch(&self, center: u32) {
        self.bump_prefetch(center as usize);
        let epoch = self.prefetch_gen.load(Ordering::Relaxed);
        let _ = self.prefetch_tx.send((epoch, center as usize));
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
        let (archive, book_cache) =
            this.with(|book| (book.current_archive(), book.book_cache.clone()));
        let blocks = blocking(move || page_text_blocks(&archive, &book_cache, index))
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
        let (archive, book_cache, count) = this.with(|book| {
            (
                book.current_archive(),
                book.book_cache.clone(),
                book.info.page_count,
            )
        });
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
                    encoding: (enc_id != "auto").then(|| enc_id.to_owned()),
                    updated_at: 0.0,
                },
                cover.as_deref(),
            );
        })
        .await
        .map_err(|e| format!("Failed to save progress: {e}"))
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
            book.bump_prefetch(0);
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

fn is_password_error(message: &str) -> bool {
    message.starts_with(ERR_PASSWORD_REQUIRED) || message.starts_with(ERR_INVALID_PASSWORD)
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
    ) -> Result<Self, String> {
        let key = store::book_key(&path);
        let book_cache = cache_root.join("books").join(&key);
        fs_create_dir(&book_cache)?;
        let saved_encoding = store::progress_for(&key).and_then(|p| p.encoding);
        let encoding = saved_encoding
            .as_deref()
            .and_then(archive::resolve_encoding);
        let archive = Arc::new(ComicArchive::open(
            &path,
            book_cache.clone(),
            password.as_deref(),
            encoding,
        )?);
        archive.validate_access()?;
        let count = archive.page_count();
        let title = display_title(&path);
        let format = archive.format().to_owned();

        let saved = store::progress_for(&key);
        let initial_page = saved
            .as_ref()
            .map(|p| p.page.min(count.saturating_sub(1) as u32))
            .unwrap_or(0);
        let first_open = saved.is_none();
        let mut settings: ReaderSettings = saved
            .map(|p| {
                StoredSettings {
                    direction: p.direction,
                    layout: p.layout,
                    fit: p.fit,
                    cover_alone: p.cover_alone,
                    rotation: p.rotation,
                    spread_offset: p.spread_offset,
                    hidden_pages: p.hidden_pages,
                }
                .into()
            })
            .unwrap_or_else(|| store::defaults().into());

        let sizes: Vec<PageSize> = initial_sizes(&archive, &book_cache, count);
        let cover_path = match archive.extract_page(0) {
            Ok(p) => p.path.to_string_lossy().into_owned(),
            Err(e) if is_password_error(&e) => return Err(e),
            Err(_) => String::new(),
        };
        // On first open, honor ComicInfo.xml's explicit reading direction
        // (skipped for 7z, where reading one entry means a second archive pass).
        if first_open
            && archive.format() != "cb7"
            && let Some(rtl) = archive.read_notes().0.and_then(|d| d.right_to_left)
        {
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
        if !cover_path.is_empty() {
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
                    updated_at: 0.0,
                },
                Some(&cover_path),
            );
        }

        // Mark this book's cache as recently used (renaming inside the folder
        // bumps its mtime on every platform) and bound total cache size.
        let stamp_tmp = book_cache.join(".opened.tmp");
        if std::fs::write(&stamp_tmp, []).is_ok() {
            let _ = std::fs::rename(&stamp_tmp, book_cache.join(".opened"));
        }
        let books_root = cache_root.join("books");
        let keep = book_cache.clone();
        std::thread::spawn(move || prune_cache(&books_root, MAX_CACHE_BYTES, &keep));

        let prefetch_gen = Arc::new(AtomicU64::new(0));
        let (tx, rx) = channel::<(u64, usize)>();
        let worker_archive = archive.clone();
        let worker_sizes = Arc::new(std::sync::Mutex::new(sizes.clone()));
        let worker_sizes_out = worker_sizes.clone();
        let worker_gen = prefetch_gen.clone();
        std::thread::spawn(move || {
            while let Ok((mut epoch, mut center)) = rx.recv() {
                // Coalesce queued requests to the latest one.
                while let Ok((next_epoch, next_center)) = rx.try_recv() {
                    epoch = next_epoch;
                    center = next_center;
                }
                let count = worker_archive.page_count();
                let start = center.saturating_sub(PREFETCH_RADIUS);
                let end = (center + PREFETCH_RADIUS).min(count.saturating_sub(1));
                // Forward pages first, then backward.
                let order = (center..=end).chain((start..center).rev());
                for index in order {
                    if worker_gen.load(Ordering::Relaxed) != epoch {
                        break;
                    }
                    if let Ok(extracted) = worker_archive.extract_page(index)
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
        };
        Ok(Self {
            info,
            key,
            book_cache,
            password,
            archive: Arc::new(std::sync::RwLock::new(archive)),
            sizes: worker_sizes_out,
            prefetch_gen,
            prefetch_tx: tx,
        })
    }

    fn bump_prefetch(&self, _center: usize) {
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
