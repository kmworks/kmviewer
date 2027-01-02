//! Persistent reader state: per-book progress, default settings and recent books.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use xxhash_rust::xxh3::xxh3_64;

const MAX_RECENT: usize = 24;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredSettings {
    pub direction: String,
    pub layout: String,
    pub fit: String,
    pub cover_alone: bool,
    #[serde(default)]
    pub rotation: u32,
    #[serde(default)]
    pub spread_offset: bool,
    #[serde(default)]
    pub hidden_pages: Vec<u32>,
}

impl Default for StoredSettings {
    fn default() -> Self {
        Self {
            direction: "rtl".to_owned(),
            layout: "auto".to_owned(),
            fit: "page".to_owned(),
            cover_alone: true,
            rotation: 0,
            spread_offset: false,
            hidden_pages: Vec::new(),
        }
    }
}

fn legacy_unset() -> String {
    String::new()
}

/// App-wide preferences edited in the Settings window.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct StoredPreferences {
    pub constrain_upscale: bool,
    pub swipe_paging: bool,
    pub double_click_zoom: bool,
    pub hide_cursor_fullscreen: bool,
    pub always_show_hud_fullscreen: bool,
    pub loupe_diameter: u32,
    pub loupe_zoom: f64,
    /// `"system"`, `"light"` or `"dark"` (`""` when loading a pre-0.11 file).
    #[serde(default = "legacy_unset")]
    pub color_scheme: String,
    /// Unified reader theme choice (`""` when loading a pre-0.11 file).
    #[serde(default = "legacy_unset")]
    pub reader_theme: String,
    /// Comic-only blurred page backdrop.
    pub blurred_background: bool,
    /// Legacy comic/PDF backdrop id, kept only to migrate pre-0.11 files.
    pub background_style: String,
    pub live_text: bool,
    pub reopen_windows: bool,
    pub full_screen: bool,
    pub page_transition: String,
    pub animate_page_turns: bool,
    pub show_page_number: bool,
    pub show_page_shadow: bool,
    pub show_progress_bar: bool,
    pub controls_gradient: bool,
    pub preload_profile: String,
    pub webtoon_page_width: f64,
    pub webtoon_page_gap: f64,
    /// Legacy EPUB theme id, kept only to migrate pre-0.11 files.
    pub epub_theme: String,
    pub epub_font_family: String,
    pub epub_font_size: f64,
    pub epub_line_height: f64,
    pub epub_page_margins: f64,
    pub epub_text_align: String,
}

