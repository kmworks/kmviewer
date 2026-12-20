# AGENTS.md

Rules for working in this repository. They apply to humans and agents alike.

## Project

**kmviewer** is a fast, native local comic reader for macOS, Windows and Linux, built with [Native Shell (NSH)](https://nsh.dev) (`v0.10.1`): TSX screens over a Rust comic engine (`ext/kmviewer-native`). Phase 1 reads local archives and image folders without a library manager; PDF and EPUB are Phase 2.

## Commands

All day-to-day tasks go through the `Makefile` (wrapping `nsh` from `~/.nsh/bin`):

```bash
make check          # cargo check + TypeScript check against generated .nsh/types
make build          # bundle TSX into .nsh/out
make test           # Rust unit tests + headless TSX tests (nsh test)
make test-macos     # regenerate fixtures and run App.test.tsx on the real macOS AppKit backend
make run            # run on macOS (nsh run --target macos)
make package-macos  # ad-hoc signed dist/kmviewer.app + dist/kmviewer_arm64.dmg + update archive
make fixtures       # regenerate tests/fixtures/sample.cbz and /tmp/kmviewer-demo.cbz
make bump           # patch bump in nsh.json (also increments build); make minor / make major
```

Run `make check`, `make build` and `make test` after code changes. For visible UI changes, also run `make test-macos` and inspect screenshots from the macOS backend (`nsh test --target macos` with `app.screenshot(...)`).

## Layout

```text
App.tsx                      # Entry: Window, application menu, CLI args, Open With, drag-and-drop, updater prompt
App.test.tsx                 # End-to-end headless / macOS tests over the real Rust crate
nsh.json                     # App manifest: id, version, build, icon, fileTypes, updater, ext dependencies
theme.json                   # Semantic color tokens (light & dark cssVars); the only place for raw colors
DESIGN.md                    # Design standards and per-screen motion inventory
assets/                      # icon.svg (source) and icon.png (1024x1024, rendered via rsvg-convert)
src/
  store.ts                   # App store: private signals + exported readers/actions
  spread.ts                  # Pure spread grouping and RTL visual order
  spread.test.tsx            # Unit tests for spread math
  ui/                        # App-owned styled controls wrapping nsh/base (tokens, Icon, Button, Slider, Surface, Dialog)
  components/                # WelcomeView, ReaderView, PagedViewport, ContinuousViewport, PageImage, ReaderHud, GoToPageDialog
ext/kmviewer-native/         # Rust nshm crate (#[native_module("kmviewer-native")])
  src/archive.rs             # CBZ/ZIP, CBR/RAR, CB7/7Z, CBT/TAR and folder readers; page extraction and cache pruning
  src/natural.rs             # Natural page-name ordering
  src/store.rs               # Persistent JSON state (per-book progress, defaults, recent books)
  src/lib.rs                 # Exported Comic module and ComicBook class (TS types generated from doc comments)
packaging/macos/             # notarize.sh (notarytool + stapler) and make_dmg.sh (DMG with /Applications)
scripts/                     # bump.py (semver + build bump) and make_fixtures.py (deterministic CBZ fixtures)
.github/workflows/           # ci.yml (check/build/test + macOS test) and release.yml (bump-triggered 5-target release)
keys/update.pub              # Public half of the updater signing key (keys/*.secret is gitignored, never commit it)
```

## Architecture and Boundaries

- **TSX owns presentation and screen state; Rust owns files, archives, caching and persistence.** Keep the boundary in `ext/kmviewer-native/src/lib.rs` typed and documented: every exported item needs a `///` doc comment (TS declarations in `.nsh/types/kmviewer-native.d.ts` are generated from them; undocumented exports warn on every build).
- **Never block the NSH engine thread in Rust.** Archive I/O, decompression and header probing run inside `nsh_core::prelude::blocking(...)`. Opening a book only indexes entry names; pages extract on demand into the per-book cache folder, and a single coalescing worker thread prefetches nearby pages.
- **Do not decode page pixels in Rust for display.** Rust hands local file paths to `<Image src={path} />`; NSH decodes natively (ImageIO / WIC / glycin) with view-sized downsampling and GPU caching. Rust only probes pixel dimensions from headers (`imagesize`) for spread and continuous-scroll layout.
- **One owner per piece of state.** `src/store.ts` keeps signals private and exports reader functions and actions. Do not manually `dispose()` a `ComicBook` while async calls may be in flight; `Instance<Self>` keeps it alive until tasks finish, and Rust methods guard `this.is_disposed()`.
- **New formats (Phase 2 PDF / EPUB)** plug in behind the archive boundary in `archive.rs` / `lib.rs`: image-based sources return local image files like archive pages; reflowable EPUB gets its own reader surface (WebView) rather than leaking HTML into paged mode.

## NSH Rules

- **Look APIs up before using them.** `.nsh/types/` (generated by `nsh check`) is authoritative for TSX; the resolved `nsh-*` crate source for Rust. Do not invent props or imports by analogy with React/DOM. TSX has no DOM, Node or npm packages.
- **Components run once.** Read signals and props inside JSX expressions or closures, never destructured in the component body or parameter list.
- **No signal writes inside `effect`.** Derive values with `computed` / `linkedSignal`, or write in event handlers.
- **Tokens only for colors.** Raw hex/rgb/hsl values and palette classes belong only in `theme.json`; UI code uses semantic classes (`bg-reader-canvas`, `text-reader-foreground`, `bg-primary`, ...) or `token("...")`.
- **Features compose `src/ui/`.** Wrap `nsh/base` controls in `src/ui/` with variants and sizes instead of restyling base controls inside feature components. Style every part (`Slider` track/indicator/range/thumb, tooltips as `<Tooltip>` elements).
- **Icons are Lucide vectors** drawn through `src/ui/Icon.tsx`, never text glyphs or emoji.
- **Text lives inside `<Text>`.** Literals or values directly inside `<View>` are build errors or render nothing.
- **Keep `DESIGN.md` in sync** when adding a screen or changing its motion inventory.

## Coding Conventions

1. **Comments**: minimal, English only, explaining why rather than what; no issue/PR numbers.
2. **Git-facing text**: commit messages, PR titles/bodies and review comments are always in English. Never add `Co-Authored-By` trailers.
3. **Semantic commits**: every commit subject follows Conventional Commits — `<type>(<optional scope>): <imperative summary>` (`feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`), lowercase summary, no trailing period. Example: `feat: add continuous scroll viewport`, `fix: reset pan when switching spreads`, `ci: cache cargo builds per target`.
4. **Rust**: edition 2024 (`gen` is a reserved keyword). Keep `cargo check --all-targets` warning-free and add unit tests for archive, ordering and store logic.
5. **Tests**: pin observable behavior (page counts, order, labels, navigation outcomes, persisted progress), not internal layout details. Regenerate fixtures with `make fixtures`; `tests/fixtures/sample.cbz` is deterministic.
6. **Dependencies**: prefer pure-Rust crates so macOS (arm64/x86_64), Windows (MSVC) and Linux (GNU) all build without extra system libraries. `unrar` compiles C via `cc` only.

## Versioning and Releases

- `nsh.json` holds `version` (semver) and `build` (monotonically increasing integer). Never edit them by hand for a release; use `make bump` (patch, default), `make minor` or `make major`.
- Bump the version only when the user explicitly asks, as its own dedicated commit (`chore: bump version to x.y.z`).
- Pushing an `nsh.json` change to `main` triggers `.github/workflows/release.yml`: if release `v<version>` does not exist yet, it builds macOS (arm64, x86_64), Windows (x64) and Linux (x64, arm64), signs `latest.json` with `NSH_UPDATE_KEY`, and publishes the GitHub release. Because rewriting history with an identical tree does not re-trigger `paths`-filtered push runs, re-run Release with `gh workflow run Release --ref main` after a force push.
- macOS releases use Developer ID signing + notarization when the `APPLE_*` secrets are present and fall back to ad-hoc signing otherwise. After notarization and stapling, the update `.tar.gz` is rebuilt from the stapled `.app` so auto-updates install the notarized bundle.
- Never commit `keys/update.secret` or any Apple signing material; rotate `NSH_UPDATE_KEY` together with `updater.publicKey` in `nsh.json` if it ever leaks.
