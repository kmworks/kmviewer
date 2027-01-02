//! Shared types passed between kmviewer's archive, PDF, EPUB, OCR and NSH
//! bridge crates.

use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Error prefix returned when an archive needs a password to open.
pub const ERR_PASSWORD_REQUIRED: &str = "ERR_PASSWORD_REQUIRED";
/// Error prefix returned when a supplied archive password is wrong.
pub const ERR_INVALID_PASSWORD: &str = "ERR_INVALID_PASSWORD";

/// One extracted or rendered page on disk with its pixel size (`0` if unknown).
#[derive(Debug, Clone)]
pub struct ExtractedPage {
    pub path: PathBuf,
    pub width: u32,
    pub height: u32,
}

/// Parsed `ComicInfo.xml` or EPUB OPF metadata.
#[derive(Debug, Clone, Default)]
pub struct ComicInfoData {
    pub fields: Vec<(String, String)>,
    /// `Some(true)` for right-to-left, `Some(false)` for left-to-right.
    pub right_to_left: Option<bool>,
}

/// One character of a line, in normalized page coordinates (`0..1`, origin at
/// the top-left of the unrotated page).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TextChar {
    /// The character itself (a single grapheme in most cases).
    pub ch: String,
    /// Left edge (0..1).
    pub x: f64,
    /// Top edge (0..1).
    pub y: f64,
    /// Width (0..1).
    pub width: f64,
    /// Height (0..1).
    pub height: f64,
}

/// One line of text on a page, in normalized page coordinates (`0..1`, origin
/// at the top-left of the unrotated page).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TextBlock {
    /// Line text.
    pub text: String,
    /// Left edge (0..1).
    pub x: f64,
    /// Top edge (0..1).
    pub y: f64,
    /// Width (0..1).
    pub width: f64,
    /// Height (0..1).
    pub height: f64,
    /// Per-character boxes when the source provides them (EPUB, PDF text);
    /// empty for OCR lines. Enables word- and character-level selection.
    #[serde(default)]
    pub chars: Vec<TextChar>,
    /// Whether this line wraps into the next one of the same paragraph, so a
    /// copy joins them without a line break (and drops a trailing hyphen).
    #[serde(default)]
    pub joins_next: bool,
}

/// Text blocks of one page.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PageText {
    /// 0-based page index.
    pub index: u32,
    /// Lines in reading order.
    pub blocks: Vec<TextBlock>,
}

/// One page matching a Find query.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TextSearchHit {
    /// 0-based page index.
    pub page: u32,
    /// First matching line or excerpt on the page.
    pub excerpt: String,
    /// All matching lines on the page.
    pub blocks: Vec<TextBlock>,
}

/// Result of scanning a batch of pages or blocks for a Find query.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TextSearchBatch {
    /// Matching pages within the batch.
    pub hits: Vec<TextSearchHit>,
    /// Next index to scan (equals the total when `done`).
    pub next_index: u32,
    /// Whether the whole book has been scanned.
    pub done: bool,
}

/// Stage of an in-flight `Comic.openBook` call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum OpenStage {
    /// Streaming a remote (network-volume) file into the local cache.
    Copy,
    /// Reading file bytes from disk (PDF, EPUB).
    Read,
    /// Scanning archive entries or metadata.
    Index,
    /// Typesetting an EPUB.
    Layout,
}

/// Progress reported while opening a book (`Comic.openBook`).
#[derive(Debug, Clone, Copy, PartialEq, JsObject)]
pub struct OpenProgress {
    /// Current stage of the open pipeline.
    pub stage: OpenStage,
    /// Bytes processed so far when the stage is byte-based (`"copy"`,
    /// `"read"`, or sequential archive indexing); `null` when indeterminate.
    pub bytes_done: Option<f64>,
    /// Total bytes expected when the stage is byte-based; `null` when
    /// indeterminate.
    pub bytes_total: Option<f64>,
}

impl OpenProgress {
    /// An indeterminate update for `stage`.
    pub fn indeterminate(stage: OpenStage) -> Self {
        Self {
            stage,
            bytes_done: None,
            bytes_total: None,
        }
    }

    /// A determinate byte-based update for `stage`.
    pub fn bytes(stage: OpenStage, done: u64, total: u64) -> Self {
        Self {
            stage,
            bytes_done: Some(done as f64),
            bytes_total: Some(total as f64),
        }
    }
}
