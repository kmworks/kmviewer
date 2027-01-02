//! Local staging for books opened from network volumes (SMB, NFS, AFP,
//! WebDAV, SSHFS, UNC shares, mapped network drives). Streaming a remote file
//! sequentially into the local cache avoids the hundreds of random seeks that
//! archive directory scans and PDF / EPUB reads otherwise make over
//! high-latency links.

use crate::natural::compare_natural;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Large sequential reads keep SMB / NFS links saturated.
const COPY_BUF_BYTES: usize = 512 * 1024;
/// Minimum interval between intermediate progress callbacks (~30 Hz).
const PROGRESS_INTERVAL: Duration = Duration::from_millis(33);

/// Rate-limits intermediate progress callbacks so fast copies do not flood
/// the JS event loop; completion (`done >= total`) always passes.
pub(crate) struct ProgressThrottle {
    last: Option<Instant>,
}

impl ProgressThrottle {
    pub(crate) fn new() -> Self {
        Self { last: None }
    }

    pub(crate) fn ready(&mut self, done: u64, total: u64) -> bool {
        if total > 0 && done >= total {
            return true;
        }
        let now = Instant::now();
        match self.last {
            Some(prev) if now.duration_since(prev) < PROGRESS_INTERVAL => false,
            _ => {
                self.last = Some(now);
                true
            }
        }
    }
}

/// Whether `path` resides on a network or remote filesystem.
#[cfg(target_os = "macos")]
pub fn is_network_path(path: &Path) -> bool {
    use std::ffi::{CStr, CString};
    use std::os::unix::ffi::OsStrExt;
    let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    let mut buf: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c_path.as_ptr(), &mut buf) } != 0 {
        return false;
    }
    // macOS clears `MNT_LOCAL` on NFS, SMB, AFP and WebDAV mounts.
    if (buf.f_flags & (libc::MNT_LOCAL as u32)) == 0 {
        return true;
    }
    let name = unsafe { CStr::from_ptr(buf.f_fstypename.as_ptr()) }
        .to_string_lossy()
        .to_ascii_lowercase();
    is_network_fs_name(&name)
}

/// Whether `path` resides on a network or remote filesystem.
#[cfg(target_os = "linux")]
pub fn is_network_path(path: &Path) -> bool {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let Ok(c_path) = CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    let mut buf: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c_path.as_ptr(), &mut buf) } != 0 {
        return false;
    }
    let fs_type = buf.f_type as u64;
    if is_network_linux_fs(fs_type) {
        return true;
    }
    // FUSE serves both local drivers (ntfs-3g) and network ones (sshfs,
    // rclone); only the mount table tells them apart.
    if fs_type == LINUX_FUSE_SUPER_MAGIC {
        return linux_mount_is_network(path);
    }
    false
}

/// Whether `path` resides on a network or remote filesystem.
#[cfg(windows)]
pub fn is_network_path(path: &Path) -> bool {
    const DRIVE_REMOTE: u32 = 4;
    if path.to_string_lossy().starts_with(r"\\") {
        return true;
    }
    let mut root = PathBuf::new();
    for component in path.components().take(2) {
        root.push(component.as_os_str());
    }
    let mut root_text = root.to_string_lossy().into_owned();
    if root_text.is_empty() {
        return false;
    }
    if !root_text.ends_with('\\') {
        root_text.push('\\');
    }
    let wide: Vec<u16> = root_text.encode_utf16().chain(std::iter::once(0)).collect();
    let kind = unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(wide.as_ptr()) };
    kind == DRIVE_REMOTE
}

/// Whether `path` resides on a network or remote filesystem.
#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
pub fn is_network_path(_path: &Path) -> bool {
    false
}

#[cfg(any(target_os = "macos", test))]
fn is_network_fs_name(name: &str) -> bool {
    matches!(
        name,
        "smbfs"
            | "nfs"
            | "afpfs"
            | "webdav"
            | "cifs"
            | "osxfuse"
            | "macfuse"
            | "fuse-t"
            | "sshfs"
            | "9p"
    )
}

#[cfg(any(target_os = "linux", test))]
const LINUX_FUSE_SUPER_MAGIC: u64 = 0x6573_5546;

#[cfg(any(target_os = "linux", test))]
fn is_network_linux_fs(fs_type: u64) -> bool {
    matches!(
        fs_type,
        0x6969         // NFS
        | 0x517B       // SMB (legacy)
        | 0xFE53_4D42  // SMB2
        | 0xFF53_4D42  // CIFS
        | 0x0102_1997  // 9P
        | 0x00C3_6400  // Ceph
        | 0x5346_414F  // AFS
        | 0x564C       // NCP
        | 0x7375_7245 // Coda
    )
}

