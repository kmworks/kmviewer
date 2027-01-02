# AGENTS.md

Rules that must not be violated when working in this repository. For implementation details, read the code.

## Project

**KMViewer** is a native local comic and ebook reader for macOS, Windows and Linux, built with [Native Shell (NSH)](https://nsh.dev) (`v0.10.1`): TSX screens over a Rust engine. Scope is local reading without a library manager: comic archives (CBZ/CBR/CB7/CBT/LHA/folders/comic EPUB), PDF, and text/fixed-layout EPUB.

## Commands

All builds and checks go through the `Makefile` (wrapping `nsh` from `~/.nsh/bin`):

```bash
make check          # cargo check + TypeScript check against generated .nsh/types
make build          # bundle TSX into .nsh/out
make lint           # cargo fmt + clippy (non-vendored crates) + make check
make test           # workspace Rust unit tests + headless TSX tests
make test-core      # workspace Rust unit tests only (no NSH headless runner)
make test-macos     # regenerate fixtures and run App.test.tsx on the macOS AppKit backend
make run            # run on macOS
make package-macos  # local ad-hoc .app, DMG and update archive in dist/
make fixtures       # regenerate deterministic test fixtures
make bump           # patch version bump in nsh.json (+1 build); make minor / make major
```

After code changes run `make check`, `make build` and `make test`. For UI changes, also run `make test-macos` and inspect macOS screenshots (`app.screenshot(...)` under `--target macos`); headless tests do not verify appearance.

## Architecture and Boundaries

- **Ownership**: TSX owns presentation and screen state; Rust owns files, archives, layout/rendering, extraction cache and persistence. Every item exported from `ext/kmviewer-native` must have a `///` doc comment (TS declarations are generated from them).
- **Cargo workspace** (root `Cargo.toml`): `crates/reader-core` (`kmviewer-core`, shared types), `crates/reader-archive` (`kmviewer-archive`, archives/PDF/comic EPUB/PDF text), `crates/reader-store` (`kmviewer-store`, persistence), vendored `crates/mareader-reflow` + `crates/mareader-epub` (MIT EPUB typesetting/rasterization, fonts in `assets/fonts/`), and `ext/kmviewer-native` (thin NSH `#[class]` bridge, macOS Vision/TTS, EPUB session). Keep `ext/kmviewer-native` thin; put engine logic in `crates/`.
- **Engine thread**: never block it in Rust. Archive I/O, decompression and header probing run inside `nsh_core::prelude::blocking(...)`. Opening a book only indexes entry names; pages extract on demand and prefetch on a coalescing worker.
- **Image decoding**: Rust never decodes page pixels for display. It hands local file paths to `<Image>` so NSH decodes natively, and only probes header dimensions (`imagesize`) for spread and scroll layout.
- **State**: one owner per piece of state. `src/store.ts` owns app-level state (recents, preferences, window registry) and `src/reader.ts` owns one `ReaderStore` per window (including its `src/hud.ts` controller). Do not manually `dispose()` a `ComicBook` that may still have in-flight async calls.
- **Formats**: image comics (archives, folders, image-based comic EPUB per YACReader's spine rules) plug into `crates/reader-archive` and return local page files for `<Image>`. Text and rich fixed-layout EPUBs (`mareader-epub`, fixed A4 card, `Design::Auto`) and PDFs (`crates/reader-archive/src/pdf_gpu.rs`, `hayro` tiles, outline and links) render on the GPU through `ext/kmviewer-native/src/gpu_page.rs` (`nsh-gpu` `kmviewer/raster-page`): background workers rasterize theme-neutral RGBA into a bounded in-memory LRU, and a WGSL pass applies paper/ink themes, hue preservation and picture protection. There is no PNG compositing path and no bitmap fallback for EPUB/PDF; do not add one, and do not add a WebView reader surface. GPU renderers must never panic (`catch_unwind`, no `unwrap`/`expect`) and must bound texture memory.

## NSH Rules

- **No invented APIs**: `.nsh/types/` is authoritative for TSX, resolved `nsh-*` crate sources for Rust. TSX has no DOM, Node or npm packages.
- **Components run once**: read signals and props inside JSX expressions or closures; never destructure props in the body or parameter list, and never eagerly call render-prop accessors outside JSX (pass `(v) => ...` down and read `v()` inside JSX so updates like `<Image src>` propagate).
- **No signal writes in `effect`**: derive with `computed` / `linkedSignal`, or write in event handlers.
- **Token colors only**: raw color values live only in `theme.json`; views use semantic classes or `token("...")`.
- **Compose `src/ui/`**: features use styled wrappers over `nsh/base` from `src/ui/`, never restyled base controls or pressable `View` substitutes. Style every part; tooltips are `<Tooltip>` elements.
- **Icons**: Lucide vectors through `src/ui/Icon.tsx`, never text glyphs or emoji.
- **Text**: strings and numbers render only inside `<Text>`.
- **Design system**: update `DESIGN.md` (tokens and motion inventory) with any screen or motion change.
- **Reactive lifetimes**: `computed` / `effect` / `cleanup` belong to the component or `effect` scope that creates them and are disposed with it; a disposed `computed` silently keeps returning its last value. Stores created on demand (e.g. `getReaderStore`) must derive with plain accessors (memoized on their signal inputs), never `computed`.
- **Capabilities**: do not add a `capabilities` block to `nsh.json` lightly; once present, everything unlisted (clipboard, picker, application menu, windows, network) is denied. JS `revealPath` / `openPath` reject paths outside `capabilities.fs.read` unless picked or dropped in this session, so file-manager actions go through Rust (`Comic.revealPath` → `nsh_core::prelude::reveal_path`). Never swallow action errors silently; surface them with `showNotice`.

## UI & Interaction Rules

- **Window chrome**: reader windows use a hidden title bar (`titleBar: { style: "hidden" }`, Apple Books style) with system window controls (`controls: "system"`) so the platform draws real traffic lights / caption buttons. Hiding the title bar removes the native drag area on Windows and Linux, so every screen and full-window overlay must keep an explicit `desktop={{ windowDrag }}` region (`src/ui/WindowDragStrip.tsx`, placed below interactive chrome, or `windowDrag` on an overlay's header) — never rely on macOS's unclaimed-strip fallback. Top-corner reader chrome offsets by `titleBar().left` / `titleBar().right` and the Welcome screen clears `titleBar().height` so controls never overlap content; **every full-window overlay** (thumbnail overview, contents sheet, Find bar, image viewer) must also clear `titleBar().left` (macOS traffic lights) and `titleBar().right` (Windows/Linux caption buttons). Never set `controls: "app"` or draw fake window controls.
- **Corner alignment (hard rule)**: every control anchored to a window corner must have equal vertical and horizontal insets from the window edges. Set macOS traffic lights explicitly via `titleBar.controlsOffset` so `x === y` (currently `21pt`, centering them at `y = 28` on the `36pt` capsules at `top: 10`); leave `controlsOffset` unset on Windows so its caption buttons stay flush with the top-right corner with native full-height hover fills. Keep all floating reader chrome on one shared edge inset (`10pt` top / right / bottom / left) so top-right, side and bottom controls line up symmetrically, and keep the windowed reader viewport inset below the hidden title bar (`useReaderTopInset`) so pages never sit under window controls. Verify with macOS screenshots (`--target macos`) whenever window chrome changes.
- **Shape consistency**: controls inside a capsule/pill surface use `rounded-full` (`borderCurve: "continuous"`) with symmetric container padding so hover/active highlights are concentric with the pill's ends; controls inside `--radius` cards or dialogs use `rounded-(--radius)`. Keep tooltips inside the window (`placement="bottom"` on top bars).
- **HUD visibility**: only `src/hud.ts` decides whether reader controls show (Apple Books model). Edge hover reveals them and keyboard navigation hides them; page clicks, pointer page turns, panning and zooming must not toggle them; hovering controls, scrubbing or an open HUD menu/popover must hold them visible.
- **Escape & keyboard**: Escape unwinds one layer at a time (dialog → overlay → text selection → close the window in either windowed or full-screen mode, in both the reader and the placeholder window). Full screen is toggled with `F` / View menu / window controls and remembered across windows and launches. Every screen, including Welcome, must be keyboard-operable with a visible selection.
- **Async images**: never mount `<Image>` into a zero or 1×1 box before layout; show visible loading and error (with retry) states instead of a blank canvas.
- **Dock menu (macOS)**: built by `src/dockMenu.ts` and kept reactive to `recentBooks()`; keep quick-open actions (`Open File…`, `Open Folder…`, `New Window`) and the recent-books section working even when no window is open.

## Coding Conventions

1. **Comments**: minimal, English only, explaining why rather than what; no issue/PR numbers or change history.
2. **Git-facing text**: commit messages, PR titles/bodies and review comments are in English. Never add `Co-Authored-By` trailers.
3. **Semantic commits**: every commit subject follows Conventional Commits (`<type>(<scope>): <imperative summary>`, types `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`; lowercase, no trailing period).
4. **Rust**: edition 2024; the toolchain is pinned in `rust-toolchain.toml` (bump it deliberately and fix any new lints in the same commit). CI requires `cargo fmt --all -- --check` and `cargo clippy --workspace --exclude mareader-epub --exclude mareader-reflow --all-targets --locked -- -D warnings` (run at the repo root) to pass.
5. **Tests**: assert observable behavior, not internal layout. Keep `tests/fixtures/sample.cbz` deterministic via `make fixtures`.
6. **Dependencies**: prefer pure-Rust crates so macOS (arm64/x86_64), Windows (MSVC) and Linux (GNU) build without extra system libraries.
7. **Vendored code**: `crates/mareader-*` and `assets/fonts/` are vendored from `codewiththiha/mareader` (rev `df196f0`, MIT; fonts SIL OFL 1.1). Keep local edits minimal and documented in each crate's `Cargo.toml` header, and preserve the `LICENSE` / `OFL-*.txt` files.

## Versioning and Releases

- `nsh.json` holds `version` (semver) and `build` (monotonically increasing). Bump only when the user explicitly asks, via `make bump` / `make minor` / `make major`, as a dedicated `chore: bump version to x.y.z` commit.
- Pushing an `nsh.json` version bump to `main` triggers `.github/workflows/release.yml`: it skips an existing `v<version>`, otherwise builds macOS (arm64, x86_64), Windows (x64) and Linux (x64, arm64), signs `latest.json`, and publishes the GitHub release.
- macOS update archives must be created from the final signed (and when notarized, stapled) `.app`.
- Never commit signing secrets (`keys/*.secret`, Apple certificates or API keys). Rotating `NSH_UPDATE_KEY` requires updating `updater.publicKey` in `nsh.json`.
