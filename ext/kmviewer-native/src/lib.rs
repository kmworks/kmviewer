//! `kmviewer`'s native comic engine: archive reading (CBZ, CBR, CB7, CBT and
//! image folders), background page extraction with prefetching, and persistent
//! reading progress and recent books.

mod archive;
mod natural;
mod store;

use archive::{ComicArchive, prune_cache};
use nsh_core::access::file_url_path;
use nsh_core::element::pick_paths;
use nsh_core::file_dialog::{FileFilter, OpenDialog};
use nsh_core::prelude::*;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use store::{StoredProgress, StoredSettings};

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

/// Reader settings saved per book and as defaults for new books.
#[derive(Debug, Clone, Copy, PartialEq, Eq, JsObject)]
pub struct ReaderSettings {
    /// Page turning direction.
    pub direction: ReadingDirection,
    /// Page layout mode.
    pub layout: LayoutMode,
    /// Initial fit mode.
    pub fit: FitMode,
    /// In double-page mode, show page 1 alone on the right (or left).
    pub cover_alone: bool,
}

impl From<StoredSettings> for ReaderSettings {
    fn from(s: StoredSettings) -> Self {
        Self {
            direction: ReadingDirection::parse(&s.direction),
            layout: LayoutMode::parse(&s.layout),
            fit: FitMode::parse(&s.fit),
            cover_alone: s.cover_alone,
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
    /// Source format: `"cbz"`, `"cbr"`, `"cb7"`, `"cbt"` or `"folder"`.
    pub format: String,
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
        ["cbz", "cbr", "cb7", "cbt", "zip", "rar", "7z", "tar"]
            .into_iter()
            .map(str::to_owned)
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
                    "Comic Archives",
                    ["cbz", "cbr", "cb7", "cbt", "zip", "rar", "7z", "tar"],
                )),
        )
        .await?;
        Ok(picked.and_then(|mut paths| paths.drain(..).next()).map(|p| p.to_string_lossy().into_owned()))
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
        Ok(picked.and_then(|mut paths| paths.drain(..).next()).map(|p| p.to_string_lossy().into_owned()))
    }

    /// Converts a `file://` URL (from drag-and-drop) to a local path, or
    /// returns `path_or_uri` unchanged when it is already a path.
    pub fn path_from_uri(path_or_uri: String) -> String {
        normalize_path(&path_or_uri).to_string_lossy().into_owned()
    }

    /// Opens a comic archive or image folder and returns a session handle.
    pub async fn open_book(path_or_uri: String) -> Result<ComicBook, String> {
        let path = normalize_path(&path_or_uri);
        let cache_root = cache_root_dir();
        blocking(move || ComicBook::open_blocking(path, cache_root))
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
        Ok(blocking(|| store::defaults().into())
            .await
            .map_err(|e| format!("Failed to read settings: {e}"))?)
    }

    /// Saves default reader settings for newly opened books.
    pub async fn save_default_settings(settings: ReaderSettings) -> Result<(), String> {
        blocking(move || store::save_defaults(settings.into()))
            .await
            .map_err(|e| format!("Failed to save settings: {e}"))
    }
}

/// An open comic book: extracts pages into a local cache with background
/// prefetching and persists reading progress.
#[class]
pub struct ComicBook {
    info: BookInfo,
    key: String,
    archive: Arc<ComicArchive>,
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
                book.archive.clone(),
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
                book.archive.clone(),
            )
        });
        let clamped = page.min(count.saturating_sub(1));
        blocking(move || {
            let cover = archive
                .extract_page(0)
                .ok()
                .map(|p| p.path.to_string_lossy().into_owned());
            store::save_progress(
                &key,
                StoredProgress {
                    page: clamped,
                    direction: settings.direction.as_str().to_owned(),
                    layout: settings.layout.as_str().to_owned(),
                    fit: settings.fit.as_str().to_owned(),
                    cover_alone: settings.cover_alone,
                    updated_at: 0.0,
                },
                cover.as_deref(),
            );
        })
        .await
        .map_err(|e| format!("Failed to save progress: {e}"))
    }
}

impl ComicBook {
    fn open_blocking(path: PathBuf, cache_root: PathBuf) -> Result<Self, String> {
        let key = store::book_key(&path);
        let book_cache = cache_root.join("books").join(&key);
        fs_create_dir(&book_cache)?;
        let archive = Arc::new(ComicArchive::open(&path, book_cache.clone())?);
        let count = archive.page_count();
        let title = display_title(&path);
        let format = archive.format().to_owned();

        let saved = store::progress_for(&key);
        let initial_page = saved
            .as_ref()
            .map(|p| p.page.min(count.saturating_sub(1) as u32))
            .unwrap_or(0);
        let settings: ReaderSettings = saved
            .map(|p| {
                StoredSettings {
                    direction: p.direction,
                    layout: p.layout,
                    fit: p.fit,
                    cover_alone: p.cover_alone,
                }
                .into()
            })
            .unwrap_or_else(|| store::defaults().into());

        let sizes: Vec<PageSize> = (0..count)
            .map(|i| {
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
            .collect();
        let cover_path = archive
            .extract_page(0)
            .ok()
            .map(|p| p.path.to_string_lossy().into_owned())
            .unwrap_or_default();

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
                    updated_at: 0.0,
                },
                Some(&cover_path),
            );
        }

        // Bound total disk cache across books.
        let books_root = cache_root.join("books");
        std::thread::spawn(move || prune_cache(&books_root, MAX_CACHE_BYTES));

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
                    if let Ok(extracted) = worker_archive.extract_page(index) {
                        if extracted.width > 0 && extracted.height > 0 {
                            let mut guard = worker_sizes.lock().unwrap_or_else(|e| e.into_inner());
                            guard[index] = PageSize {
                                width: extracted.width,
                                height: extracted.height,
                            };
                        }
                    }
                }
            }
        });

        let info = BookInfo {
            path: path_string,
            title,
            format,
            page_count: count as u32,
            initial_page,
            settings,
            cover_path,
            sizes,
        };
        Ok(Self {
            info,
            key,
            archive,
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
    if input.starts_with("file:") {
        if let Some(path) = file_url_path(input) {
            return path;
        }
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
    nsh_core::cache_dir().unwrap_or_else(|| std::env::temp_dir().join("date.kmworks.kmviewer").join("cache"))
}

fn fs_create_dir(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|e| format!("Could not create cache folder: {e}"))
}
