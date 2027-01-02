//! Comic archive readers: CBZ/ZIP, CBR/RAR, CB7/7Z, CBT/TAR and image folders.
//!
//! Opening only indexes page names; pages are extracted on demand into the
//! book's cache folder and probed for pixel dimensions from their headers.

pub mod epub;
mod natural;
pub mod pdf_gpu;
mod pdf_text;
mod staging;

pub use pdf_gpu::{PdfDocument, PdfLink, PdfOutlineItem, PdfRaster};
pub use staging::{is_network_path, stage_remote_file, touch_dir};

use crate::epub::{EpubKind, EpubPackage};
use crate::natural::compare_natural;
use crate::staging::ProgressThrottle;
use encoding_rs::Encoding;
pub use kmviewer_core::{
    ComicInfoData, ERR_INVALID_PASSWORD, ERR_PASSWORD_REQUIRED, ExtractedPage,
};
use kmviewer_core::{OpenProgress, OpenStage, TextBlock};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// Best-effort MIME type for an archive entry path (used when an EPUB's OPF
/// omits a manifest declaration).
pub fn mime_for_path(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "xhtml" | "html" | "htm" => "application/xhtml+xml",
        "css" => "text/css",
        "js" => "text/javascript",
        "svg" => "image/svg+xml",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "xml" | "opf" | "ncx" => "application/xml",
        "json" => "application/json",
        "txt" => "text/plain; charset=utf-8",
        "mp3" => "audio/mpeg",
        "mp4" | "m4a" => "audio/mp4",
        _ => "application/octet-stream",
    }
}

/// Maps OPF metadata into the same shape as `ComicInfo.xml` for Book Info & Notes.
fn epub_metadata_info(meta: &epub::EpubMetadata, rtl: Option<bool>) -> ComicInfoData {
    fn push(fields: &mut Vec<(String, String)>, label: &str, value: &Option<String>) {
        if let Some(v) = value.as_ref().filter(|v| !v.is_empty()) {
            fields.push((label.to_owned(), v.clone()));
        }
    }
    let mut fields = Vec::new();
    push(&mut fields, "Title", &meta.title);
    push(&mut fields, "Series", &meta.series);
    if !meta.authors.is_empty() {
        fields.push(("Writer".to_owned(), meta.authors.join(", ")));
    }
    push(&mut fields, "Publisher", &meta.publisher);
    push(&mut fields, "LanguageISO", &meta.language);
    push(&mut fields, "Year", &meta.date);
    push(&mut fields, "GTIN", &meta.identifier);
    push(&mut fields, "Summary", &meta.description);
    ComicInfoData {
        fields,
        right_to_left: rtl,
    }
}

fn password_required() -> String {
    format!("{ERR_PASSWORD_REQUIRED}: This archive is password protected.")
}

fn invalid_password() -> String {
    format!("{ERR_INVALID_PASSWORD}: Incorrect password.")
}

fn map_zip_error(err: zip::result::ZipError, context: &str) -> String {
    match err {
        zip::result::ZipError::InvalidPassword => invalid_password(),
        zip::result::ZipError::UnsupportedArchive(msg)
            if msg == zip::result::ZipError::PASSWORD_REQUIRED =>
        {
            password_required()
        }
        other => format!("{context}: {other}"),
    }
}

fn map_rar_error(err: unrar::error::UnrarError, context: &str) -> String {
    match err.code {
        unrar::error::Code::MissingPassword => password_required(),
        unrar::error::Code::BadPassword => invalid_password(),
        _ => format!("{context}: {err}"),
    }
}

fn map_7z_error(err: sevenz_rust2::Error, context: &str) -> String {
    match err {
        sevenz_rust2::Error::PasswordRequired => password_required(),
        sevenz_rust2::Error::MaybeBadPassword(_) => invalid_password(),
        other => format!("{context}: {other}"),
    }
}

fn sevenz_password(password: Option<&str>) -> sevenz_rust2::Password {
    match password {
        Some(pw) => sevenz_rust2::Password::from(pw),
        None => sevenz_rust2::Password::empty(),
    }
}

const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "webp", "gif", "bmp", "avif", "heic", "heif", "jxl", "jp2", "j2k", "tif",
    "tiff",
];

/// Whether an archive entry name is a comic page image (skips directories,
/// hidden files, `__MACOSX` and AppleDouble `._` entries).
pub fn is_image_entry(name: &str) -> bool {
    let normalized = name.replace('\\', "/");
    if normalized.ends_with('/') {
        return false;
    }
    for part in normalized.split('/') {
        if part.is_empty() || part.starts_with('.') || part == "__MACOSX" {
            return false;
        }
    }
    let Some(ext) = Path::new(&normalized)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
    else {
        return false;
    };
    IMAGE_EXTENSIONS.contains(&ext.as_str())
}

fn extension_of(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_else(|| "img".to_owned())
}

/// Filename encodings offered for archives with non-UTF-8 entry names.
/// `"auto"` keeps the archive's own UTF-8 / legacy default.
pub const ENCODINGS: &[(&str, &str)] = &[
    ("auto", "Automatic"),
    ("shift_jis", "Japanese (Shift JIS)"),
    ("euc-jp", "Japanese (EUC-JP)"),
    ("gbk", "Simplified Chinese (GBK)"),
    ("gb18030", "Simplified Chinese (GB18030)"),
    ("big5", "Traditional Chinese (Big5)"),
    ("euc-kr", "Korean (EUC-KR)"),
    ("windows-1251", "Cyrillic (Windows-1251)"),
    ("koi8-r", "Cyrillic (KOI8-R)"),
    ("windows-1252", "Western European (Windows-1252)"),
];

/// Resolves an encoding id from [`ENCODINGS`] (`"auto"` → `None`).
pub fn resolve_encoding(id: &str) -> Option<&'static Encoding> {
    if id.is_empty() || id == "auto" {
        return None;
    }
    Encoding::for_label(id.as_bytes())
}

fn decode_name(raw: &[u8], encoding: Option<&'static Encoding>) -> Option<String> {
    let enc = encoding?;
    let (text, _, _) = enc.decode(raw);
    Some(text.into_owned().replace('\\', "/"))
}

/// Decodes a ZIP entry name with an explicit encoding, else UTF-8 with the
/// `zip` crate's legacy fallback.
fn zip_entry_name(
    file: &zip::read::ZipFile<'_, File>,
    encoding: Option<&'static Encoding>,
) -> String {
    if let Some(name) = decode_name(file.name_raw(), encoding) {
        return name;
    }
    match std::str::from_utf8(file.name_raw()) {
        Ok(utf8) => utf8.to_owned(),
        Err(_) => file
            .name()
            .map(|s| s.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(file.name_raw()).into_owned()),
    }
}

/// Decodes a RAR entry path; non-UTF-8 RAR4 names keep their raw bytes on
/// Unix, where an explicit encoding can re-decode them.
fn rar_entry_name(path: &Path, encoding: Option<&'static Encoding>) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let bytes = path.as_os_str().as_bytes();
        if std::str::from_utf8(bytes).is_err()
            && let Some(name) = decode_name(bytes, encoding)
        {
            return name;
        }
    }
    #[cfg(not(unix))]
    let _ = encoding;
    path.to_string_lossy().replace('\\', "/")
}

fn looks_like_lha(head: &[u8]) -> bool {
    head.len() >= 7
        && head[2] == b'-'
        && head[6] == b'-'
        && head[3..6].iter().all(u8::is_ascii_alphanumeric)
}

enum Backend {
    Folder {
        root: PathBuf,
    },
    Zip {
        archive: Mutex<zip::ZipArchive<File>>,
        indices: Vec<usize>,
        encrypted: bool,
        password: Option<String>,
    },
    Rar {
        path: PathBuf,
        password: Option<String>,
        encrypted: bool,
    },
    SevenZ {
        path: PathBuf,
        password: Option<String>,
        encrypted: bool,
        extracted: Mutex<bool>,
        extract_dir: PathBuf,
    },
    Tar {
        file: Mutex<File>,
        spans: Vec<(u64, u64)>,
        note_spans: Vec<(String, u64, u64)>,
    },
    Pdf {
        pdf: Arc<hayro::hayro_syntax::Pdf>,
        scale: f32,
        sizes: Vec<(u32, u32)>,
    },
    Lha {
        path: PathBuf,
        encoding: Option<&'static Encoding>,
    },
    Epub {
        archive: Mutex<zip::ZipArchive<File>>,
        /// Normalized archive path → zip entry index.
        by_name: HashMap<String, usize>,
        /// Spine-ordered image pages (image comics only; empty for text EPUBs).
        page_indices: Vec<usize>,
        package: Box<EpubPackage>,
        kind: EpubKind,
    },
}

