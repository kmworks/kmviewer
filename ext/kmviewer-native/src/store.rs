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
}

impl Default for StoredSettings {
    fn default() -> Self {
        Self {
            direction: "rtl".to_owned(),
            layout: "single".to_owned(),
            fit: "page".to_owned(),
            cover_alone: true,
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
    progress: BTreeMap<String, StoredProgress>,
    #[serde(default)]
    recent: Vec<StoredRecent>,
}

static STORE: OnceLock<Mutex<StoreFile>> = OnceLock::new();

fn store_path() -> PathBuf {
    let base = nsh_core::data_dir().unwrap_or_else(|| std::env::temp_dir().join("date.kmworks.kmviewer"));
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

pub fn progress_for(key: &str) -> Option<StoredProgress> {
    with_store(|s| s.progress.get(key).cloned())
}

#[allow(clippy::too_many_arguments)]
pub fn record_open(
    key: &str,
    path: &str,
    title: &str,
    format: &str,
    page_count: u32,
    page: u32,
) {
    with_store(|s| {
        let now = now_secs();
        s.recent.retain(|r| r.key != key && r.path != path);
        let cover = s
            .recent
            .iter()
            .find(|r| r.path == path)
            .map(|r| r.cover_path.clone())
            .unwrap_or_default();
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

pub fn remove_recent(path: &str) {
    with_store(|s| {
        s.recent.retain(|r| r.path != path);
        persist(s);
    });
}
