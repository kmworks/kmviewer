# kmviewer Design Standards

kmviewer is a local comic and ebook reader: comics (CBZ/CBR/CB7/CBT/LHA/folders/comic EPUB), PDF and text EPUB share one window, HUD and settings model.

## Targets

- **Desktop first**: macOS, Windows, Linux. Pointer + keyboard interaction, compact controls (28–32pt), an Apple Books-style hidden title bar (`titleBar: { style: "hidden" }`) where content fills the window to its top edge while system window controls float at the corner (`titleBar().left` / `.right` reserve their space; hidden by the OS in full screen), native application menus and shortcuts, drag-and-drop and file associations.
- **Corner alignment**: window-corner controls keep equal vertical and horizontal insets — macOS traffic lights sit at `controlsOffset: { x: 21, y: 21 }` (equal 21pt insets, centered at `y = 28`), and all floating reader chrome uses a uniform 10pt inset from the window edges so the 36pt top capsules center on the same `y = 28` line and the top-right capsule's top and right margins match.

## Visual Language

- **Content first**: the comic page owns the entire window. Chrome stays out of the way until summoned.
- **Surfaces**:
  - `reader-canvas`: near-black backdrop (`#08080a` dark / `#101012` light) so page whites and colors read accurately without halation. Settings can switch the reader backdrop to `reader-canvas-black`, `reader-canvas-gray`, `reader-canvas-white`, `reader-canvas-sepia` (warm paper `#f4ecd8`; pages multiply onto it via `mixBlendMode: "multiply"`), or **Blurred** (a `blur(48px) brightness(0.45)` cover-fit copy of the current page scaled 1.2× behind the viewport).
  - Optional **Controls gradient** scrims (`from-reader-canvas-black/60 via-reader-canvas-black/20 to-transparent`, 112pt top / 120pt bottom) fade with the HUD pills for legibility over bright pages.
  - Floating reader chrome (top capsules, tall edge paging tabs, bookmark circle, Find bar, selection pill): untinted Liquid Glass (`glassEffect: "regular"`, `"regular interactive"` on standalone buttons) so it follows the system appearance like Apple Books — light frosted glass with dark `popover-foreground` icons in light mode, smoked glass with light icons in dark mode — over a `popover/45–60` fill with `border-border/60` and `backdropFilter` blur as the non-glass fallback.
  - In-app popups (**More** menu and **Display** popover): Liquid Glass (`glassEffect: "regular"` + `backdropFilter: blur(24px)`) over a translucent `popover/75–80` surface so the page refracts softly through them.
  - `background` / `card` / `muted`: used on the welcome screen, recent books list and the full-window thumbnail overview (`bg-background/95` + `backdropFilter: blur(24px)`).
  - Dialogs (`Settings`, `Go to Page`, `Password Required`, `Book Info & Notes`, `Find in Book`): `popover` surface, `border-border`, `--radius`, 360pt default width (460–480pt for Settings and Info).
- **Tokens only**: presentation code uses semantic tokens (`bg-reader-canvas`, `text-reader-foreground`, `text-reader-muted`, `bg-primary`, `bg-muted`, `border-border`, `ring`, `reader-highlight`), never raw hex.
- **Adaptive glass**: floating reader chrome leaves `glassTintColor` unset so the glass and its `popover-foreground` icons adapt to the system appearance together; text drawn directly on the reading backdrop (persistent title, EPUB footer) instead follows the backdrop's lightness (`reader-foreground` / `reader-muted` on dark canvases, `foreground` / `muted-foreground` on light EPUB paper or white/sepia backdrops).
- **Shape consistency**: controls inside a capsule surface (`HudPill`, Find bar, text-selection pill) use `rounded-full` with `borderCurve: "continuous"`, and the capsule uses symmetric padding (`p-1` on top pills / Find / selection pill, `p-1.5` on the bottom scrubber) so hover and active highlights are concentric with its rounded ends. Controls on `--radius` cards and dialogs use `rounded-(--radius)`. Tooltips on top-bar controls open below (`placement="bottom"`) so they stay inside the window.