/// Longest-side target in pixels for rendered PDF pages.
const PDF_TARGET_LONG_SIDE: f32 = 2400.0;

const NOTE_EXTENSIONS: &[&str] = &["txt", "nfo", "md"];
const MAX_NOTE_BYTES: u64 = 256 * 1024;
const MAX_NOTES: usize = 8;

/// Non-image entries worth surfacing as book info: `ComicInfo.xml`, small
/// text notes and the archive comment.
#[derive(Default)]
struct NotesIndex {
    comic_info: Option<String>,
    texts: Vec<String>,
    comment: Option<String>,
}

impl NotesIndex {
    fn consider(&mut self, name: &str) {
        let normalized = name.replace('\\', "/");
        if normalized.ends_with('/')
            || normalized
                .split('/')
                .any(|p| p.is_empty() || p.starts_with('.') || p == "__MACOSX")
        {
            return;
        }
        let file = normalized.rsplit('/').next().unwrap_or(&normalized);
        if file.eq_ignore_ascii_case("ComicInfo.xml") && self.comic_info.is_none() {
            self.comic_info = Some(normalized.clone());
            return;
        }
        let ext = Path::new(file)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase());
        if ext.is_some_and(|e| NOTE_EXTENSIONS.contains(&e.as_str())) {
            self.texts.push(normalized);
        }
    }

    fn finish(&mut self) {
        self.texts.sort_by(|a, b| compare_natural(a, b));
        self.texts.truncate(MAX_NOTES);
    }
}

/// Parsed fields of a `ComicInfo.xml` entry (flat tags only).
const COMIC_INFO_TAGS: &[&str] = &[
    "Title",
    "Series",
    "Number",
    "Volume",
    "Summary",
    "Writer",
    "Penciller",
    "Inker",
    "Colorist",
    "Letterer",
    "Artist",
    "Publisher",
    "Genre",
    "Year",
    "LanguageISO",
];

/// Extracts the flat metadata tags kmviewer shows from `ComicInfo.xml`.
pub fn parse_comic_info(xml: &str) -> ComicInfoData {
    let mut data = ComicInfoData::default();
    for tag in COMIC_INFO_TAGS {
        if let Some(value) = xml_tag_text(xml, tag) {
            data.fields.push(((*tag).to_owned(), value));
        }
    }
    if let Some(manga) = xml_tag_text(xml, "Manga") {
        data.right_to_left = match manga.trim() {
            "YesAndRightToLeft" => Some(true),
            "No" => Some(false),
            _ => None,
        };
    }
    data
}

fn xml_tag_text(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    let raw = xml[start..end].trim();
    if raw.is_empty() {
        return None;
    }
    let unescaped = raw
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&");
    Some(unescaped)
}

fn decode_text(bytes: &[u8]) -> String {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    String::from_utf8_lossy(bytes).into_owned()
}

/// Reads `path` fully into memory in chunks, reporting `(read, total)` bytes
/// through `on_progress` (rate-limited; always reports completion).
pub fn read_file_with_progress(
    path: &Path,
    on_progress: &dyn Fn(u64, u64),
) -> Result<Vec<u8>, String> {
    const CHUNK: usize = 1024 * 1024;
    let mut file =
        File::open(path).map_err(|e| format!("Could not open {}: {e}", path.display()))?;
    let total = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut bytes = Vec::with_capacity(total.min(64 * 1024 * 1024) as usize);
    let mut buf = vec![0_u8; CHUNK];
    let mut throttle = ProgressThrottle::new();
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Could not read {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        bytes.extend_from_slice(&buf[..n]);
        let done = bytes.len() as u64;
        if throttle.ready(done, total) {
            on_progress(done, total.max(done));
        }
    }
    Ok(bytes)
}

/// An opened comic book ready to serve pages by index.
pub struct ComicArchive {
    backend: Backend,
    pages: Vec<String>,
    notes: NotesIndex,
    cache_dir: PathBuf,
    format: &'static str,
    encoding: Option<&'static Encoding>,
}

impl ComicArchive {
    /// Opens `path` (a supported archive or a folder of images), storing
    /// extracted pages under `book_cache_dir`. `password` unlocks encrypted
    /// archives.
    pub fn open(
        path: &Path,
        book_cache_dir: PathBuf,
        password: Option<&str>,
        encoding: Option<&'static Encoding>,
    ) -> Result<Self, String> {
        Self::open_with_progress(path, book_cache_dir, password, encoding, &|_| {})
    }

    /// Like [`ComicArchive::open`], reporting reading and indexing progress.
    pub fn open_with_progress(
        path: &Path,
        book_cache_dir: PathBuf,
        password: Option<&str>,
        encoding: Option<&'static Encoding>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        let mut archive = Self::open_inner(path, book_cache_dir, password, encoding, on_progress)?;
        archive.encoding = encoding;
        Ok(archive)
    }

    fn open_inner(
        path: &Path,
        book_cache_dir: PathBuf,
        password: Option<&str>,
        encoding: Option<&'static Encoding>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        if path.is_dir() {
            on_progress(OpenProgress::indeterminate(OpenStage::Index));
            return Self::open_folder(path, book_cache_dir);
        }
        if !path.is_file() {
            return Err(format!("File not found: {}", path.display()));
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        match ext.as_str() {
            "cbz" | "zip" => Self::open_zip(path, book_cache_dir, password, encoding, on_progress),
            "cbr" | "rar" | "r00" => {
                Self::open_rar(path, book_cache_dir, password, encoding, on_progress)
            }
            "cb7" | "7z" => Self::open_7z(path, book_cache_dir, password, on_progress),
            "cbt" | "tar" => Self::open_tar(path, book_cache_dir, encoding, on_progress),
            "lha" | "lzh" => Self::open_lha(path, book_cache_dir, encoding, on_progress),
            "pdf" => Self::open_pdf(path, book_cache_dir, password, on_progress),
            "epub" => Self::open_epub(path, book_cache_dir, password, encoding, on_progress),
            _ => Self::open_by_magic(path, book_cache_dir, password, encoding, on_progress),
        }
    }

