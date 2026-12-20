# AGENTS.md

Rules that must not be violated when working in this repository. For implementation details, read the code.

## Project

**kmviewer** is a native local comic reader for macOS, Windows and Linux, built with [Native Shell (NSH)](https://nsh.dev) (`v0.10.1`): TSX screens over a Rust comic engine (`ext/kmviewer-native`). Scope is local reading without a library manager; PDF and EPUB are planned behind the same source boundary.

## Commands

All builds and checks go through the `Makefile` (wrapping `nsh` from `~/.nsh/bin`):

```bash
make check          # cargo check + TypeScript check against generated .nsh/types
make build          # bundle TSX into .nsh/out
make test           # Rust unit tests + headless TSX tests
make test-macos     # regenerate fixtures and run App.test.tsx on the macOS AppKit backend
make run            # run on macOS
make package-macos  # local ad-hoc .app, DMG and update archive in dist/
make fixtures       # regenerate deterministic test fixtures
make bump           # patch version bump in nsh.json (+1 build); make minor / make major
```

After code changes run `make check`, `make build` and `make test`. For UI changes, also run `make test-macos` and inspect macOS screenshots (`app.screenshot(...)` under `--target macos`); headless tests do not verify appearance.

## Architecture and Boundaries

- **Ownership**: TSX owns presentation and screen state; Rust owns files, archives, extraction cache and persistence. Every item exported from `ext/kmviewer-native` must have a `///` doc comment (TS declarations are generated from them).
- **Engine thread**: never block it in Rust. Archive I/O, decompression and header probing run inside `nsh_core::prelude::blocking(...)`. Opening a book only indexes entry names; pages extract on demand and prefetch on a coalescing worker.
- **Image decoding**: Rust never decodes page pixels for display. It hands local file paths to `<Image>` so NSH decodes natively, and only probes header dimensions (`imagesize`) for spread and scroll layout.
- **State**: one owner per piece of state. `src/store.ts` keeps signals private behind reader/action functions. Do not manually `dispose()` a `ComicBook` that may still have in-flight async calls.
- **Formats**: new image-based sources (PDF, fixed-layout EPUB) plug into `archive.rs` and return local page files like archives; reflowable EPUB uses its own WebView reader surface.

## NSH Rules

- **No invented APIs**: `.nsh/types/` is authoritative for TSX, resolved `nsh-*` crate sources for Rust. TSX has no DOM, Node or npm packages.
- **Components run once**: read signals and props inside JSX expressions or closures; never destructure props in the body or parameter list.
- **No signal writes in `effect`**: derive with `computed` / `linkedSignal`, or write in event handlers.
- **Token colors only**: raw color values live only in `theme.json`; views use semantic classes or `token("...")`.
- **Compose `src/ui/`**: features use styled wrappers over `nsh/base` from `src/ui/`, never restyled base controls or pressable `View` substitutes. Style every part; tooltips are `<Tooltip>` elements.
- **Icons**: Lucide vectors through `src/ui/Icon.tsx`, never text glyphs or emoji.
- **Text**: strings and numbers render only inside `<Text>`.
- **Design system**: update `DESIGN.md` (tokens and motion inventory) with any screen or motion change.

## Coding Conventions

1. **Comments**: minimal, English only, explaining why rather than what; no issue/PR numbers or change history.
2. **Git-facing text**: commit messages, PR titles/bodies and review comments are in English. Never add `Co-Authored-By` trailers.
3. **Semantic commits**: every commit subject follows Conventional Commits (`<type>(<scope>): <imperative summary>`, types `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`; lowercase, no trailing period).
4. **Rust**: edition 2024; keep `cargo check --all-targets` warning-free.
5. **Tests**: assert observable behavior, not internal layout. Keep `tests/fixtures/sample.cbz` deterministic via `make fixtures`.
6. **Dependencies**: prefer pure-Rust crates so macOS (arm64/x86_64), Windows (MSVC) and Linux (GNU) build without extra system libraries.

## Versioning and Releases

- `nsh.json` holds `version` (semver) and `build` (monotonically increasing). Bump only when the user explicitly asks, via `make bump` / `make minor` / `make major`, as a dedicated `chore: bump version to x.y.z` commit.
- Pushing an `nsh.json` version bump to `main` triggers `.github/workflows/release.yml`: it skips an existing `v<version>`, otherwise builds macOS (arm64, x86_64), Windows (x64) and Linux (x64, arm64), signs `latest.json`, and publishes the GitHub release.
- macOS update archives must be created from the final signed (and when notarized, stapled) `.app`.
- Never commit signing secrets (`keys/*.secret`, Apple certificates or API keys). Rotating `NSH_UPDATE_KEY` requires updating `updater.publicKey` in `nsh.json`.
