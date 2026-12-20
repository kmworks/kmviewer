# kmviewer Design Standards

## Targets

- **Desktop first**: macOS, Windows, Linux. Pointer + keyboard interaction, compact controls (28–32pt), native window chrome with an immersive hidden title bar while reading, native application menus and shortcuts, drag-and-drop and file associations.

## Visual Language

- **Content first**: the comic page owns the entire window. Chrome stays out of the way until summoned.
- **Surfaces**:
  - `reader-canvas`: near-black backdrop (`#08080a` dark / `#101012` light) so page whites and colors read accurately without halation. Settings can switch the reader backdrop to `reader-canvas-black`, `reader-canvas-gray`, or **Blurred** (a `blur(48px) brightness(0.45)` cover-fit copy of the current page scaled 1.2× behind the viewport).
  - `reader-hud`: floating translucent dark pills with Liquid Glass (`glassEffect: "regular"`) on Apple platforms and `backdropFilter` blur elsewhere, edged by `reader-hud-border`.
  - `background` / `card` / `muted`: used on the welcome screen, recent books list and the full-window thumbnail overview (`bg-background/95` + `backdropFilter: blur(24px)`).
  - Dialogs (`Settings`, `Go to Page`, `Password Required`, `Book Info & Notes`, `Find in Book`): `popover` surface, `border-border`, `--radius`, 360pt default width (460–480pt for Settings and Info).
- **Tokens only**: presentation code uses semantic tokens (`bg-reader-canvas`, `text-reader-foreground`, `text-reader-muted`, `bg-primary`, `bg-muted`, `border-border`, `ring`, `reader-highlight`), never raw hex.
- **Liquid Glass tint**: floating reader pills set `glassTintColor: token("reader-hud")` so their `reader-foreground` text stays legible in both light and dark system appearances.

## Typography & Spacing

- Book title: 13pt semibold, single line with tail ellipsis.
- Metadata / page counter: 12pt medium with `tabular-nums` so page numbers never jitter while turning.
- Spacing scale: 4 / 8 / 12 / 16 / 24pt. Radius: `--radius` (8px) on buttons/cards, `9999px` on floating HUD pills.

## Motion Inventory

| State change | Tool | Token / Curve |
| --- | --- | --- |
| HUD show / hide | opacity + 6pt vertical translate transition | `motion.hud` (180ms ease-out) |
| Button hover / press | `hover:` / `active:` opacity & wash | instant / 100ms |
| Page turn (single / double) | opacity fade on incoming page image (`fadeDuration`) | `motion.page` (120ms) |
| Zoom reset / double-click zoom | scale + translate transition when not dragging | `motion.zoom` (160ms ease-out) |
| Drag-to-open highlight on welcome screen | border + background token swap | 120ms |
| Dialog open / close | `Dialog` fade | platform default |
| Scrubber thumbnail preview | floating `popover` bubble above the track, follows pointer/drag | `motion.preview` (100ms) |
| Thumbnail overview | full-window blurred sheet; current spread cells outlined in `primary` | `motion.overlay` (160ms) |
| Image loupe | circular `reader-canvas` lens (`reader-hud-border` ring) tracking the pointer at 1.5–4× | none (tracks pointer directly) |
| Status notice (export / copy / hide) | floating `reader-hud` pill above the scrubber, auto-dismiss after 2.4s | `motion.hud` |
| Full screen pointer | hidden (`cursor: none`) while controls are hidden (configurable) | instant |

## Reader Tools

- **Thumbnail overview (`T` / `⌘T`)**: windowed 112×152pt page grid; hidden pages dim to 30% with an `eyeOff` badge; arrow keys + Return navigate, `Esc` closes.
- **Rotation (`⌘L` / `⌘R` / `[` / `]`, reset `\`)**: 90° steps per book; spread pairing re-evaluates landscape pages after rotation.
- **Spread alignment (`⇧←` / `⇧→` or `⌘←` / `⌘→`)**: shifts double-page pairing by one page.
- **Page actions**: Export Page (`⌘S`), Copy Page Image (`⇧⌘C`), Hide Page (`⌘⌫`), Book Info & Notes (`⌘I`), Filename Encoding submenu, Show in File Manager.
- **Live Text (macOS)**: pointer turns into an I-beam over recognized text; click selects one line, drag draws a `primary/20` marquee with `primary` border and selects every intersecting line (`primary/35`). A floating action pill (Copy / Speak / Clear) appears above the scrubber.
- **Find in Book (`⌘F`, macOS)**: centered floating glass pill (`440pt`) with an uncontrolled search field, scan progress / `n of total` counter, previous / next chevrons and close. Matching lines highlight in `reader-highlight/45`.
- **Windows**: one `ReaderStore` per `<Window>` (provided via `ReaderContext`); `⌘N` opens a new window, the Window menu lists open books, and open books are restored on launch when enabled.

Reduced motion: disable translate/scale transitions and keep instant state swaps.