    /// The filename encoding id used to decode entry names (`"auto"` by default).
    pub fn encoding_id(&self) -> &'static str {
        match self.encoding {
            None => "auto",
            Some(enc) => ENCODINGS
                .iter()
                .find(|(id, _)| resolve_encoding(id).is_some_and(|e| e == enc))
                .map(|(id, _)| *id)
                .unwrap_or("auto"),
        }
    }

    fn open_by_magic(
        path: &Path,
        cache_dir: PathBuf,
        password: Option<&str>,
        encoding: Option<&'static Encoding>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        let mut head = [0_u8; 8];
        let n = File::open(path)
            .and_then(|mut f| f.read(&mut head))
            .map_err(|e| format!("Could not read {}: {e}", path.display()))?;
        let head = &head[..n];
        if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
            Self::open_zip(path, cache_dir, password, encoding, on_progress)
        } else if head.starts_with(b"Rar!\x1a\x07") {
            Self::open_rar(path, cache_dir, password, encoding, on_progress)
        } else if head.starts_with(b"7z\xbc\xaf\x27\x1c") {
            Self::open_7z(path, cache_dir, password, on_progress)
        } else if head.starts_with(b"%PDF-") {
            Self::open_pdf(path, cache_dir, password, on_progress)
        } else if looks_like_lha(head) {
            Self::open_lha(path, cache_dir, encoding, on_progress)
        } else {
            Self::open_tar(path, cache_dir, encoding, on_progress)
                .map_err(|_| format!("Unsupported comic format: {}", path.display()))
        }
    }

    fn open_folder(path: &Path, cache_dir: PathBuf) -> Result<Self, String> {
        let mut files = Vec::new();
        collect_folder_images(path, path, &mut files)
            .map_err(|e| format!("Could not scan folder {}: {e}", path.display()))?;
        files.sort_by(|a, b| compare_natural(a, b));
        if files.is_empty() {
            return Err(format!("No images found in {}", path.display()));
        }
        let mut notes = NotesIndex::default();
        collect_folder_notes(path, path, &mut notes)
            .map_err(|e| format!("Could not scan folder {}: {e}", path.display()))?;
        notes.finish();
        Ok(Self {
            backend: Backend::Folder {
                root: path.to_path_buf(),
            },
            pages: files,
            notes,
            cache_dir,
            format: "folder",
            encoding: None,
        })
    }

    fn open_zip(
        path: &Path,
        cache_dir: PathBuf,
        password: Option<&str>,
        encoding: Option<&'static Encoding>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        on_progress(OpenProgress::indeterminate(OpenStage::Index));
        let file =
            File::open(path).map_err(|e| format!("Could not open {}: {e}", path.display()))?;
        let mut archive =
            zip::ZipArchive::new(file).map_err(|e| format!("Could not read ZIP archive: {e}"))?;
        let mut entries: Vec<(String, usize)> = Vec::new();
        let mut encrypted = false;
        let mut notes = NotesIndex::default();
        let comment = decode_text(archive.comment()).trim().to_owned();
        if !comment.is_empty() {
            notes.comment = Some(comment);
        }
        for i in 0..archive.len() {
            let Ok(file) = archive.by_index_raw(i) else {
                continue;
            };
            if file.is_dir() {
                continue;
            }
            let name = zip_entry_name(&file, encoding);
            if is_image_entry(&name) {
                encrypted |= file.encrypted();
                entries.push((name, i));
            } else if file.size() <= MAX_NOTE_BYTES {
                notes.consider(&name);
            }
        }
        notes.finish();
        entries.sort_by(|a, b| compare_natural(&a.0, &b.0));
        if entries.is_empty() {
            return Err("No images found in archive".to_owned());
        }
        if encrypted && password.is_none() {
            return Err(password_required());
        }
        let (pages, indices): (Vec<_>, Vec<_>) = entries.into_iter().unzip();
        Ok(Self {
            backend: Backend::Zip {
                archive: Mutex::new(archive),
                indices,
                encrypted,
                password: password.map(str::to_owned),
            },
            pages,
            notes,
            cache_dir,
            format: "cbz",
            encoding: None,
        })
    }

    fn open_rar(
        path: &Path,
        cache_dir: PathBuf,
        password: Option<&str>,
        encoding: Option<&'static Encoding>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        on_progress(OpenProgress::indeterminate(OpenStage::Index));
        let pw = password.map(str::to_owned);
        // Opening a later volume of a multi-part RAR jumps to the first one.
        let mut resolved = path.to_path_buf();
        {
            let probe = unrar::Archive::new(path);
            let first = probe.first_part_option().filter(|p| p.is_file());
            if probe.is_multipart()
                && let Some(first) = first
                && let Ok(listing) = probe.open_for_listing()
                && matches!(listing.volume_info(), unrar::VolumeInfo::Subsequent)
            {
                resolved = first;
            }
        }
        let archive = match &pw {
            Some(pw) => unrar::Archive::with_password(&resolved, pw),
            None => unrar::Archive::new(&resolved),
        };
        let mut listing = archive
            .open_for_listing()
            .map_err(|e| map_rar_error(e, "Could not open RAR archive"))?;
        let mut pages = Vec::new();
        let mut notes = NotesIndex::default();
        let mut encrypted = listing.has_encrypted_headers();
        // A damaged entry or missing volume mid-directory stops the scan but
        // keeps the pages listed so far readable.
        loop {
            let header = match listing.read_header() {
                Ok(Some(h)) => h,
                Ok(None) => break,
                Err(e) if is_password_code(&e) => {
                    return Err(map_rar_error(e, "Could not read RAR directory"));
                }
                Err(_) => break,
            };
            let entry = header.entry();
            if !entry.is_directory() {
                let name = rar_entry_name(&entry.filename, encoding);
                if is_image_entry(&name) {
                    encrypted |= entry.is_encrypted();
                    pages.push(name);
                } else if entry.unpacked_size <= MAX_NOTE_BYTES {
                    notes.consider(&name);
                }
            }
            listing = match header.skip() {
                Ok(next) => next,
                Err(_) => break,
            };
        }
        notes.finish();
        pages.sort_by(|a, b| compare_natural(a, b));
        if pages.is_empty() {
            return Err("No images found in RAR archive".to_owned());
        }
        Ok(Self {
            backend: Backend::Rar {
                path: resolved,
                password: pw,
                encrypted,
            },
            pages,
            notes,
            cache_dir,
            format: "cbr",
            encoding: None,
        })
    }

    fn open_lha(
        path: &Path,
        cache_dir: PathBuf,
        encoding: Option<&'static Encoding>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        on_progress(OpenProgress::indeterminate(OpenStage::Index));
        let mut reader =
            delharc::parse_file(path).map_err(|e| format!("Could not open LHA archive: {e}"))?;
        let mut pages = Vec::new();
        let mut notes = NotesIndex::default();
        loop {
            let header = reader.header();
            if !header.is_directory() {
                let path_buf = header.parse_pathname();
                let name = rar_entry_name(&path_buf, encoding);
                if is_image_entry(&name) {
                    pages.push(name);
                } else if header.original_size <= MAX_NOTE_BYTES {
                    notes.consider(&name);
                }
            }
            match reader.next_file() {
                Ok(true) => continue,
                Ok(false) => break,
                Err(_) if !pages.is_empty() => break,
                Err(e) => return Err(format!("Could not scan LHA archive: {e}")),
            }
        }
        notes.finish();
        pages.sort_by(|a, b| compare_natural(a, b));
        if pages.is_empty() {
            return Err("No images found in LHA archive".to_owned());
        }
        Ok(Self {
            backend: Backend::Lha {
                path: path.to_path_buf(),
                encoding,
            },
            pages,
            notes,
            cache_dir,
            format: "lha",
            encoding: None,
        })
    }

    fn open_7z(
        path: &Path,
        cache_dir: PathBuf,
        password: Option<&str>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        on_progress(OpenProgress::indeterminate(OpenStage::Index));
        let reader = sevenz_rust2::ArchiveReader::open(path, sevenz_password(password))
            .map_err(|e| map_7z_error(e, "Could not open 7z archive"))?;
        let mut notes = NotesIndex::default();
        let mut pages: Vec<String> = Vec::new();
        let archive_ref = reader.archive();
        let encrypted = (0..archive_ref.files.len()).any(|i| archive_ref.is_file_encrypted(i));
        for f in &archive_ref.files {
            if f.is_directory() || !f.has_stream() {
                continue;
            }
            let name = f.name().replace('\\', "/");
            if is_image_entry(&name) {
                pages.push(name);
            } else if f.size() <= MAX_NOTE_BYTES {
                notes.consider(&name);
            }
        }
        notes.finish();
        pages.sort_by(|a, b| compare_natural(a, b));
        if pages.is_empty() {
            return Err("No images found in 7z archive".to_owned());
        }
        let extract_dir = cache_dir.join("7z");
        Ok(Self {
            backend: Backend::SevenZ {
                path: path.to_path_buf(),
                password: password.map(str::to_owned),
                encrypted,
                extracted: Mutex::new(extract_dir.join(".done").exists()),
                extract_dir,
            },
            pages,
            notes,
            cache_dir,
            format: "cb7",
            encoding: None,
        })
    }

    fn open_tar(
        path: &Path,
        cache_dir: PathBuf,
        encoding: Option<&'static Encoding>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        on_progress(OpenProgress::indeterminate(OpenStage::Index));
        let mut file =
            File::open(path).map_err(|e| format!("Could not open {}: {e}", path.display()))?;
        let file_size = file.metadata().map(|m| m.len()).unwrap_or(0);
        let mut throttle = ProgressThrottle::new();
        let mut entries: Vec<(String, u64, u64)> = Vec::new();
        let mut note_spans: Vec<(String, u64, u64)> = Vec::new();
        let mut notes = NotesIndex::default();
        {
            let mut archive = tar::Archive::new(&mut file);
            let iter = archive
                .entries()
                .map_err(|e| format!("Could not read TAR archive: {e}"))?;
            for entry in iter {
                let Ok(entry) = entry else { continue };
                if !entry.header().entry_type().is_file() {
                    continue;
                }
                let name = decode_name(&entry.path_bytes(), encoding).unwrap_or_else(|| {
                    entry
                        .path()
                        .map(|p| p.to_string_lossy().replace('\\', "/"))
                        .unwrap_or_default()
                });
                let size = entry.header().size().unwrap_or(0);
                let offset = entry.raw_file_position();
                if throttle.ready(offset, file_size) {
                    on_progress(OpenProgress::bytes(OpenStage::Index, offset, file_size));
                }
                if is_image_entry(&name) {
                    entries.push((name, offset, size));
                } else if size <= MAX_NOTE_BYTES {
                    let before = notes.texts.len();
                    let had_info = notes.comic_info.is_some();
                    notes.consider(&name);
                    if notes.texts.len() != before || (!had_info && notes.comic_info.is_some()) {
                        note_spans.push((name, offset, size));
                    }
                }
            }
        }
        notes.finish();
        note_spans.retain(|(n, _, _)| {
            notes.texts.iter().any(|t| t == n) || notes.comic_info.as_deref() == Some(n.as_str())
        });
        entries.sort_by(|a, b| compare_natural(&a.0, &b.0));
        if entries.is_empty() {
            return Err("No images found in TAR archive".to_owned());
        }
        let mut pages = Vec::with_capacity(entries.len());
        let mut spans = Vec::with_capacity(entries.len());
        for (name, offset, size) in entries {
            pages.push(name);
            spans.push((offset, size));
        }
        Ok(Self {
            backend: Backend::Tar {
                file: Mutex::new(file),
                spans,
                note_spans,
            },
            pages,
            notes,
            cache_dir,
            format: "cbt",
            encoding: None,
        })
    }

    fn open_pdf(
        path: &Path,
        cache_dir: PathBuf,
        password: Option<&str>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        use hayro::hayro_syntax::{DecryptionError, LoadPdfError, Pdf};
        let bytes = read_file_with_progress(path, &|done, total| {
            on_progress(OpenProgress::bytes(OpenStage::Read, done, total));
        })?;
        let pdf = Pdf::new_with_password(bytes, password.unwrap_or("")).map_err(|e| match e {
            LoadPdfError::Decryption(DecryptionError::PasswordProtected) => {
                if password.is_none() {
                    password_required()
                } else {
                    invalid_password()
                }
            }
            other => format!("Could not read PDF: {other}"),
        })?;
        let count = pdf.pages().len();
        if count == 0 {
            return Err("No pages found in PDF".to_owned());
        }
        let mut longest = 0.0_f32;
        let dims: Vec<(f32, f32)> = pdf
            .pages()
            .iter()
            .map(|p| {
                let (w, h) = p.render_dimensions();
                longest = longest.max(w).max(h);
                (w.max(1.0), h.max(1.0))
            })
            .collect();
        let scale = if longest > 0.0 {
            (PDF_TARGET_LONG_SIDE / longest).clamp(1.0, 4.0)
        } else {
            2.0
        };
        let sizes: Vec<(u32, u32)> = dims
            .iter()
            .map(|&(w, h)| {
                (
                    ((w * scale).round() as u32).max(1),
                    ((h * scale).round() as u32).max(1),
                )
            })
            .collect();
        let pages = (1..=count).map(|i| format!("page-{i:05}.png")).collect();
        Ok(Self {
            backend: Backend::Pdf {
                pdf: Arc::new(pdf),
                scale,
                sizes,
            },
            pages,
            notes: NotesIndex::default(),
            cache_dir,
            format: "pdf",
            encoding: None,
        })
    }

    /// The already-parsed PDF document, shared with the GPU renderer so
    /// opening a PDF reads and parses the file only once.
    pub fn pdf_shared(&self) -> Option<Arc<hayro::hayro_syntax::Pdf>> {
        match &self.backend {
            Backend::Pdf { pdf, .. } => Some(pdf.clone()),
            _ => None,
        }
    }

    /// Page sizes known up front without extracting pages (PDF only).
    pub fn known_sizes(&self) -> Option<&[(u32, u32)]> {
        match &self.backend {
            Backend::Pdf { sizes, .. } => Some(sizes),
            _ => None,
        }
    }

    /// Cover image already present in the book cache from an earlier read
    /// (EPUB cover or extracted first page), checked without archive I/O.
    pub fn cached_cover_path(&self) -> Option<PathBuf> {
        if let Some((pkg, _)) = self.epub() {
            let ext = pkg
                .cover
                .as_deref()
                .and_then(|c| Path::new(c).extension())
                .and_then(|e| e.to_str())?
                .to_ascii_lowercase();
            let dest = self.cache_dir.join(format!("cover.{ext}"));
            return dest.is_file().then_some(dest);
        }
        let ext = extension_of(self.pages.first()?);
        let dest = self.cache_dir.join(format!("page-00000.{ext}"));
        dest.is_file().then_some(dest)
    }

    /// Embedded text lines of PDF page `index` (`None` for non-PDF sources).
    pub fn pdf_page_text(&self, index: usize) -> Option<Vec<TextBlock>> {
        match &self.backend {
            Backend::Pdf { pdf, .. } => Some(pdf_text::extract_page_text(pdf, index)),
            _ => None,
        }
    }

    pub fn format(&self) -> &'static str {
        self.format
    }

    /// EPUB package and classification when the source is an EPUB.
    pub fn epub(&self) -> Option<(&EpubPackage, &EpubKind)> {
        match &self.backend {
            Backend::Epub { package, kind, .. } => Some((package, kind)),
            _ => None,
        }
    }

    /// Whether this book renders natively through `mareader-epub` (text or rich fixed-layout EPUB).
    pub fn is_epub_reader(&self) -> bool {
        matches!(
            self.epub(),
            Some((_, EpubKind::Reflowable | EpubKind::FixedLayout))
        )
    }

    /// Reads an EPUB archive entry by normalized path, with its MIME type.
    pub fn epub_entry(&self, path: &str) -> Option<(Vec<u8>, String)> {
        let Backend::Epub {
            archive,
            by_name,
            package,
            ..
        } = &self.backend
        else {
            return None;
        };
        let normalized = epub::normalize_path(path)?;
        let &index = by_name.get(&normalized)?;
        let mut guard = archive.lock().unwrap_or_else(|e| e.into_inner());
        let mut file = guard.by_index(index).ok()?;
        let mut buf = Vec::with_capacity(file.size() as usize);
        file.read_to_end(&mut buf).ok()?;
        let mime = package
            .manifest
            .values()
            .find(|m| m.path == normalized)
            .map(|m| m.media_type.clone())
            .filter(|m| !m.is_empty())
            .unwrap_or_else(|| mime_for_path(&normalized).to_owned());
        Some((buf, mime))
    }

    fn open_epub(
        path: &Path,
        cache_dir: PathBuf,
        password: Option<&str>,
        encoding: Option<&'static Encoding>,
        on_progress: &dyn Fn(OpenProgress),
    ) -> Result<Self, String> {
        on_progress(OpenProgress::indeterminate(OpenStage::Index));
        let file =
            File::open(path).map_err(|e| format!("Could not open {}: {e}", path.display()))?;
        let mut archive =
            zip::ZipArchive::new(file).map_err(|e| format!("Could not read EPUB: {e}"))?;
        let mut by_name: HashMap<String, usize> = HashMap::new();
        for i in 0..archive.len() {
            let Ok(entry) = archive.by_index_raw(i) else {
                continue;
            };
            if entry.is_dir() {
                continue;
            }
            if let Some(normalized) = epub::normalize_path(&zip_entry_name(&entry, encoding)) {
                by_name.entry(normalized).or_insert(i);
            }
        }
        let read_index = |archive: &mut zip::ZipArchive<File>, i: usize| -> Option<Vec<u8>> {
            let mut entry = archive.by_index(i).ok()?;
            let mut buf = Vec::with_capacity(entry.size() as usize);
            entry.read_to_end(&mut buf).ok()?;
            Some(buf)
        };
        let mut read = |name: &str| read_index(&mut archive, *by_name.get(name)?);
        let package = epub::parse(&mut read)?;
        let kind = epub::classify(&package, &mut read, &|p| {
            by_name.contains_key(p) && is_image_entry(p)
        });
        let pages: Vec<String> = match &kind {
            EpubKind::ImageComic { pages } => pages.clone(),
            EpubKind::FixedLayout | EpubKind::Reflowable => Vec::new(),
        };
        let page_indices = pages
            .iter()
            .filter_map(|p| by_name.get(p).copied())
            .collect();
        let _ = password;
        Ok(Self {
            backend: Backend::Epub {
                archive: Mutex::new(archive),
                by_name,
                page_indices,
                package: Box::new(package),
                kind,
            },
            pages,
            notes: NotesIndex::default(),
            cache_dir,
            format: "epub",
            encoding: None,
        })
    }

    /// Verifies access to an encrypted archive by decrypting its first page
    /// straight from the archive, so stale cached pages never let a missing
    /// or wrong password through.
    pub fn validate_access(&self) -> Result<(), String> {
        let Some(first) = self.pages.first() else {
            return Ok(());
        };
        match &self.backend {
            Backend::Folder { .. }
            | Backend::Tar { .. }
            | Backend::Pdf { .. }
            | Backend::Lha { .. }
            | Backend::Epub { .. } => Ok(()),
            Backend::Zip {
                encrypted,
                password,
                ..
            }
            | Backend::Rar {
                encrypted,
                password,
                ..
            } => {
                if !*encrypted {
                    return Ok(());
                }
                if password.is_none() {
                    return Err(password_required());
                }
                self.read_entry_bytes(0, first).map(|_| ())
            }
            Backend::SevenZ {
                path,
                password,
                encrypted,
                ..
            } => {
                if !*encrypted {
                    return Ok(());
                }
                if password.is_none() {
                    return Err(password_required());
                }
                let mut reader =
                    sevenz_rust2::ArchiveReader::open(path, sevenz_password(password.as_deref()))
                        .map_err(|e| map_7z_error(e, "Could not open 7z archive"))?;
                let mut sink = Vec::new();
                reader
                    .for_each_entries(|entry, reader| {
                        if !entry.is_directory() && entry.name().replace('\\', "/") == *first {
                            reader.read_to_end(&mut sink)?;
                            return Ok(false);
                        }
                        Ok(true)
                    })
                    .map_err(|e| map_7z_error(e, "Could not decrypt 7z archive"))?;
                Ok(())
            }
        }
    }

    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    pub fn page_name(&self, index: usize) -> Option<&str> {
        self.pages.get(index).map(String::as_str)
    }

    /// Extracts page `index` into the book cache if needed and returns its
    /// local path and header-probed pixel dimensions.
    pub fn extract_page(&self, index: usize) -> Result<ExtractedPage, String> {
        let name = self
            .pages
            .get(index)
            .ok_or_else(|| format!("Page {} is out of range", index + 1))?;
        let ext = extension_of(name);
        let dest = self.cache_dir.join(format!("page-{index:05}.{ext}"));
        if dest.is_file() {
            let (width, height) = probe_file(&dest);
            return Ok(ExtractedPage {
                path: dest,
                width,
                height,
            });
        }
        if let Backend::Folder { root } = &self.backend {
            let src = root.join(name);
            let (width, height) = probe_file(&src);
            return Ok(ExtractedPage {
                path: src,
                width,
                height,
            });
        }
        if let Backend::SevenZ {
            path,
            password,
            extracted,
            extract_dir,
            ..
        } = &self.backend
        {
            return self.extract_7z_page(
                path,
                password.as_deref(),
                extracted,
                extract_dir,
                index,
                name,
            );
        }
        if let Backend::Pdf { pdf, scale, sizes } = &self.backend {
            return self.render_pdf_page(pdf, *scale, sizes, index, &dest);
        }

        let bytes = self.read_entry_bytes(index, name)?;
        let (width, height) = imagesize::blob_size(&bytes)
            .map(|d| (d.width as u32, d.height as u32))
            .unwrap_or((0, 0));
        write_atomic(&dest, &bytes)?;
        Ok(ExtractedPage {
            path: dest,
            width,
            height,
        })
    }

    fn read_entry_bytes(&self, index: usize, name: &str) -> Result<Vec<u8>, String> {
        match &self.backend {
            Backend::Zip {
                archive,
                indices,
                password,
                ..
            } => {
                let mut guard = archive.lock().unwrap_or_else(|e| e.into_inner());
                let raw = guard
                    .by_index_raw(indices[index])
                    .map_err(|e| map_zip_error(e, &format!("Could not read page {}", index + 1)))?;
                let entry_encrypted = raw.encrypted();
                drop(raw);
                let mut file = if entry_encrypted {
                    let pw = password.as_deref().ok_or_else(password_required)?;
                    guard
                        .by_index_decrypt(indices[index], pw.as_bytes())
                        .map_err(|e| {
                            map_zip_error(e, &format!("Could not decrypt page {}", index + 1))
                        })?
                } else {
                    guard.by_index(indices[index]).map_err(|e| {
                        map_zip_error(e, &format!("Could not read page {}", index + 1))
                    })?
                };
                let mut buf = Vec::with_capacity(file.size() as usize);
                file.read_to_end(&mut buf).map_err(|e| {
                    if entry_encrypted {
                        format!(
                            "{}: Could not decompress page {}: {e}",
                            ERR_INVALID_PASSWORD,
                            index + 1
                        )
                    } else {
                        format!("Could not decompress page {}: {e}", index + 1)
                    }
                })?;
                Ok(buf)
            }
            Backend::Epub {
                archive,
                page_indices,
                ..
            } => {
                let mut guard = archive.lock().unwrap_or_else(|e| e.into_inner());
                let mut file = guard
                    .by_index(page_indices[index])
                    .map_err(|e| map_zip_error(e, &format!("Could not read page {}", index + 1)))?;
                let mut buf = Vec::with_capacity(file.size() as usize);
                file.read_to_end(&mut buf)
                    .map_err(|e| format!("Could not decompress page {}: {e}", index + 1))?;
                Ok(buf)
            }
            Backend::Rar { path, password, .. } => {
                read_rar_entry(path, password.as_deref(), self.encoding, name)
            }
            Backend::Lha { path, encoding } => read_lha_entry(path, *encoding, name),
            Backend::Tar { file, spans, .. } => {
                let (offset, size) = spans[index];
                let mut guard = file.lock().unwrap_or_else(|e| e.into_inner());
                guard
                    .seek(SeekFrom::Start(offset))
                    .map_err(|e| format!("Could not seek TAR: {e}"))?;
                let mut buf = vec![0_u8; size as usize];
                guard
                    .read_exact(&mut buf)
                    .map_err(|e| format!("Could not read TAR page {}: {e}", index + 1))?;
                Ok(buf)
            }
            Backend::Folder { .. } | Backend::SevenZ { .. } | Backend::Pdf { .. } => {
                Err("Unexpected backend for byte read".to_owned())
            }
        }
    }

    /// Reads `ComicInfo.xml` (if present) and small text notes / archive
    /// comment for the info panel. Best effort: unreadable entries are skipped.
    pub fn read_notes(&self) -> (Option<ComicInfoData>, Vec<(String, String)>) {
        if let Backend::Epub { package, .. } = &self.backend {
            return (
                Some(epub_metadata_info(&package.metadata, package.rtl)),
                Vec::new(),
            );
        }
        let info = self
            .notes
            .comic_info
            .as_deref()
            .and_then(|name| self.read_extra_bytes(name).ok())
            .map(|bytes| parse_comic_info(&decode_text(&bytes)))
            .filter(|d| !d.fields.is_empty() || d.right_to_left.is_some());
        let mut out = Vec::new();
        if let Some(comment) = &self.notes.comment {
            out.push(("Archive comment".to_owned(), comment.clone()));
        }
        for name in &self.notes.texts {
            if let Ok(bytes) = self.read_extra_bytes(name) {
                let text = decode_text(&bytes).trim().to_owned();
                if !text.is_empty() {
                    let short = name.rsplit('/').next().unwrap_or(name).to_owned();
                    out.push((short, text));
                }
            }
        }
        (info, out)
    }

    fn render_pdf_page(
        &self,
        pdf: &hayro::hayro_syntax::Pdf,
        scale: f32,
        sizes: &[(u32, u32)],
        index: usize,
        dest: &Path,
    ) -> Result<ExtractedPage, String> {
        use hayro::hayro_interpret::InterpreterSettings;
        use hayro::vello_cpu::color::palette::css::WHITE;
        let page = pdf
            .pages()
            .get(index)
            .ok_or_else(|| format!("Page {} is out of range", index + 1))?;
        let pixmap = hayro::render(
            page,
            &hayro::RenderCache::new(),
            &InterpreterSettings::default(),
            &hayro::RenderSettings::default(),
            &hayro::PixmapSettings {
                x_scale: scale,
                y_scale: scale,
                bg_color: WHITE,
            },
        );
        let (width, height) = sizes.get(index).copied().unwrap_or((0, 0));
        let png = pixmap
            .into_png()
            .map_err(|e| format!("Could not encode PDF page {}: {e}", index + 1))?;
        write_atomic(dest, &png)?;
        Ok(ExtractedPage {
            path: dest.to_path_buf(),
            width,
            height,
        })
    }

    fn read_extra_bytes(&self, target: &str) -> Result<Vec<u8>, String> {
        match &self.backend {
            Backend::Folder { root } => {
                fs::read(root.join(target)).map_err(|e| format!("Could not read {target}: {e}"))
            }
            Backend::Zip {
                archive, password, ..
            } => {
                let mut guard = archive.lock().unwrap_or_else(|e| e.into_inner());
                let mut found = None;
                for i in 0..guard.len() {
                    let Ok(raw) = guard.by_index_raw(i) else {
                        continue;
                    };
                    if zip_entry_name(&raw, self.encoding) == target {
                        found = Some((i, raw.encrypted()));
                        break;
                    }
                }
                let (i, encrypted) = found.ok_or_else(|| format!("{target} not found"))?;
                let file = if encrypted {
                    let pw = password.as_deref().ok_or_else(password_required)?;
                    guard
                        .by_index_decrypt(i, pw.as_bytes())
                        .map_err(|e| map_zip_error(e, "Could not decrypt note"))?
                } else {
                    guard
                        .by_index(i)
                        .map_err(|e| map_zip_error(e, "Could not read note"))?
                };
                let mut buf = Vec::new();
                file.take(MAX_NOTE_BYTES)
                    .read_to_end(&mut buf)
                    .map_err(|e| format!("Could not read note: {e}"))?;
                Ok(buf)
            }
            Backend::Epub {
                archive, by_name, ..
            } => {
                let normalized =
                    epub::normalize_path(target).ok_or_else(|| format!("{target} not found"))?;
                let &i = by_name
                    .get(&normalized)
                    .ok_or_else(|| format!("{target} not found"))?;
                let mut guard = archive.lock().unwrap_or_else(|e| e.into_inner());
                let file = guard
                    .by_index(i)
                    .map_err(|e| map_zip_error(e, "Could not read note"))?;
                let mut buf = Vec::new();
                file.take(MAX_NOTE_BYTES)
                    .read_to_end(&mut buf)
                    .map_err(|e| format!("Could not read note: {e}"))?;
                Ok(buf)
            }
            Backend::Rar { path, password, .. } => {
                read_rar_entry(path, password.as_deref(), self.encoding, target)
            }
            Backend::SevenZ { path, password, .. } => {
                let mut reader =
                    sevenz_rust2::ArchiveReader::open(path, sevenz_password(password.as_deref()))
                        .map_err(|e| map_7z_error(e, "Could not open 7z archive"))?;
                let mut out = Vec::new();
                reader
                    .for_each_entries(|entry, reader| {
                        if !entry.is_directory() && entry.name().replace('\\', "/") == target {
                            reader.take(MAX_NOTE_BYTES).read_to_end(&mut out)?;
                            return Ok(false);
                        }
                        Ok(true)
                    })
                    .map_err(|e| map_7z_error(e, "Could not read note"))?;
                Ok(out)
            }
            Backend::Tar {
                file, note_spans, ..
            } => {
                let &(_, offset, size) = note_spans
                    .iter()
                    .find(|(n, _, _)| n == target)
                    .ok_or_else(|| format!("{target} not found"))?;
                let mut guard = file.lock().unwrap_or_else(|e| e.into_inner());
                guard
                    .seek(SeekFrom::Start(offset))
                    .map_err(|e| format!("Could not seek TAR: {e}"))?;
                let mut buf = vec![0_u8; size.min(MAX_NOTE_BYTES) as usize];
                guard
                    .read_exact(&mut buf)
                    .map_err(|e| format!("Could not read TAR note: {e}"))?;
                Ok(buf)
            }
            Backend::Pdf { .. } => Err(format!("{target} not found")),
            Backend::Lha { path, encoding } => read_lha_entry(path, *encoding, target),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn extract_7z_page(
        &self,
        path: &Path,
        password: Option<&str>,
        extracted: &Mutex<bool>,
        extract_dir: &Path,
        index: usize,
        name: &str,
    ) -> Result<ExtractedPage, String> {
        let mut done = extracted.lock().unwrap_or_else(|e| e.into_inner());
        let by_index = extract_dir.join(format!("page-{index:05}.{}", extension_of(name)));
        if !*done {
            // Solid 7z archives decompress sequentially: unpack every image once
            // into the cache so random page access afterwards is instant.
            fs::create_dir_all(extract_dir)
                .map_err(|e| format!("Could not create 7z cache: {e}"))?;
            let wanted: HashMap<String, usize> = self
                .pages
                .iter()
                .enumerate()
                .map(|(i, n)| (n.clone(), i))
                .collect();
            let mut reader = sevenz_rust2::ArchiveReader::open(path, sevenz_password(password))
                .map_err(|e| map_7z_error(e, "Could not open 7z archive"))?;
            reader
                .for_each_entries(|entry, reader| {
                    if entry.is_directory() || !entry.has_stream() {
                        return Ok(true);
                    }
                    let entry_name = entry.name().replace('\\', "/");
                    let Some(&page_index) = wanted.get(&entry_name) else {
                        return Ok(true);
                    };
                    let out = extract_dir.join(format!(
                        "page-{page_index:05}.{}",
                        extension_of(&entry_name)
                    ));
                    let mut bytes = Vec::with_capacity(entry.size() as usize);
                    reader.read_to_end(&mut bytes)?;
                    fs::write(&out, &bytes)?;
                    Ok(true)
                })
                .map_err(|e| map_7z_error(e, "Could not extract 7z archive"))?;
            let _ = fs::write(extract_dir.join(".done"), b"");
            *done = true;
        }
        if !by_index.is_file() {
            return Err(format!("Page {} missing from 7z archive", index + 1));
        }
        let dest = self
            .cache_dir
            .join(format!("page-{index:05}.{}", extension_of(name)));
        if !dest.is_file() {
            fs::hard_link(&by_index, &dest)
                .or_else(|_| fs::copy(&by_index, &dest).map(|_| ()))
                .map_err(|e| format!("Could not link cached page: {e}"))?;
        }
        let (width, height) = probe_file(&dest);
        Ok(ExtractedPage {
            path: dest,
            width,
            height,
        })
    }
}

fn collect_folder_images(root: &Path, dir: &Path, out: &mut Vec<String>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.starts_with('.') || name_str == "__MACOSX" {
            continue;
        }
        let path = entry.path();
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            collect_folder_images(root, &path, out)?;
        } else if file_type.is_file() {
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            if is_image_entry(&rel) {
                out.push(rel);
            }
        }
    }
    Ok(())
}