## Typography & Spacing

- Book title: 13pt semibold, single line with tail ellipsis.
- Metadata / page counter: 12pt medium with `tabular-nums` so page numbers never jitter while turning.
- Spacing scale: 4 / 8 / 12 / 16pt. Radius: `--radius` (8px) on cards/dialogs/buttons, `9999px` on floating HUD pills and the controls inside them.

## Motion Inventory

Shared primitives live in `src/ui/Motion.ts` and `src/ui/tokens.ts`: `enterMotion(preset)` plays a native mount entrance (`fade`, `rise`, `drop`, `popover`, `sheet`, `bubble`; `popover` and `bubble` run on `popoverSpring`, the rest on `curves.out`), and `animatePresence()` fades views in and out natively via `LayoutAnimation` when overlays mount or unmount. Because `enterMotion` binds `opacity` and `transform` inline, views that also scale on hover/press/drag place it on a wrapper view. All native transitions and motions honor the system reduced-motion setting.

| State change | Tool | Token / Curve |
| --- | --- | --- |
| Welcome ↔ Reader (open / close book) | `animatePresence` cross-fade | 220ms in / 140ms out |
| Welcome screen hero, Recent section and cards | staggered `enterMotion("rise")` (cards cap their delay after the 7th) | `motion.welcome` (260ms) + `motion.stagger` (32ms), `curves.out` |
| Recent card hover / keyboard selection / press | border, background, opacity, lift (`hover:-translate-y-0.5`) and `active:scale-[0.97]` | 140ms `curves.out` |
| Drag-to-open highlight on welcome screen | border + background + 1.01× zone scale, 1.12× icon badge | 160–200ms `curves.out` |
| HUD show / hide (glass pills, circle buttons & scrims) | opacity + 8pt translate transition (vertical for top/bottom chrome, horizontal for edge chevrons) | `motion.hud` (180ms `curves.out`) |
| Button / icon-button / page-counter hover & press | `hover:` wash + `active:scale-[0.96]` | `motion.press` (100ms `curves.standard`) |
| Switch toggle | track color fade + thumb slide with `active:scale-x-110` stretch | 140ms `curves.standard` / `spring(520, 32)` |
| Segmented control & Settings sidebar selection | background, label color and `active:scale-[0.97]` | `motion.press` (`curves.standard`) |
| Tooltip show / hide | `startingClass` / `endingClass` opacity + 95% scale | 100ms ease-out |
| Display popover / Find bar | `enterMotion("popover")` (fade, −6pt drop, 97% scale from trigger edge) + `animatePresence` exit | `motion.popover` (200ms) / `popoverSpring` |
| More (`⋯`) action menu (`src/ui/Menu.tsx`) | `nsh/base` `Menu` `popupStartingClass` / `popupEndingClass` (fade, −4pt drop, 97% scale); item hover/focus wash | `motion.popover` (200ms `curves.out`) / `motion.press` |
| Scrubber thumbnail preview | `enterMotion("bubble")` on appear; outer `translateX` glides along the track; `animatePresence` on leave | `motion.preview` (100ms) / `motion.glide` (110ms) |
| Thumbnail overview & EPUB Contents sheet | `enterMotion("sheet")` (fade + 98.5% scale) + `animatePresence` exit; tab switches cross-fade | `motion.overlay` (160ms) |
| Thumbnail cells, background & EPUB theme swatches | border color, `hover:scale-[1.03]`, `active:scale-[0.97]`; hidden-page dim fades | 140ms `curves.out` / `motion.toast` |
| Settings & Contents tab switches | `animatePresence` content cross-fade | `motion.overlay` (160ms) |
| Quiet zoom reset pill / hint pill | `enterMotion("rise")` on appear; bottom progress bar `scaleX` animates | `motion.toast` (180ms) / `motion.hud` |
| Status notice, text-selection pill, app overlays | `enterMotion("rise" / "bubble" / "drop")` on appear; notice fades out via `animatePresence` | `motion.toast` / `motion.popover` |
| EPUB footnote bubble & link hover preview (0.4 s rest) | anchored `<Overlay>` (`top`, flips to `bottom` near edges), `enterMotion("bubble")` | `motion.popover` |
| EPUB illustration viewer | full-window blurred `<Overlay>`, `enterMotion("fade")` + `animatePresence` exit | `motion.overlay` (160ms) |
| Invalid password / page number | `shake` attention motion on the field | `motions.shake` |
| Reader backdrop & EPUB theme color | `background-color` transition; blurred backdrop image cross-fades | `motion.backdrop` (240ms `curves.standard`) |
| Live Text highlight match ↔ selected | `background-color` transition | `motion.press` |
| Page turn · Cover (default) | outgoing page slides off with elevated `shadow-2xl` over the stationary incoming page; backward slides the previous page in on top | `motion.pageTurn` (260ms ease-out) |
| Page turn · Scroll | outgoing and incoming pages translate together as a continuous strip | `motion.pageTurn` (260ms ease-out) |
| Page turn · Refresh | incoming page revealed by a soft 6-stop `mask-image` gradient band (16% of width, ≥48pt) sweeping from the incoming edge | `motion.pageBlend` (240ms ease-in-out) |
| Page turn · Fade | incoming page cross-fades in place (`opacity` 0 → 1) | `motion.pageBlend` (240ms ease-in-out) |
| Page turn · None / reduced motion | instant swap (jumps > 1 spread also swap instantly) | none |
| Interactive drag turn / boundary rubber-band | pointer-driven transform / opacity / mask progress; release past 18% width or 500 pt/s commits, else settles back; 0.2× resistance at book ends | `motion.pageGesture` (200ms ease-out) |
| Zoom reset / double-click zoom | scale + translate transition when not dragging | `motion.zoom` (160ms ease-out) |
| Dialog open / close | `Dialog` fade | platform default |
| Image loupe | circular `reader-canvas` lens (`reader-hud-border` ring) tracking the pointer at 1.5–4× | none (tracks pointer directly) |
| Full screen pointer | hidden (`cursor: none`) after 2s of pointer idle while controls are hidden (configurable); any movement restores it without revealing controls | instant |

