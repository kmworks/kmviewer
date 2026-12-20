<div align="center">

# kmviewer

<img src="assets/icon.svg" alt="kmviewer icon" width="128" height="128">

**A fast, native local comic reader for macOS, Windows, and Linux.**

[![CI](https://github.com/kmworks/kmviewer/actions/workflows/ci.yml/badge.svg)](https://github.com/kmworks/kmviewer/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/kmworks/kmviewer)](https://github.com/kmworks/kmviewer/releases/latest)
[![Status: Early Preview](https://img.shields.io/badge/status-early%20preview-orange.svg)](#download)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue.svg)](#download)
[![License: MIT](https://img.shields.io/github/license/kmworks/kmviewer)](LICENSE)

</div>

Built with [Native Shell (NSH)](https://nsh.dev) and Rust, kmviewer opens local comic archives and image folders directly — no server, no library import, no waiting. It renders with each platform's own native views and image decoders, and updates itself in place.

> [!NOTE]
> **Early preview:** kmviewer is under active development. Expect rough edges, occasional bugs, and changes to behavior and saved settings between releases. PDF and EPUB are not supported yet. Bug reports and feedback are welcome in [Issues](https://github.com/kmworks/kmviewer/issues).

## Download

Get the latest build from [Releases](https://github.com/kmworks/kmviewer/releases/latest):

- **macOS** (14+): [Apple silicon](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_arm64.dmg) · [Intel](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_x86_64.dmg) — signed and notarized
- **Windows** (10 1809+, x64): [installer](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer-setup.exe) (per-user, no admin required) · [portable zip](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_windows_x64.zip)
- **Linux** (GTK 4.14+): [x64 tar.gz](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_linux_x64.tar.gz) · [arm64 tar.gz](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_linux_arm64.tar.gz), plus `.deb` and `.rpm` packages on the release page

Desktop installs check for signed updates on launch and from **Check for Updates…**, and install them in place (Linux `.deb` / `.rpm` installs open the release page instead).

## Features

- **Open anything local**: CBZ / ZIP, CBR / RAR, CB7 / 7Z, CBT / TAR, and folders of images. Open via file dialog, drag-and-drop, command line, or **Open With** in Finder / File Explorer.
- **Reading modes**: single page, double-page spreads (cover stands alone, wide landscape pages span automatically), and vertical continuous scroll for webtoons.
- **Manga and Western directions**: right-to-left and left-to-right, applied consistently across spreads, arrow keys, swipe gestures, and click zones.
- **Fit and zoom**: fit page, width, height, or original size; pinch or `Ctrl`/`⌘` + scroll to zoom around the pointer, drag to pan, double-click to zoom in, and scroll past the edge in Fit Width to turn the page.
- **Quiet chrome**: auto-hiding floating controls (Liquid Glass on macOS), page scrubber, Go to Page, full screen, native menus, and a right-click menu.
- **Pick up where you left off**: per-book page and reader settings are remembered locally, with cover thumbnails and progress on the welcome screen.
- **Fast by design**: opening only indexes entry names; pages extract on demand into a bounded disk cache with background prefetching, while images decode natively (ImageIO, WIC, glycin).
- **Planned**: PDF and EPUB support.

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Open file / folder | `⌘O` / `⇧⌘O` (`Ctrl` on Windows/Linux) |
| Next / previous page | `Space` / `Shift+Space`, `↓` / `↑`, `J` / `K`, `Page Down` / `Page Up` |
| Turn page (follows reading direction) | `←` / `→` or `A` / `D` |
| First / last page | `Home` / `End` |
| Go to page | `⌘G` (`Ctrl+G`) |
| Single / double / continuous | `1` / `2` / `3` |
| Toggle reading direction | `R` |
| Zoom in / out / reset | `⌘+` / `⌘-` / `⌘0` (`Ctrl` on Windows/Linux) |
| Show / hide controls | `H` or `Tab` |
| Full screen | `F` (or `⌃⌘F` / `F11`) |
| Close book | `Esc` or `⌘W` (`Ctrl+W`) |

## Build from source

Requirements: the [`nsh` CLI](https://nsh.dev/docs/installation) (`v0.10.1`) and a stable [Rust](https://rustup.rs) toolchain. On Linux, install `clang`, `libclang-dev`, and `libgtk-4-dev`.

```bash
git clone https://github.com/kmworks/kmviewer.git
cd kmviewer

make check          # Rust + TypeScript checks
make test           # Rust unit tests + headless UI tests
make run            # run on macOS
make package-macos  # local .app and DMG in dist/
```

Open a book directly from the command line:

```bash
nsh run --target macos -- /path/to/comic.cbz
```

## Related projects

- [KMReader](https://github.com/kmworks/kmreader) — native SwiftUI Komga client for iOS, macOS, and tvOS
- [kmrs](https://github.com/kmworks/kmrs) — drop-in Komga-compatible server in Rust
- [Komga](https://github.com/gotson/komga) — media server for comics and manga
- [Native Shell (NSH)](https://github.com/longbridge/nsh) — the cross-platform native UI framework powering kmviewer

## License

kmviewer is released under the [MIT License](LICENSE).

Third-party components include [Lucide](https://lucide.dev) icons (ISC License) and [UnRAR](https://www.rarlab.com/rar_add.htm) for CBR extraction (UnRAR license; source available via the [`unrar`](https://crates.io/crates/unrar) crate).
