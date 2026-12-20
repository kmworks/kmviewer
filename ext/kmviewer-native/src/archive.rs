//! Comic archive readers: CBZ/ZIP, CBR/RAR, CB7/7Z, CBT/TAR and image folders.
//!
//! Opening only indexes page names; pages are extracted on demand into the
//! book's cache folder and probed for pixel dimensions from their headers.

use crate::natural::compare_natural;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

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

/// Decodes a ZIP entry name as UTF-8 (falling back to the `zip` crate's name).
fn zip_entry_name(file: &zip::read::ZipFile<'_, File>) -> String {
    match std::str::from_utf8(file.name_raw()) {
        Ok(utf8) => utf8.to_owned(),
        Err(_) => file
            .name()
            .map(|s| s.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(file.name_raw()).into_owned()),
    }
}

enum Backend {
    Folder {
        root: PathBuf,
    },
    Zip {
        archive: Mutex<zip::ZipArchive<File>>,
        indices: Vec<usize>,
    },
    Rar {
        path: PathBuf,
    },
    SevenZ {
        path: PathBuf,
        extracted: Mutex<bool>,
        extract_dir: PathBuf,
    },
    Tar {
        file: Mutex<File>,
        spans: Vec<(u64, u64)>,
    },
}

/// An opened comic book ready to serve pages by index.
pub struct ComicArchive {
    backend: Backend,
    pages: Vec<String>,
    cache_dir: PathBuf,
    format: &'static str,
}

/// One extracted page on disk with its probed pixel size (`0` if unknown).
#[derive(Debug, Clone)]
pub struct ExtractedPage {
    pub path: PathBuf,
    pub width: u32,
    pub height: u32,
}

impl ComicArchive {
    /// Opens `path` (a supported archive or a folder of images), storing
    /// extracted pages under `book_cache_dir`.
    pub fn open(path: &Path, book_cache_dir: PathBuf) -> Result<Self, String> {
        if path.is_dir() {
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
            "cbz" | "zip" => Self::open_zip(path, book_cache_dir),
            "cbr" | "rar" => Self::open_rar(path, book_cache_dir),
            "cb7" | "7z" => Self::open_7z(path, book_cache_dir),
            "cbt" | "tar" => Self::open_tar(path, book_cache_dir),
            _ => Self::open_by_magic(path, book_cache_dir),
        }
    }

    fn open_by_magic(path: &Path, cache_dir: PathBuf) -> Result<Self, String> {
        let mut head = [0_u8; 8];
        let n = File::open(path)
            .and_then(|mut f| f.read(&mut head))
            .map_err(|e| format!("Could not read {}: {e}", path.display()))?;
        let head = &head[..n];
        if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
            Self::open_zip(path, cache_dir)
        } else if head.starts_with(b"Rar!\x1a\x07") {
            Self::open_rar(path, cache_dir)
        } else if head.starts_with(b"7z\xbc\xaf\x27\x1c") {
            Self::open_7z(path, cache_dir)
        } else {
            Self::open_tar(path, cache_dir)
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
        Ok(Self {
            backend: Backend::Folder {
                root: path.to_path_buf(),
            },
            pages: files,
            cache_dir,
            format: "folder",
        })
    }

    fn open_zip(path: &Path, cache_dir: PathBuf) -> Result<Self, String> {
        let file =
            File::open(path).map_err(|e| format!("Could not open {}: {e}", path.display()))?;
        let mut archive =
            zip::ZipArchive::new(file).map_err(|e| format!("Could not read ZIP archive: {e}"))?;
        let mut entries: Vec<(String, usize)> = Vec::new();
        for i in 0..archive.len() {
            let Ok(file) = archive.by_index_raw(i) else {
                continue;
            };
            if file.is_dir() {
                continue;
            }
            let name = zip_entry_name(&file);
            if is_image_entry(&name) {
                entries.push((name, i));
            }
        }
        entries.sort_by(|a, b| compare_natural(&a.0, &b.0));
        if entries.is_empty() {
            return Err("No images found in archive".to_owned());
        }
        let (pages, indices): (Vec<_>, Vec<_>) = entries.into_iter().unzip();
        Ok(Self {
            backend: Backend::Zip {
                archive: Mutex::new(archive),
                indices,
            },
            pages,
            cache_dir,
            format: "cbz",
        })
    }

    fn open_rar(path: &Path, cache_dir: PathBuf) -> Result<Self, String> {
        let archive = unrar::Archive::new(path);
        if archive.is_multipart() {
            return Err("Multi-part RAR archives are not supported yet".to_owned());
        }
        let mut listing = archive
            .open_for_listing()
            .map_err(|e| format!("Could not open RAR archive: {e}"))?;
        let mut pages = Vec::new();
        while let Some(header) = listing
            .read_header()
            .map_err(|e| format!("Could not read RAR directory: {e}"))?
        {
            let entry = header.entry();
            if !entry.is_directory() {
                let name = entry.filename.to_string_lossy().replace('\\', "/");
                if is_image_entry(&name) {
                    pages.push(name);
                }
            }
            listing = header
                .skip()
                .map_err(|e| format!("Could not scan RAR directory: {e}"))?;
        }
        pages.sort_by(|a, b| compare_natural(a, b));
        if pages.is_empty() {
            return Err("No images found in RAR archive".to_owned());
        }
        Ok(Self {
            backend: Backend::Rar {
                path: path.to_path_buf(),
            },
            pages,
            cache_dir,
            format: "cbr",
        })
    }