#[cfg(target_os = "linux")]
fn linux_mount_is_network(path: &Path) -> bool {
    let Ok(mounts) = fs::read_to_string("/proc/self/mounts") else {
        return false;
    };
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut best: Option<(usize, bool)> = None;
    for line in mounts.lines() {
        let mut parts = line.split_whitespace();
        let _device = parts.next();
        let Some(mount_point) = parts.next() else {
            continue;
        };
        let Some(fs_type) = parts.next() else {
            continue;
        };
        let mount_point = unescape_mount_field(mount_point);
        let mount_path = Path::new(&mount_point);
        if !resolved.starts_with(mount_path) {
            continue;
        }
        let depth = mount_path.components().count();
        if best.is_none_or(|(best_depth, _)| depth >= best_depth) {
            best = Some((depth, is_network_mount_type(fs_type)));
        }
    }
    best.is_some_and(|(_, network)| network)
}

#[cfg(any(target_os = "linux", test))]
fn is_network_mount_type(fs_type: &str) -> bool {
    matches!(
        fs_type,
        "cifs"
            | "smb3"
            | "nfs"
            | "nfs4"
            | "9p"
            | "ceph"
            | "afs"
            | "ncpfs"
            | "coda"
            | "davfs"
            | "glusterfs"
            | "fuse.sshfs"
            | "fuse.rclone"
            | "fuse.s3fs"
            | "fuse.davfs"
            | "fuse.curlftpfs"
            | "fuse.gcsfuse"
            | "fuse.blobfuse"
            | "fuse.goofys"
            | "fuse.juicefs"
            | "fuse.mergerfs"
    )
}

#[cfg(target_os = "linux")]
fn unescape_mount_field(field: &str) -> String {
    field
        .replace("\\040", " ")
        .replace("\\011", "\t")
        .replace("\\012", "\n")
        .replace("\\134", "\\")
}

/// Bumps `dir`'s mtime so LRU cache pruning treats it as recently used
/// (renaming a file inside updates the directory mtime on every platform).
pub fn touch_dir(dir: &Path) {
    let tmp = dir.join(".opened.tmp");
    if fs::write(&tmp, []).is_ok() {
        let _ = fs::rename(&tmp, dir.join(".opened"));
    }
}

/// Every file belonging to `src`'s archive: `[src]` for single-file formats,
/// or all sibling volumes of a multi-part RAR (`name.part1.rar` +
/// `name.part2.rar`, or `name.rar` + `name.r00`, `name.r01`, ...).
fn archive_set(src: &Path) -> Vec<PathBuf> {
    let (Some(parent), Some(file_name)) = (src.parent(), src.file_name().and_then(|n| n.to_str()))
    else {
        return vec![src.to_path_buf()];
    };
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    let is_rar = matches!(ext.as_str(), "rar" | "cbr");
    let is_old_volume = is_old_rar_volume_ext(&ext);
    if !is_rar && !is_old_volume {
        return vec![src.to_path_buf()];
    }
    let stem = &file_name[..file_name.len().saturating_sub(ext.len() + 1)];
    let Ok(entries) = fs::read_dir(parent) else {
        return vec![src.to_path_buf()];
    };
    let names: Vec<String> = entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .filter_map(|e| e.file_name().to_str().map(str::to_owned))
        .collect();

    let mut set: Vec<PathBuf> = Vec::new();
    // New style: `<base>.part<N>.rar` / `.cbr`.
    if is_rar && let Some((base, _)) = split_part_suffix(stem) {
        for name in &names {
            let Some((other_stem, other_ext)) = name.rsplit_once('.') else {
                continue;
            };
            if !other_ext.eq_ignore_ascii_case(&ext) {
                continue;
            }
            if let Some((other_base, Some(_))) = split_part_suffix(other_stem)
                && other_base.eq_ignore_ascii_case(base)
            {
                set.push(parent.join(name));
            }
        }
    }
    // Old style: `<stem>.rar` + `<stem>.r00`, `<stem>.r01`, ...
    if set.is_empty() {
        for name in &names {
            let Some((other_stem, other_ext)) = name.rsplit_once('.') else {
                continue;
            };
            if !other_stem.eq_ignore_ascii_case(stem) {
                continue;
            }
            let other_ext = other_ext.to_ascii_lowercase();
            if matches!(other_ext.as_str(), "rar" | "cbr") || is_old_rar_volume_ext(&other_ext) {
                set.push(parent.join(name));
            }
        }
    }
    if set.len() <= 1 {
        return vec![src.to_path_buf()];
    }
    set.sort_by(|a, b| {
        let an = a.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let bn = b.file_name().and_then(|n| n.to_str()).unwrap_or("");
        compare_natural(an, bn)
    });
    set.dedup();
    if !set.iter().any(|p| p == src) {
        set.push(src.to_path_buf());
    }
    set
}