fn collect_folder_notes(root: &Path, dir: &Path, notes: &mut NotesIndex) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.starts_with('.') || name_str == "__MACOSX" {
            continue;
        }
        let path = entry.path();
        let file_type = entry.file_type()?;
        if file_type.is_dir() {
            collect_folder_notes(root, &path, notes)?;
        } else if file_type.is_file()
            && entry.metadata().map(|m| m.len()).unwrap_or(0) <= MAX_NOTE_BYTES
        {
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            notes.consider(&rel);
        }
    }
    Ok(())
}

fn is_password_code(err: &unrar::error::UnrarError) -> bool {
    matches!(
        err.code,
        unrar::error::Code::MissingPassword | unrar::error::Code::BadPassword
    )
}

fn read_lha_entry(
    path: &Path,
    encoding: Option<&'static Encoding>,
    target: &str,
) -> Result<Vec<u8>, String> {
    let mut reader =
        delharc::parse_file(path).map_err(|e| format!("Could not open LHA archive: {e}"))?;
    loop {
        let name = rar_entry_name(&reader.header().parse_pathname(), encoding);
        if !reader.header().is_directory() && name == target {
            let mut buf =
                Vec::with_capacity(reader.header().original_size.min(64 * 1024 * 1024) as usize);
            reader
                .read_to_end(&mut buf)
                .map_err(|e| format!("Could not decompress LHA entry: {e}"))?;
            return Ok(buf);
        }
        match reader.next_file() {
            Ok(true) => continue,
            Ok(false) => break,
            Err(e) => return Err(format!("Could not scan LHA archive: {e}")),
        }
    }
    Err(format!("Entry {target} not found in LHA archive"))
}