    fn open_7z(path: &Path, cache_dir: PathBuf) -> Result<Self, String> {
        let reader = sevenz_rust2::ArchiveReader::open(path, sevenz_rust2::Password::empty())
            .map_err(|e| format!("Could not open 7z archive: {e}"))?;
        let mut pages: Vec<String> = reader
            .archive()
            .files
            .iter()
            .filter(|f| !f.is_directory() && f.has_stream() && is_image_entry(f.name()))
            .map(|f| f.name().replace('\\', "/"))
            .collect();
        pages.sort_by(|a, b| compare_natural(a, b));
        if pages.is_empty() {
            return Err("No images found in 7z archive".to_owned());
        }
        let extract_dir = cache_dir.join("7z");
        Ok(Self {
            backend: Backend::SevenZ {
                path: path.to_path_buf(),
                extracted: Mutex::new(extract_dir.join(".done").exists()),
                extract_dir,
            },
            pages,
            cache_dir,
            format: "cb7",
        })
    }

    fn open_tar(path: &Path, cache_dir: PathBuf) -> Result<Self, String> {
        let mut file =
            File::open(path).map_err(|e| format!("Could not open {}: {e}", path.display()))?;
        let mut entries: Vec<(String, u64, u64)> = Vec::new();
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
                let name = entry
                    .path()
                    .map(|p| p.to_string_lossy().replace('\\', "/"))
                    .unwrap_or_default();
                if is_image_entry(&name) {
                    let size = entry.header().size().unwrap_or(0);
                    let offset = entry.raw_file_position();
                    entries.push((name, offset, size));
                }
            }
        }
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
            },
            pages,
            cache_dir,
            format: "cbt",
        })
    }

    pub fn format(&self) -> &'static str {
        self.format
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
            extracted,
            extract_dir,
        } = &self.backend
        {
            return self.extract_7z_page(path, extracted, extract_dir, index, name);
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
            Backend::Zip { archive, indices } => {
                let mut guard = archive.lock().unwrap_or_else(|e| e.into_inner());
                let mut file = guard
                    .by_index(indices[index])
                    .map_err(|e| format!("Could not read page {}: {e}", index + 1))?;
                let mut buf = Vec::with_capacity(file.size() as usize);
                file.read_to_end(&mut buf)
                    .map_err(|e| format!("Could not decompress page {}: {e}", index + 1))?;
                Ok(buf)
            }
            Backend::Rar { path } => read_rar_entry(path, name),
            Backend::Tar { file, spans } => {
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
            Backend::Folder { .. } | Backend::SevenZ { .. } => {
                Err("Unexpected backend for byte read".to_owned())
            }
        }
    }

    fn extract_7z_page(
        &self,
        path: &Path,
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
            let mut reader =
                sevenz_rust2::ArchiveReader::open(path, sevenz_rust2::Password::empty())
                    .map_err(|e| format!("Could not open 7z archive: {e}"))?;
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
                .map_err(|e| format!("Could not extract 7z archive: {e}"))?;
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

fn read_rar_entry(path: &Path, target: &str) -> Result<Vec<u8>, String> {
    let mut archive = unrar::Archive::new(path)
        .open_for_processing()
        .map_err(|e| format!("Could not open RAR archive: {e}"))?;
    while let Some(header) = archive
        .read_header()
        .map_err(|e| format!("Could not read RAR entry: {e}"))?
    {
        let entry = header.entry();
        if entry.is_directory() {
            archive = header
                .skip()
                .map_err(|e| format!("Could not skip RAR entry: {e}"))?;
            continue;
        }
        let name = entry.filename.to_string_lossy().replace('\\', "/");
        if name == target {
            let (bytes, _) = header
                .read()
                .map_err(|e| format!("Could not decompress RAR page: {e}"))?;
            return Ok(bytes);
        }
        archive = header
            .skip()
            .map_err(|e| format!("Could not skip RAR entry: {e}"))?;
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
/// `max_bytes`.
pub fn prune_cache(books_root: &Path, max_bytes: u64) {
    let Ok(entries) = fs::read_dir(books_root) else {
        return;
    };
    let mut folders: Vec<(PathBuf, u64, SystemTimeOrZero)> = Vec::new();
    let mut total = 0_u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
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
        let archive = ComicArchive::open(&cbz, cache).unwrap();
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

        let from_folder = ComicArchive::open(&folder, dir.join("cache-f")).unwrap();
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
        let from_tar = ComicArchive::open(&cbt, dir.join("cache-t")).unwrap();
        assert_eq!(from_tar.page_count(), 2);
        assert_eq!(from_tar.page_name(0), Some("2.png"));
        let page = from_tar.extract_page(1).unwrap();
        assert_eq!((page.width, page.height), (3, 2));
        let _ = fs::remove_dir_all(&dir);
    }
}
