# kmviewer Design Standards

## Targets

- **Desktop first**: macOS, Windows, Linux. Pointer + keyboard interaction, compact controls (28–32pt), native window chrome with an immersive hidden title bar while reading, native application menus and shortcuts, drag-and-drop and file associations.

## Visual Language

- **Content first**: the comic page owns the entire window. Chrome stays out of the way until summoned.
- **Surfaces**:
  - `reader-canvas`: near-black backdrop (`#08080a` dark / `#101012` light) so page whites and colors read accurately without halation.
  - `reader-hud`: floating translucent dark pills with Liquid Glass (`glassEffect: "regular"`) on Apple platforms and `backdropFilter` blur elsewhere, edged by `reader-hud-border`.
  - `background` / `card` / `muted`: used on the welcome screen and recent books list.
- **Tokens only**: presentation code uses semantic tokens (`bg-reader-canvas`, `text-reader-foreground`, `text-reader-muted`, `bg-primary`, `bg-muted`, `border-border`, `ring`), never raw hex.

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

Reduced motion: disable translate/scale transitions and keep instant state swaps.