impl Default for StoredPreferences {
    fn default() -> Self {
        Self {
            constrain_upscale: false,
            swipe_paging: true,
            double_click_zoom: true,
            hide_cursor_fullscreen: true,
            always_show_hud_fullscreen: false,
            loupe_diameter: 200,
            loupe_zoom: 2.0,
            color_scheme: "system".to_owned(),
            reader_theme: "default".to_owned(),
            blurred_background: false,
            background_style: "dark".to_owned(),
            live_text: true,
            reopen_windows: true,
            full_screen: false,
            page_transition: "cover".to_owned(),
            animate_page_turns: true,
            show_page_number: true,
            show_page_shadow: true,
            show_progress_bar: false,
            controls_gradient: false,
            preload_profile: "balanced".to_owned(),
            webtoon_page_width: 100.0,
            webtoon_page_gap: 0.0,
            epub_theme: "night".to_owned(),
            epub_font_family: String::new(),
            epub_font_size: 1.0,
            epub_line_height: 0.0,
            epub_page_margins: 28.0,
            epub_text_align: "auto".to_owned(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredProgress {
    pub page: u32,
    pub direction: String,
    pub layout: String,
    pub fit: String,
    pub cover_alone: bool,
    #[serde(default)]
    pub rotation: u32,
    #[serde(default)]
    pub spread_offset: bool,
    #[serde(default)]
    pub hidden_pages: Vec<u32>,
    #[serde(default)]
    pub encoding: Option<String>,
    /// Readium-style locator JSON for reflowable EPUB reading position.
    #[serde(default)]
    pub locator: Option<String>,
    pub updated_at: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredRecent {
    pub key: String,
    pub path: String,
    pub title: String,
    pub format: String,
    pub page_count: u32,
    pub last_page: u32,
    pub updated_at: f64,
    pub cover_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct StoreFile {
    #[serde(default)]
    defaults: StoredSettings,
    #[serde(default)]
    preferences: StoredPreferences,
    #[serde(default)]
    progress: BTreeMap<String, StoredProgress>,
    #[serde(default)]
    recent: Vec<StoredRecent>,
    /// Book paths open when the app last quit, restored on next launch.
    #[serde(default)]
    open_books: Vec<String>,
    /// EPUB bookmarks keyed by book key.
    #[serde(default)]
    bookmarks: BTreeMap<String, Vec<StoredBookmark>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredBookmark {
    pub id: String,
    pub label: String,
    pub locator: String,
    pub chapter: u32,
    pub position: u32,
    pub created_at: f64,
}

static STORE: OnceLock<Mutex<StoreFile>> = OnceLock::new();

fn store_path() -> PathBuf {
    let base =
        nsh_core::data_dir().unwrap_or_else(|| std::env::temp_dir().join("date.kmworks.kmviewer"));
    base.join("kmviewer-state.json")
}

fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// A stable key for a book file or folder: path plus file size and mtime, so
/// replacing a file with a new edition starts fresh.
pub fn book_key(path: &Path) -> String {
    let meta = fs::metadata(path).ok();
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let mtime = meta
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let raw = format!("{}|{size}|{mtime}", path.display());
    format!("{:016x}", xxh3_64(raw.as_bytes()))
}

fn with_store<R>(f: impl FnOnce(&mut StoreFile) -> R) -> R {
    let mutex = STORE.get_or_init(|| {
        let file = fs::read_to_string(store_path())
            .ok()
            .and_then(|text| serde_json::from_str::<StoreFile>(&text).ok())
            .unwrap_or_default();
        Mutex::new(file)
    });
    let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
    f(&mut guard)
}

fn persist(file: &StoreFile) {
    let path = store_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let Ok(json) = serde_json::to_vec_pretty(file) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if fs::write(&tmp, json).is_ok() {
        let _ = fs::rename(&tmp, &path);
    }
}

pub fn defaults() -> StoredSettings {
    with_store(|s| s.defaults.clone())
}

pub fn save_defaults(settings: StoredSettings) {
    with_store(|s| {
        s.defaults = settings;
        persist(s);
    });
}

pub fn preferences() -> StoredPreferences {
    with_store(|s| s.preferences.clone())
}

pub fn save_preferences(preferences: StoredPreferences) {
    with_store(|s| {
        s.preferences = preferences;
        persist(s);
    });
}

pub fn open_books() -> Vec<String> {
    with_store(|s| s.open_books.clone())
}

pub fn save_open_books(paths: Vec<String>) {
    with_store(|s| {
        s.open_books = paths;
        persist(s);
    });
}

pub fn progress_for(key: &str) -> Option<StoredProgress> {
    with_store(|s| s.progress.get(key).cloned())
}

pub fn set_encoding(key: &str, encoding: Option<String>) {
    with_store(|s| {
        if let Some(p) = s.progress.get_mut(key) {
            p.encoding = encoding;
            persist(s);
        }
    });
}

#[allow(clippy::too_many_arguments)]
pub fn record_open(key: &str, path: &str, title: &str, format: &str, page_count: u32, page: u32) {
    with_store(|s| {
        let now = now_secs();
        // Read the existing cover before removing the older entry for this book.
        let cover = s
            .recent
            .iter()
            .find(|r| r.key == key || r.path == path)
            .map(|r| r.cover_path.clone())
            .unwrap_or_default();
        s.recent.retain(|r| r.key != key && r.path != path);
        s.recent.insert(
            0,
            StoredRecent {
                key: key.to_owned(),
                path: path.to_owned(),
                title: title.to_owned(),
                format: format.to_owned(),
                page_count,
                last_page: page,
                updated_at: now,
                cover_path: cover,
            },
        );
        s.recent.truncate(MAX_RECENT);
        persist(s);
    });
}

pub fn save_progress(key: &str, progress: StoredProgress, cover_path: Option<&str>) {
    with_store(|s| {
        let now = now_secs();
        let mut updated = progress;
        updated.updated_at = now;
        let page = updated.page;
        s.progress.insert(key.to_owned(), updated);
        if let Some(item) = s.recent.iter_mut().find(|r| r.key == key) {
            item.last_page = page;
            item.updated_at = now;
            if let Some(cover) = cover_path.filter(|c| !c.is_empty()) {
                item.cover_path = cover.to_owned();
            }
        }
        persist(s);
    });
}

/// Records the locally cached cover image for `key`'s recent-books entry.
pub fn set_cover(key: &str, cover_path: &str) {
    if cover_path.is_empty() {
        return;
    }
    with_store(|s| {
        if let Some(item) = s.recent.iter_mut().find(|r| r.key == key) {
            item.cover_path = cover_path.to_owned();
            persist(s);
        }
    });
}

pub fn recent_books() -> Vec<StoredRecent> {
    with_store(|s| {
        s.recent
            .iter()
            .filter(|r| Path::new(&r.path).exists())
            .map(|r| {
                let mut item = r.clone();
                if !item.cover_path.is_empty() && !Path::new(&item.cover_path).is_file() {
                    item.cover_path.clear();
                }
                item
            })
            .collect()
    })
}

pub fn bookmarks(key: &str) -> Vec<StoredBookmark> {
    with_store(|s| s.bookmarks.get(key).cloned().unwrap_or_default())
}

pub fn add_bookmark(
    key: &str,
    label: String,
    locator: String,
    chapter: u32,
    position: u32,
) -> StoredBookmark {
    with_store(|s| {
        let now = now_secs();
        let list = s.bookmarks.entry(key.to_owned()).or_default();
        let id = format!("{:.0}-{}", now * 1000.0, list.len());
        let bookmark = StoredBookmark {
            id,
            label,
            locator,
            chapter,
            position,
            created_at: now,
        };
        list.push(bookmark.clone());
        list.sort_by_key(|b| b.position);
        persist(s);
        bookmark
    })
}

pub fn remove_bookmark(key: &str, id: &str) {
    with_store(|s| {
        if let Some(list) = s.bookmarks.get_mut(key) {
            list.retain(|b| b.id != id);
            persist(s);
        }
    });
}

pub fn remove_recent(path: &str) {
    with_store(|s| {
        s.recent.retain(|r| r.path != path);
        persist(s);
    });
}
