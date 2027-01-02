<div align="center">

# KMViewer

<img src="assets/icon.svg" alt="KMViewer icon" width="128" height="128">

**A fast, native local comic and ebook reader for macOS, Windows, and Linux.**

[![CI](https://github.com/kmworks/kmviewer/actions/workflows/ci.yml/badge.svg)](https://github.com/kmworks/kmviewer/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/kmworks/kmviewer)](https://github.com/kmworks/kmviewer/releases/latest)
[![Status: Early Preview](https://img.shields.io/badge/status-early%20preview-orange.svg)](#download)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue.svg)](#download)
[![License: MIT](https://img.shields.io/github/license/kmworks/kmviewer)](LICENSE)

</div>

Built with [Native Shell (NSH)](https://nsh.dev) and Rust, KMViewer opens local comic archives, image folders, PDFs and EPUBs directly — no server, no library import, no waiting. Comics and PDFs render with each platform's native image decoders, text EPUBs are typeset natively in pure Rust (no WebView), and the app updates itself in place.

> [!NOTE]
> **Early preview:** KMViewer is under active development. Expect rough edges, occasional bugs, and changes to behavior and saved settings between releases. Bug reports and feedback are welcome in [Issues](https://github.com/kmworks/kmviewer/issues).

## Download

Get the latest build from [Releases](https://github.com/kmworks/kmviewer/releases/latest):

- **macOS** (14+): [Apple silicon](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_arm64.dmg) · [Intel](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_x86_64.dmg) — signed and notarized
- **Windows** (10 1809+, x64): [installer](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer-setup.exe) (per-user, no admin required) · [portable zip](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_windows_x64.zip)
- **Linux** (GTK 4.14+): [x64 tar.gz](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_linux_x64.tar.gz) · [arm64 tar.gz](https://github.com/kmworks/kmviewer/releases/latest/download/kmviewer_linux_arm64.tar.gz), plus `.deb` and `.rpm` packages on the release page

Desktop installs check for signed updates on launch and from **Check for Updates…**, and install them in place (Linux `.deb` / `.rpm` installs open the release page instead).

## Features

- **Open anything local**: CBZ / ZIP, CBR / RAR (including multi-part), CB7 / 7Z, CBT / TAR, LHA / LZH, PDF (rendered in pure Rust), EPUB (both comic and text EPUBs), and folders of images — including password-protected archives and PDFs. Open via file dialog, drag-and-drop, command line, or **Open With** in Finder / File Explorer.
- **Books (EPUB)**: text and fixed-layout EPUBs are typeset natively in pure Rust (`parley` + `vello_cpu`, no WebView) onto a fixed book card and coloured live on the GPU, with Publisher / Day / Sepia / Night themes that switch instantly without re-typesetting, the book's own designed chapters, font family (bundled Literata & Inter or any installed font), font size, line height, margins and alignment, single / double-page spreads and continuous scroll, right-to-left and vertical CJK layout, character-level text selection, a table of contents, bookmarks, footnote popovers, full-text search, and exact reading-position anchors that survive font changes. Image-based comic EPUBs open straight in the paged image reader.
- **PDF**: rendered on the GPU on demand at any zoom (tiled, so vector text stays sharp when zoomed in), themed to match the reader backdrop (dark, black, gray, sepia or original white), with character-level text selection, clickable internal and external links, and the document outline in the Contents sheet. EPUB and PDF pages require a GPU; image comics use the platform's native image decoders.
- **Reading modes**: single page, double-page spreads (cover stands alone, wide landscape pages span automatically, shift by one page to fix misaligned spreads), and vertical continuous scroll for webtoons.
- **Manga and Western directions**: right-to-left and left-to-right, applied consistently across spreads, arrow keys, swipe gestures, and click zones; books with `ComicInfo.xml` pick their declared direction on first open.
- **Fit, zoom and rotate**: fit page, width, height, or original size (optionally never enlarging past the image's resolution); pinch or `Ctrl`/`⌘` + scroll to zoom around the pointer (0.25×–5×), drag to pan, double-click to zoom, scroll past the edge in Fit Width to turn the page, and rotate in 90° steps.
- **Find pages fast**: full-window thumbnail overview (`T`; Contents, Bookmarks and Pages for EPUB), scrubber hover/drag thumbnail previews, Go to Page, and page rotation-aware layout.
- **Image loupe**: a circular magnifier that follows the pointer (`U`), with adjustable size and magnification.
- **Page tools**: export any page to an image file (`⌘S`), copy a page image (`⇧⌘C`), hide pages you don't want to see (`⌘⌫`), read `ComicInfo.xml` metadata and bundled translation/release notes (`⌘I`), and re-read archives with a different filename encoding (Shift JIS, GBK, Big5, EUC-KR, …).
- **Text selection & Find**: text PDFs use their own text layer on macOS, Windows and Linux (no OCR); comic archives and scanned PDFs use Apple's on-device Vision OCR on macOS. Click or drag on the page to copy or read text aloud, and search the whole book with Find in Book (`⌘F`).
- **Quick Look on macOS**: bundled Finder thumbnail and spacebar preview extensions for CBZ and CBT archives (installed with `KMViewer.app`).
- **Multiple windows**: read several books side by side (`⌘N`), and reopen the books from your last session on launch. On macOS, right-click the Dock icon to open a file or folder, open a new window, or jump back into a recent book.
- **Quiet chrome**: compact floating capsules (Liquid Glass on macOS) that appear when the pointer touches a window edge and hide again as you read or turn pages from the keyboard. One **Display** popover gathers layout, direction, fit, rotation and backdrop for comics, or theme and typography for EPUBs; a **More** menu holds page actions, book info, file-manager actions and the keyboard shortcut cheat sheet. Hidden title bar with system window controls, full screen with optional idle pointer hiding, native menus and a right-click menu.
- **Settings (`⌘,`)**: organized into **General**, **Comics & PDF** and **Books (EPUB)**.
- **Pick up where you left off**: per-book page, reader settings, rotation, spread alignment, hidden pages and filename encoding are remembered locally, with cover thumbnails and progress on the placeholder window when no book is open.
- **Fast by design**: opening only indexes entry names; pages extract on demand into a bounded disk cache with background prefetching, while images decode natively (ImageIO, WIC, glycin).

Text EPUB typesetting builds on vendored [`mareader-epub` and `mareader-reflow`](https://github.com/codewiththiha/mareader) (MIT, see `crates/mareader-*/LICENSE`) and bundles the Literata, Inter, JetBrains Mono and STIX Two Math fonts (SIL OFL 1.1, see `assets/fonts/`).

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| New window | `⌘N` (`Ctrl+N` on Windows/Linux) |
| Open file / folder | `⌘O` / `⇧⌘O` (`Ctrl` on Windows/Linux) |
| Settings | `⌘,` (`Ctrl+,`) |
| Next / previous page | `Space` / `Shift+Space`, `↓` / `↑`, `J` / `K`, `Page Down` / `Page Up` |
| Turn page (follows reading direction) | `←` / `→` or `A` / `D` |
| Shift one page in double-page mode | `⇧←` / `⇧→` or `⌘←` / `⌘→` |
| First / last page | `Home` / `End` |
| Go to page | `⌘G` (`Ctrl+G`) |
| Thumbnail overview (comics) / Contents & bookmarks (EPUB) | `T` or `⌘T` |
| Image loupe | `U` or `⌘U` |
| Single / double / continuous / auto | `1` / `2` / `3` / `4` |
| Toggle reading direction | `R` |
| Rotate left / right / reset | `⌘L` / `⌘R` / `\` (also `[` / `]`) |
| Zoom in / out / reset | `⌘+` / `⌘-` / `⌘0` (`Ctrl` on Windows/Linux) |
| Export page / copy page image | `⌘S` / `⇧⌘C` |
| Hide page | `⌘⌫` (`Ctrl+Backspace`) |
| Book info & notes | `⌘I` (`Ctrl+I`) |
| Find in book (PDF & EPUB everywhere; comics on macOS) | `⌘F` (`Ctrl+F`) |
| Copy selected text | `⌘C` (`Ctrl+C`) |
| Keyboard shortcuts cheat sheet | `?` or `H` (also **More → Keyboard Shortcuts** and **View → Keyboard Shortcuts**) |
| Full screen | `F` (or `⌃⌘F` / `F11`); remembered for the next window |
| Close window / dismiss overlay | `Esc` or `⌘W` (`Ctrl+W` on Windows/Linux) |
| Placeholder window | `O` / `⇧O` open file / folder, arrow keys + `Return` open a recent book, top-right button or `⌘,` opens Settings, `?` / `H` shortcut help, `Esc` close window |

## Build from source

Requirements: the [`nsh` CLI](https://nsh.dev/docs/installation) (`v0.10.1`) and a stable [Rust](https://rustup.rs) toolchain. On Linux, install `clang`, `libclang-dev`, `libgtk-4-dev`, and `libwebkitgtk-6.0-dev`.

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

## Built with

- [Native Shell (NSH)](https://github.com/longbridge/nsh) — cross-platform native UI framework in Rust and TSX
- [Lucide](https://lucide.dev) — icons

For reading on iPhone, iPad, and Apple TV, see [KMReader](https://github.com/kmworks/kmreader).

## License

KMViewer is released under the [MIT License](LICENSE).

Third-party components include [Lucide](https://lucide.dev) icons (ISC License) and [UnRAR](https://www.rarlab.com/rar_add.htm) for CBR extraction (UnRAR license; source available via the [`unrar`](https://crates.io/crates/unrar) crate).