## Reader Chrome & Keyboard

- **Controls visibility** (`src/hud.ts`, one controller per window, Apple Books model): moving the pointer into the top 64pt, bottom 96pt or left/right 48pt edge strips reveals the interactive controls for as long as it stays there; leaving the strips (or the window) hides them after a 0.45s grace. Moving across the page itself never reveals them, and clicking the page never toggles them (there is no click, `H` / `Tab` or menu toggle). Keyboard navigation hides them immediately until the pointer next enters an edge strip. Hovering any capsule or chevron, dragging the scrubber, or an open HUD menu / Display popover holds them visible. Opening a book reveals them briefly (2.2s). In full screen, **Always show controls** keeps them up.
- **Persistent quiet info**: the centered book title + chapter / page subtitle below the title bar stays visible whether controls are shown or hidden. Comics and PDFs show a KMReader-style page number badge (`reader-canvas-black/60`, 6pt radius, white 11pt semibold tabular numerals) at each page's bottom outer corner (outer edges in double spreads, trailing edge in single page / continuous scroll; bottom rather than top because a full-bleed page's top corners sit under the hidden title bar's window controls); text EPUBs show a quiet centered footer page label while controls are hidden. Both follow **Show page number** (default on, in Settings → Comics & PDF → Appearance and the comic Display popover).
- **Escape ladder**: modal dialog → thumbnail overview / Find bar → Live Text selection → exit full screen → close the book (windowed mode only). Closing a book while in full screen also exits full screen.
- **Welcome screen**: clears the hidden title bar (`titleBar().height`) so window controls never overlap content; `O` opens a file, `⇧O` opens a folder, arrow keys move a `border-primary` selection across Recent cards and `Return` / `Space` opens the selection.