fn read_rar_entry(
    path: &Path,
    password: Option<&str>,
    encoding: Option<&'static Encoding>,
    target: &str,
) -> Result<Vec<u8>, String> {
    let pw = password.map(str::to_owned);
    let archive = match &pw {
        Some(pw) => unrar::Archive::with_password(path, pw),
        None => unrar::Archive::new(path),
    };
    let mut archive = archive
        .open_for_processing()
        .map_err(|e| map_rar_error(e, "Could not open RAR archive"))?;
    while let Some(header) = archive
        .read_header()
        .map_err(|e| map_rar_error(e, "Could not read RAR entry"))?
    {
        let entry = header.entry();
        if entry.is_directory() {
            archive = header
                .skip()
                .map_err(|e| map_rar_error(e, "Could not skip RAR entry"))?;
            continue;
        }
        let name = rar_entry_name(&entry.filename, encoding);
        if name == target {
            let (bytes, _) = header
                .read()
                .map_err(|e| map_rar_error(e, "Could not decompress RAR page"))?;
            return Ok(bytes);
        }
        archive = header
            .skip()
            .map_err(|e| map_rar_error(e, "Could not skip RAR entry"))?;
    }
    Err(format!("Page {target} not found in RAR archive"))
}

fn probe_file(path: &Path) -> (u32, u32) {
    imagesize::size(path)
        .map(|d| (d.width as u32, d.height as u32))
        .unwrap_or((0, 0))
}