fn is_old_rar_volume_ext(ext: &str) -> bool {
    let bytes = ext.as_bytes();
    bytes.len() == 3
        && matches!(bytes[0], b'r' | b'c')
        && bytes[1].is_ascii_digit()
        && bytes[2].is_ascii_digit()
}

fn split_part_suffix(stem: &str) -> Option<(&str, Option<u32>)> {
    let idx = stem.to_ascii_lowercase().rfind(".part")?;
    let digits = &stem[idx + 5..];
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((&stem[..idx], digits.parse::<u32>().ok()))
}

fn part_path(dest: &Path) -> PathBuf {
    match dest.extension().and_then(|e| e.to_str()) {
        Some(ext) => dest.with_extension(format!("{ext}.part")),
        None => dest.with_extension("part"),
    }
}

/// Copies `src` (and any sibling RAR volumes) into `stage_dir` with large
/// sequential reads, reporting `(copied, total)` bytes through `on_progress`,
/// and returns the staged local path of `src`. When every volume is already
/// staged at its current size, returns immediately without copying.
pub fn stage_remote_file(
    src: &Path,
    stage_dir: &Path,
    on_progress: &dyn Fn(u64, u64),
) -> Result<PathBuf, String> {
    let staged_src = stage_dir.join(
        src.file_name()
            .ok_or_else(|| format!("Invalid file name: {}", src.display()))?,
    );
    let mut plan: Vec<(PathBuf, PathBuf, u64)> = Vec::new();
    for volume in archive_set(src) {
        let name = volume
            .file_name()
            .map(|n| n.to_owned())
            .ok_or_else(|| format!("Invalid file name: {}", volume.display()))?;
        let size = fs::metadata(&volume)
            .map_err(|e| format!("Could not read {}: {e}", volume.display()))?
            .len();
        plan.push((volume, stage_dir.join(name), size));
    }
    let total: u64 = plan.iter().map(|(_, _, size)| *size).sum();
    if plan.iter().all(|(_, dest, size)| {
        fs::metadata(dest)
            .map(|m| m.is_file() && m.len() == *size)
            .unwrap_or(false)
    }) {
        touch_dir(stage_dir);
        return Ok(staged_src);
    }

    fs::create_dir_all(stage_dir).map_err(|e| format!("Could not create staging folder: {e}"))?;
    // Remove partial files left by an interrupted earlier copy.
    if let Ok(entries) = fs::read_dir(stage_dir) {
        for entry in entries.flatten() {
            if entry.path().extension().is_some_and(|e| e == "part") {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    let mut throttle = ProgressThrottle::new();
    on_progress(0, total);
    let mut copied_total = 0_u64;
    let mut buf = vec![0_u8; COPY_BUF_BYTES];
    for (volume, dest, size) in &plan {
        if fs::metadata(dest)
            .map(|m| m.is_file() && m.len() == *size)
            .unwrap_or(false)
        {
            copied_total = copied_total.saturating_add(*size);
            continue;
        }
        let part = part_path(dest);
        let copy = (|| -> Result<u64, String> {
            let mut reader = File::open(volume)
                .map_err(|e| format!("Could not open {}: {e}", volume.display()))?;
            let mut writer = File::create(&part)
                .map_err(|e| format!("Could not create {}: {e}", part.display()))?;
            let mut file_copied = 0_u64;
            loop {
                let n = reader
                    .read(&mut buf)
                    .map_err(|e| format!("Could not read {}: {e}", volume.display()))?;
                if n == 0 {
                    break;
                }
                writer
                    .write_all(&buf[..n])
                    .map_err(|e| format!("Could not write {}: {e}", part.display()))?;
                file_copied += n as u64;
                let done = copied_total.saturating_add(file_copied);
                if throttle.ready(done, total) {
                    on_progress(done, total);
                }
            }
            writer
                .flush()
                .map_err(|e| format!("Could not write {}: {e}", part.display()))?;
            Ok(file_copied)
        })();
        let file_copied = match copy {
            Ok(n) => n,
            Err(e) => {
                let _ = fs::remove_file(&part);
                return Err(e);
            }
        };
        if let Err(e) = fs::rename(&part, dest) {
            let _ = fs::remove_file(&part);
            return Err(format!("Could not store {}: {e}", dest.display()));
        }
        copied_total = copied_total.saturating_add(file_copied);
    }
    on_progress(copied_total, total.max(copied_total));
    touch_dir(stage_dir);
    Ok(staged_src)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kmviewer-staging-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn recognizes_network_filesystem_names_and_magics() {
        assert!(is_network_fs_name("smbfs"));
        assert!(is_network_fs_name("nfs"));
        assert!(is_network_fs_name("afpfs"));
        assert!(is_network_fs_name("webdav"));
        assert!(!is_network_fs_name("apfs"));
        assert!(!is_network_fs_name("hfs"));

        assert!(is_network_linux_fs(0xFE53_4D42));
        assert!(is_network_linux_fs(0xFF53_4D42));
        assert!(is_network_linux_fs(0x6969));
        assert!(!is_network_linux_fs(0xEF53)); // ext4
        assert!(!is_network_linux_fs(LINUX_FUSE_SUPER_MAGIC));

        assert!(is_network_mount_type("fuse.sshfs"));
        assert!(is_network_mount_type("cifs"));
        assert!(!is_network_mount_type("fuse.ntfs-3g"));
        assert!(!is_network_mount_type("ext4"));
    }

    #[test]
    fn local_paths_are_not_network() {
        let dir = temp_dir("local");
        let file = dir.join("a.cbz");
        fs::write(&file, b"x").unwrap();
        assert!(!is_network_path(&file));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn discovers_multipart_rar_volumes() {
        let dir = temp_dir("volumes");
        for name in [
            "book.part1.rar",
            "book.part2.rar",
            "book.part10.rar",
            "other.part1.rar",
            "book.rar.bak",
        ] {
            fs::write(dir.join(name), b"v").unwrap();
        }
        let set = archive_set(&dir.join("book.part2.rar"));
        let names: Vec<_> = set
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            names,
            vec!["book.part1.rar", "book.part2.rar", "book.part10.rar"]
        );

        let old = temp_dir("volumes-old");
        for name in ["comic.cbr", "comic.r00", "comic.r01", "unrelated.r00"] {
            fs::write(old.join(name), b"v").unwrap();
        }
        let set = archive_set(&old.join("comic.r00"));
        assert_eq!(set.len(), 3);
        assert!(set.contains(&old.join("comic.cbr")));

        fs::write(dir.join("plain.cbz"), b"z").unwrap();
        assert_eq!(archive_set(&dir.join("plain.cbz")).len(), 1);
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&old);
    }

    #[test]
    fn stages_files_reports_progress_and_reuses_existing_copy() {
        let dir = temp_dir("stage");
        let src = dir.join("remote.cbz");
        let payload = vec![7_u8; 1024 * 1024 + 123];
        fs::write(&src, &payload).unwrap();
        let stage = dir.join("staged");

        let events = std::cell::RefCell::new(Vec::new());
        let staged = stage_remote_file(&src, &stage, &|done, total| {
            events.borrow_mut().push((done, total));
        })
        .unwrap();
        assert_eq!(staged, stage.join("remote.cbz"));
        assert_eq!(fs::read(&staged).unwrap(), payload);
        let events = events.borrow();
        assert_eq!(events.first().copied(), Some((0, payload.len() as u64)));
        assert_eq!(
            events.last().copied(),
            Some((payload.len() as u64, payload.len() as u64))
        );
        assert!(!part_path(&staged).exists());
        assert!(stage.join(".opened").is_file());
        drop(events);

        // A second call reuses the staged copy without reporting progress.
        let reused_events = std::cell::RefCell::new(Vec::new());
        let again = stage_remote_file(&src, &stage, &|done, total| {
            reused_events.borrow_mut().push((done, total));
        })
        .unwrap();
        assert_eq!(again, staged);
        assert!(reused_events.borrow().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stages_every_volume_of_a_multipart_rar() {
        let dir = temp_dir("stage-multi");
        fs::write(dir.join("m.part1.rar"), b"1111").unwrap();
        fs::write(dir.join("m.part2.rar"), b"222222").unwrap();
        let stage = dir.join("staged");
        let staged = stage_remote_file(&dir.join("m.part2.rar"), &stage, &|_, _| {}).unwrap();
        assert_eq!(staged, stage.join("m.part2.rar"));
        assert_eq!(fs::read(stage.join("m.part1.rar")).unwrap(), b"1111");
        assert_eq!(fs::read(stage.join("m.part2.rar")).unwrap(), b"222222");
        let _ = fs::remove_dir_all(&dir);
    }
}