## Reader Tools

- **Page deck & preloading**: paged layouts keep three physical slots mounted whose roles (previous / current / next) rotate around `centerSlot` (`src/transition.ts`), so a finished turn promotes the already-drawn incoming page in place — only the off-screen third slot loads the new neighbor — and turns never remount the visible page or flash. Turning triggers a two-stage warm-up: Rust extracts a forward-first window (`Low Memory` 1 back / 3 ahead, `Balanced` 3 / 5, `Fast Turns` 5 / 7) and reports probed header sizes, then TSX calls `Image.prefetch(path)` in priority order and prunes paths outside the keep window.
- **Desktop zoom**: trackpad pinch and `Ctrl`/`⌘` + scroll zoom around the pointer; `⌘+` / `⌘−` / `⌘0` and the Display popover stepper adjust zoom; double-click toggles Fit ↔ 2× at the pointer (configurable); zoomed or overflowing pages show `grab` / `grabbing` cursors and pan by dragging or scrolling, turning at the vertical scroll edge.
- **Layouts**: `Single` (`1`), `Auto` (`4`, pairs only pages confirmed portrait), `Double` (`2`, pairs unless landscape) and `Scroll` (`3`, vertical continuous with configurable column width 50–100% and page gap).
- **Thumbnail overview (`T` / `⌘T`)**: windowed 112×152pt page grid; hidden pages dim to 30% with an `eyeOff` badge; arrow keys + Return navigate, `Esc` closes.
- **Rotation (`⌘L` / `⌘R` / `[` / `]`, reset `\`)**: 90° steps per book; spread pairing re-evaluates landscape pages after rotation.
- **Spread alignment (`⇧←` / `⇧→` or `⌘←` / `⌘→`)**: shifts double-page pairing by one page.
- **Page actions**: Export Page (`⌘S`), Copy Page Image (`⇧⌘C`), Hide Page (`⌘⌫`), Book Info & Notes (`⌘I`), Filename Encoding submenu, Show in File Manager.
- **Live Text & PDF text**: text PDFs read their embedded text layer directly on every platform (no OCR); image archives and scanned PDFs without text use on-device Vision OCR on macOS. The pointer turns into an I-beam over text; click selects one line, drag draws a `primary/20` marquee with `primary` border and selects every intersecting line (`primary/35`). While the pointer rests on selectable text the horizontal drag-to-turn pan stands down so drags select instead of turning pages (dragging from the margins still turns). A floating action pill (Copy / Speak / Clear) appears above the scrubber once the selection drag is released.
- **RTL scrubber**: in right-to-left reading, the page scrubber mirrors (page 1 at the right end, last page at the left) and its paging buttons mirror with it so each chevron points where the thumb moves, matching `←` = next / `→` = previous.
- **Find in Book (`⌘F`)**: centered floating glass pill (`440pt`) with an uncontrolled search field, scan progress / `n of total` counter, previous / next chevrons and close. Matching lines highlight in `reader-highlight/45`. Text PDFs and EPUBs search their real text on every platform; comic archives use Vision OCR on macOS.
- **GPU page rendering (EPUB & PDF)**: text and rich fixed-layout EPUBs (`crates/mareader-epub` / `crates/mareader-reflow`, vendored MIT) are typeset onto a fixed A4 card, and PDFs rasterize on demand (`hayro`) into device-pixel tiles culled to the viewport. Both hand theme-neutral RGBA to a `wgpu` view (`kmviewer/raster-page` via `nsh-gpu`, bounded in-memory LRU, no PNG cache) whose fragment shader maps greys onto theme paper/ink (`epub-day-*`, `epub-sepia-*`, `epub-night-*` tokens; PDFs follow the reader backdrop style) while preserving hue, sparing book pictures and colour emoji, and adding subtle paper grain. Theme and backdrop changes only update shader uniforms; window resizes never re-typeset; typography changes re-typeset while keeping the reading anchor; zooming rasterizes at a higher scale so vector text stays sharp. There is no bitmap fallback: machines without a GPU show an unavailable notice. Image comics (CBZ/CBR/CB7/CBT/LHA/folders/comic EPUB) keep NSH's native `<Image>` decoding.
- **Continuous scroll**: image comics stack pages with `webtoonPageGap`; EPUBs render each page's stream band (`book.bands()`) edge to edge with no gap, scaled so the whole card fits the column width and type matches paged mode.
- **Text selection & links**: EPUB and text PDF pages expose per-character boxes, so dragging selects character by character across lines (snapping through line gaps and past line ends to the nearest caret), double-click selects a word (one glyph for CJK), triple-click selects the paragraph, and Copy rejoins wrapped lines (mending hyphenated words). Links show a pointer cursor; resting 0.4 s on an internal link opens a preview card (page thumbnail, number and opening words); footnotes open in a bubble anchored to their mark with a jump button; clicking an EPUB illustration opens it full size. `T` opens the Contents sheet (**Contents / Bookmarks / Pages** for both EPUB and PDF).
- **Reader HUD organization** (Apple Books layout, shared by comics, PDF and EPUB): a **top-left capsule** holds Close, Contents / Thumbnails and **Display**; the **top-right capsule** holds Find (when text is available), Loupe (comics only, `zoomIn` icon) and More (`⋯`), with a **standalone glass bookmark circle** beside it for EPUB and PDF (full screen stays on the window controls, `F` and the View menu). **Glass edge tabs** (`‹` / `›` in tall 32×80pt `HudGlassButton` capsules, mirrored in RTL, hidden in continuous scroll) turn single pages. A **slim bottom scrubber capsule** (480pt) keeps jump-to-end / chapter buttons, the slider and the page-label button. The **Display** popover (`332pt`, `popover` surface, anchored under the top-left capsule) holds Layout / Direction / Page transition / Fit / Zoom / Show page number / Cover alone / Rotation / Background swatches for comics and Theme swatches / Flow / Pages per view / Page transition / Font size / Line height / Margins / Font / Alignment for EPUBs. Page actions, Filename Encoding (cascading submenu with checkmarks), Book Info, Show in File Manager and Settings live in **More**, an in-app `ActionMenu` (`src/ui/Menu.tsx` over `nsh/base` `Menu`: `popover` surface, `border-border`, `--radius`, Lucide icons, platform shortcut hints) so toolbar menus match the Display popover instead of the OS menu; right-click context menus, the application menu and the Dock menu stay native. Opening **Display** or **More** closes the other, and trigger tooltips hide while their popup is open.
- **Settings (`⌘,`)**: `660pt` dialog with a `148pt` sidebar (**General**, **Comics & PDF**, **Books (EPUB)**). Comics & PDF groups **New Books** defaults, **Page Turn** (transition, animation, edge-click paging, two-finger swipe), **Appearance** (page number badge, progress bar, page shadow, controls gradient), **Zoom** (double-click zoom, constrain scaling), **Continuous Scroll** (page width, page gap), **Performance** (preload profile) and **Loupe**. Fonts are chosen in a filterable `EPUB Font` dialog (bundled + installed families).
- **Windows**: one `ReaderStore` per `<Window>` (provided via `ReaderContext`); `⌘N` opens a new window, the Window menu lists open books, and open books are restored on launch when enabled.
- **Dock menu (macOS)**: `Open File…`, `Open Folder…`, `New Window`, then a `Recent` section with the 10 most recent books (`No Recent Books` when empty), kept in sync with `recentBooks()` via `src/dockMenu.ts`.

Reduced motion: disable translate/scale transitions and keep instant state swaps.