fn write_atomic(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create cache dir: {e}"))?;
    }
    let tmp = dest.with_extension(format!("tmp-{}", std::process::id()));
    {
        let mut f = File::create(&tmp).map_err(|e| format!("Could not write cache: {e}"))?;
        f.write_all(bytes)
            .map_err(|e| format!("Could not write cache: {e}"))?;
    }
    if fs::rename(&tmp, dest).is_err() && !dest.is_file() {
        let _ = fs::remove_file(&tmp);
        return Err("Could not store cached page".to_owned());
    }
    Ok(())
}

/// Removes least-recently-modified book cache folders until total size fits
/// `max_bytes`. `keep` (the book being opened) is never removed.
pub fn prune_cache(books_root: &Path, max_bytes: u64, keep: &Path) {
    let Ok(entries) = fs::read_dir(books_root) else {
        return;
    };
    let mut folders: Vec<(PathBuf, u64, SystemTimeOrZero)> = Vec::new();
    let mut total = 0_u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() || path == keep {
            continue;
        }
        let size = dir_size(&path);
        let mtime = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .map(SystemTimeOrZero)
            .unwrap_or(SystemTimeOrZero(std::time::UNIX_EPOCH));
        total += size;
        folders.push((path, size, mtime));
    }
    if total <= max_bytes {
        return;
    }
    folders.sort_by_key(|f| f.2);
    for (path, size, _) in folders {
        if total <= max_bytes {
            break;
        }
        if fs::remove_dir_all(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct SystemTimeOrZero(std::time::SystemTime);

fn dir_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    entries
        .flatten()
        .map(|e| {
            let p = e.path();
            if p.is_dir() {
                dir_size(&p)
            } else {
                e.metadata().map(|m| m.len()).unwrap_or(0)
            }
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    // A 3×2 PNG.
    const TINY_PNG: &[u8] = &[
        0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, b'I', b'H', b'D',
        b'R', 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x02, 0x08, 0x02, 0x00, 0x00, 0x00, 0x12,
        0x16, 0xf1, 0x4a, 0x00, 0x00, 0x00, 0x13, b'I', b'D', b'A', b'T', 0x78, 0x9c, 0x63, 0xf8,
        0xcf, 0xc0, 0xf0, 0x9f, 0x81, 0x81, 0x81, 0x81, 0x81, 0x89, 0x01, 0x00, 0x1d, 0x7c, 0x02,
        0x81, 0x42, 0xb8, 0x6c, 0x3a, 0x00, 0x00, 0x00, 0x00, b'I', b'E', b'N', b'D', 0xae, 0x42,
        0x60, 0x82,
    ];

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kmviewer-test-{label}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn filters_non_images_and_junk() {
        assert!(is_image_entry("ch1/001.jpg"));
        assert!(is_image_entry("art/cover.WEBP"));
        assert!(!is_image_entry("__MACOSX/001.jpg"));
        assert!(!is_image_entry("ch1/._001.jpg"));
        assert!(!is_image_entry("ch1/.DS_Store"));
        assert!(!is_image_entry("ComicInfo.xml"));
        assert!(!is_image_entry("folder/"));
    }

    #[test]
    fn reads_zip_in_natural_order_and_probes_size() {
        let dir = temp_dir("zip");
        let cbz = dir.join("sample.cbz");
        {
            let file = File::create(&cbz).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            for name in [
                "p10.png",
                "p2.png",
                "__MACOSX/p1.png",
                "ComicInfo.xml",
                "p1.png",
            ] {
                writer.start_file(name, opts).unwrap();
                writer.write_all(TINY_PNG).unwrap();
            }
            writer.finish().unwrap();
        }
        let cache = dir.join("cache");
        let archive = ComicArchive::open(&cbz, cache, None, None).unwrap();
        assert_eq!(archive.format(), "cbz");
        assert_eq!(archive.page_count(), 3);
        assert_eq!(archive.page_name(0), Some("p1.png"));
        assert_eq!(archive.page_name(1), Some("p2.png"));
        assert_eq!(archive.page_name(2), Some("p10.png"));
        let page = archive.extract_page(1).unwrap();
        assert_eq!((page.width, page.height), (3, 2));
        assert!(page.path.is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_tar_and_folder() {
        let dir = temp_dir("tar");
        let folder = dir.join("chapter");
        fs::create_dir_all(folder.join("sub")).unwrap();
        fs::write(folder.join("2.png"), TINY_PNG).unwrap();
        fs::write(folder.join("10.png"), TINY_PNG).unwrap();
        fs::write(folder.join("notes.txt"), b"ignore").unwrap();

        let from_folder = ComicArchive::open(&folder, dir.join("cache-f"), None, None).unwrap();
        assert_eq!(from_folder.page_count(), 2);
        assert_eq!(from_folder.page_name(0), Some("2.png"));
        let page = from_folder.extract_page(0).unwrap();
        assert_eq!((page.width, page.height), (3, 2));

        let cbt = dir.join("chapter.cbt");
        {
            let file = File::create(&cbt).unwrap();
            let mut builder = tar::Builder::new(file);
            builder
                .append_path_with_name(folder.join("10.png"), "10.png")
                .unwrap();
            builder
                .append_path_with_name(folder.join("2.png"), "2.png")
                .unwrap();
            builder.finish().unwrap();
        }
        let from_tar = ComicArchive::open(&cbt, dir.join("cache-t"), None, None).unwrap();
        assert_eq!(from_tar.page_count(), 2);
        assert_eq!(from_tar.page_name(0), Some("2.png"));
        let page = from_tar.extract_page(1).unwrap();
        assert_eq!((page.width, page.height), (3, 2));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_comic_info_and_text_notes() {
        let xml = "<ComicInfo><Title>Sample &amp; Co</Title><Writer>Jane</Writer><Manga>No</Manga><Empty></Empty></ComicInfo>";
        let info = parse_comic_info(xml);
        assert_eq!(info.right_to_left, Some(false));
        assert_eq!(
            info.fields,
            vec![
                ("Title".to_owned(), "Sample & Co".to_owned()),
                ("Writer".to_owned(), "Jane".to_owned())
            ]
        );

        let dir = temp_dir("notes");
        let cbz = dir.join("notes.cbz");
        {
            let file = File::create(&cbz).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            writer.set_comment("Release v1").unwrap();
            let opts = zip::write::SimpleFileOptions::default();
            writer.start_file("p1.png", opts).unwrap();
            writer.write_all(TINY_PNG).unwrap();
            writer.start_file("ComicInfo.xml", opts).unwrap();
            writer.write_all(xml.as_bytes()).unwrap();
            writer.start_file("notes.txt", opts).unwrap();
            writer.write_all(b"Translated by team").unwrap();
            writer.finish().unwrap();
        }
        let archive = ComicArchive::open(&cbz, dir.join("cache"), None, None).unwrap();
        let (info, notes) = archive.read_notes();
        assert_eq!(info.unwrap().right_to_left, Some(false));
        assert_eq!(
            notes,
            vec![
                ("Archive comment".to_owned(), "Release v1".to_owned()),
                ("notes.txt".to_owned(), "Translated by team".to_owned())
            ]
        );
        let _ = fs::remove_dir_all(&dir);
    }

    fn minimal_pdf(boxes: &[(u32, u32)]) -> Vec<u8> {
        let mut out = String::from("%PDF-1.4\n");
        let mut offsets = vec![0_usize];
        let kids: Vec<String> = (0..boxes.len()).map(|i| format!("{} 0 R", i + 3)).collect();
        let objs = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            format!(
                "<< /Type /Pages /Kids [{}] /Count {} >>",
                kids.join(" "),
                boxes.len()
            ),
        ];
        for (i, body) in objs.iter().enumerate() {
            offsets.push(out.len());
            out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
        }
        for (i, &(w, h)) in boxes.iter().enumerate() {
            offsets.push(out.len());
            out.push_str(&format!(
                "{} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] >>\nendobj\n",
                i + 3
            ));
        }
        let xref = out.len();
        out.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()));
        for off in offsets.iter().skip(1) {
            out.push_str(&format!("{off:010} 00000 n \n"));
        }
        out.push_str(&format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len()
        ));
        out.into_bytes()
    }

    #[test]
    fn reads_pdf_pages_and_renders_pngs() {
        let dir = temp_dir("pdf");
        let pdf_path = dir.join("comic.pdf");
        fs::write(&pdf_path, minimal_pdf(&[(200, 300), (400, 200)])).unwrap();
        let archive = ComicArchive::open(&pdf_path, dir.join("cache"), None, None).unwrap();
        assert_eq!(archive.format(), "pdf");
        assert_eq!(archive.page_count(), 2);
        let sizes = archive.known_sizes().unwrap();
        assert_eq!(sizes.len(), 2);
        assert!(sizes[0].1 > sizes[0].0, "portrait page: {:?}", sizes[0]);
        assert!(sizes[1].0 > sizes[1].1, "landscape page: {:?}", sizes[1]);
        let page = archive.extract_page(1).unwrap();
        assert_eq!((page.width, page.height), sizes[1]);
        let probed = imagesize::size(&page.path).unwrap();
        assert!(probed.width > 0 && probed.height > 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pdf_shares_parsed_document_reports_read_progress_and_finds_cached_cover() {
        let dir = temp_dir("pdf-shared");
        let pdf_path = dir.join("comic.pdf");
        let bytes = minimal_pdf(&[(200, 300), (400, 200)]);
        fs::write(&pdf_path, &bytes).unwrap();
        let cache = dir.join("cache");

        let events = std::cell::RefCell::new(Vec::new());
        let archive =
            ComicArchive::open_with_progress(&pdf_path, cache.clone(), None, None, &|p| {
                events.borrow_mut().push(p)
            })
            .unwrap();
        let events = events.borrow();
        assert!(events.iter().all(|e| e.stage == OpenStage::Read));
        assert_eq!(
            events.last().and_then(|e| e.bytes_done),
            Some(bytes.len() as f64)
        );

        // No cover before page 1 is extracted; once extracted it is found
        // without touching the archive again.
        assert!(archive.cached_cover_path().is_none());
        let shared = archive.pdf_shared().expect("parsed PDF shared");
        let gpu_doc = PdfDocument::from_pdf(shared).unwrap();
        assert_eq!(gpu_doc.page_count(), 2);
        assert_eq!(gpu_doc.sizes()[0], (200.0, 300.0));

        let cover = archive.extract_page(0).unwrap();
        assert_eq!(
            archive.cached_cover_path().as_deref(),
            Some(cover.path.as_path())
        );
        let _ = fs::remove_dir_all(&dir);
    }

    fn crc16_arc(data: &[u8]) -> u16 {
        let mut crc = 0_u16;
        for &b in data {
            crc ^= u16::from(b);
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    (crc >> 1) ^ 0xA001
                } else {
                    crc >> 1
                };
            }
        }
        crc
    }

    /// Builds a level-0 `-lh0-` (stored) LHA entry.
    fn lha_lh0_entry(name: &[u8], data: &[u8]) -> Vec<u8> {
        let header_len = 22 + name.len();
        let mut h = vec![0_u8; 2 + header_len];
        h[0] = header_len as u8;
        h[2..7].copy_from_slice(b"-lh0-");
        h[7..11].copy_from_slice(&(data.len() as u32).to_le_bytes());
        h[11..15].copy_from_slice(&(data.len() as u32).to_le_bytes());
        h[19] = 0x20; // MS-DOS archive attribute
        h[20] = 0; // header level 0
        h[21] = name.len() as u8;
        h[22..22 + name.len()].copy_from_slice(name);
        let crc_pos = 22 + name.len();
        h[crc_pos..crc_pos + 2].copy_from_slice(&crc16_arc(data).to_le_bytes());
        h[1] = h[2..].iter().fold(0_u8, |acc, &b| acc.wrapping_add(b));
        h.extend_from_slice(data);
        h
    }

    #[test]
    fn reads_lha_archive_in_natural_order() {
        let dir = temp_dir("lha");
        let lzh = dir.join("sample.lzh");
        let mut bytes = Vec::new();
        bytes.extend(lha_lh0_entry(b"p10.png", TINY_PNG));
        bytes.extend(lha_lh0_entry(b"p2.png", TINY_PNG));
        bytes.extend(lha_lh0_entry(b"notes.txt", b"ignore"));
        bytes.push(0); // end-of-archive marker
        fs::write(&lzh, bytes).unwrap();
        let archive = ComicArchive::open(&lzh, dir.join("cache"), None, None).unwrap();
        assert_eq!(archive.format(), "lha");
        assert_eq!(archive.page_count(), 2);
        assert_eq!(archive.page_name(0), Some("p2.png"));
        assert_eq!(archive.page_name(1), Some("p10.png"));
        let page = archive.extract_page(1).unwrap();
        assert_eq!((page.width, page.height), (3, 2));
        let _ = fs::remove_dir_all(&dir);
    }

    /// Minimal stored ZIP with raw (non-UTF-8) entry names and the UTF-8 flag unset.
    fn raw_stored_zip(entries: &[(&[u8], &[u8])]) -> Vec<u8> {
        fn crc32(data: &[u8]) -> u32 {
            let mut crc = 0xFFFF_FFFF_u32;
            for &b in data {
                crc ^= u32::from(b);
                for _ in 0..8 {
                    crc = if crc & 1 != 0 {
                        (crc >> 1) ^ 0xEDB8_8320
                    } else {
                        crc >> 1
                    };
                }
            }
            !crc
        }
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (i, &(name, data)) in entries.iter().enumerate() {
            let offset = out.len() as u32;
            let crc = crc32(data);
            let size = data.len() as u32;
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&20_u16.to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes()); // flags: no UTF-8
            out.extend_from_slice(&0_u16.to_le_bytes()); // stored
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(&0x5921_u16.to_le_bytes());
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0_u16.to_le_bytes());
            out.extend_from_slice(name);
            out.extend_from_slice(data);

            central.extend_from_slice(b"PK\x01\x02");
            central.extend_from_slice(&20_u16.to_le_bytes());
            central.extend_from_slice(&20_u16.to_le_bytes());
            central.extend_from_slice(&0_u16.to_le_bytes());
            central.extend_from_slice(&0_u16.to_le_bytes());
            central.extend_from_slice(&0_u16.to_le_bytes());
            central.extend_from_slice(&0x5921_u16.to_le_bytes());
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&(name.len() as u16).to_le_bytes());
            central.extend_from_slice(&[0_u8; 12]);
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name);
            let _ = i;
        }
        let cd_offset = out.len() as u32;
        let cd_size = central.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(b"PK\x05\x06");
        out.extend_from_slice(&[0_u8; 4]);
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0_u16.to_le_bytes());
        out
    }

    #[test]
    fn re_decodes_zip_entry_names_with_explicit_encoding() {
        let dir = temp_dir("zip-sjis");
        let cbz = dir.join("sjis.cbz");
        // "\u{3042}10.png" and "\u{3042}1.png" in Shift JIS.
        fs::write(
            &cbz,
            raw_stored_zip(&[(b"\x82\xa010.png", TINY_PNG), (b"\x82\xa01.png", TINY_PNG)]),
        )
        .unwrap();
        let sjis = resolve_encoding("shift_jis");
        let archive = ComicArchive::open(&cbz, dir.join("cache"), None, sjis).unwrap();
        assert_eq!(archive.encoding_id(), "shift_jis");
        assert_eq!(archive.page_name(0), Some("\u{3042}1.png"));
        assert_eq!(archive.page_name(1), Some("\u{3042}10.png"));
        let page = archive.extract_page(0).unwrap();
        assert_eq!((page.width, page.height), (3, 2));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn encrypted_zip_asks_for_and_checks_password() {
        let dir = temp_dir("zip-enc");
        let cbz = dir.join("locked.cbz");
        {
            let file = File::create(&cbz).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default()
                .with_aes_encryption(zip::AesMode::Aes256, "secret");
            writer.start_file("p1.png", opts).unwrap();
            writer.write_all(TINY_PNG).unwrap();
            writer.finish().unwrap();
        }
        let missing = ComicArchive::open(&cbz, dir.join("c1"), None, None)
            .err()
            .unwrap();
        assert!(missing.starts_with(ERR_PASSWORD_REQUIRED), "{missing}");
        let wrong = ComicArchive::open(&cbz, dir.join("c2"), Some("nope"), None).unwrap();
        let err = wrong.validate_access().err().unwrap();
        assert!(err.starts_with(ERR_INVALID_PASSWORD), "{err}");
        let ok = ComicArchive::open(&cbz, dir.join("c2"), Some("secret"), None).unwrap();
        ok.validate_access().unwrap();
        // A cached page from the unlocked open must not let a wrong password pass.
        let cached_wrong = ComicArchive::open(&cbz, dir.join("c2"), Some("nope"), None).unwrap();
        assert!(cached_wrong.validate_access().is_err());
        let page = ok.extract_page(0).unwrap();
        assert_eq!((page.width, page.height), (3, 2));
        let _ = fs::remove_dir_all(&dir);
    }
}
