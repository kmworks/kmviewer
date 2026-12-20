# kmviewer

A fast, native local comic reader built with [Native Shell (NSH)](https://nsh.dev) — TSX screens over a Rust comic engine (`ext/kmviewer-native`).

## Phase 1 Features

- **Formats**: CBZ / ZIP, CBR / RAR, CB7 / 7Z, CBT / TAR, and image folders (natural page ordering, junk entries like `__MACOSX` and `._*` skipped).
- **Open anywhere**: file picker (`⌘O` / `Ctrl+O`), folder picker (`⇧⌘O` / `Ctrl+Shift+O`), drag-and-drop onto the window, command-line argument, and OS file associations.
- **Reading modes**:
  - Single page (`1`)
  - Double page (`2`) — cover stands alone (configurable) and wide landscape pages automatically span a full screen
  - Continuous vertical scroll (`3`) — native zoomable scroll view with windowed rendering from header-probed page dimensions
- **Direction**: Right-to-left (manga, default) and Left-to-right (`R`), applied consistently to spreads, arrow keys, and click zones.
- **Fit & zoom**: Fit Page / Width / Height / Original, trackpad pinch and `Ctrl`/`⌘` + wheel zoom around the pointer, drag panning, double-click zoom (`2.5×`), edge-scroll page turning in Fit Width.
- **HUD**: auto-hiding floating top and bottom bars (Liquid Glass on Apple platforms), page scrubber, Go to Page (`⌘G` / `Ctrl+G`), full screen (`F`), native application menus and context menu.
- **Persistence**: per-book reading progress and reader settings, plus recent books with cover thumbnails and progress bars.
- **Performance**: opening only indexes entry names; pages extract on demand into an LRU-bounded disk cache (512 MB) with a coalescing background prefetch worker (±3 pages), while NSH decodes images natively (ImageIO / WIC / glycin).

PDF and EPUB (image-based and reflowable) are planned for Phase 2 behind the same source boundary.

## Development

Requires the [`nsh` CLI](https://nsh.dev/docs/installation) and a Rust toolchain.

```sh
nsh check                 # cargo check + TypeScript check against generated types
nsh build                 # bundle TSX
nsh test                  # cargo unit tests + headless TSX tests
nsh test --target macos   # run TSX tests on the real macOS backend
nsh run --target macos    # run the app
nsh run --target macos -- /path/to/book.cbz
```

Generate test fixtures (and an optional demo comic):

```sh
python3 scripts/make_fixtures.py /tmp/kmviewer-demo.cbz
```

## Layout

```text
App.tsx                      # Window, menus, file open/drop/CLI wiring
App.test.tsx                 # End-to-end headless/macOS tests
theme.json                   # Semantic color tokens (light & dark)
DESIGN.md                    # Design standards and motion inventory
src/
  store.ts                   # Reader state and actions
  spread.ts                  # Spread grouping and RTL visual order
  ui/                        # App-owned styled controls over nsh/base
  components/                # WelcomeView, ReaderView, PagedViewport, ContinuousViewport, ReaderHud, GoToPageDialog
ext/kmviewer-native/         # Rust nshm crate: archives, cache/prefetch, persistent store
tests/fixtures/sample.cbz    # Deterministic test archive
```
