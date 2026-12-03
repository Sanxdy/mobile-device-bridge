# Button hierarchy — spec and review (Mobile Device Bridge)

Status: **shipped in `index.html`, reviewed 2026-12-02.** Scope: left rail, stream header, file panel.
Original report: action buttons and preset filter buttons looked the same, so it was unclear which
control opens a section, which runs something, and which only filters the stream.

## Final rule

Five families, each with a different shape, weight or fill. Shape carries the message first.

| Family | Examples | Shape | Rest fill | Type |
| --- | --- | --- | --- | --- |
| **Panel** — opens a side panel | `Device panel`, `Apps` | Rectangle, 8px, full width, leading icon + `›` chevron | `var(--elevated)` + `var(--edge)` border | 12px / 600 |
| **Action** — runs now | `Rescan devices`, `Clear`, `Save log…`, `+ Save`, `Start/Stop stream` | Rectangle, `var(--radius-md)` (12px) | Transparent, 1px `var(--control)` | 11–12px / 400 |
| **Preset** — saved filter view | `Everything`, `Errors only`, `Warnings & errors` | Small chip, 6px, bookmark glyph, auto width | Transparent; selected = accent tint | 10.5px |
| **Level filter** — log severity | `All levels`, `Info`, `Debug`, `Warn`, `Error` | Pill, `var(--radius-full)` | Transparent; selected = accent tint | 11px |
| **Status** — read-only | `Android`, `Screenshot`, `running` | No border, no fill, dot + text | None | 11px, default cursor |

Read as: **filled + chevron opens a panel; outlined rectangle acts; a small marked chip is a saved
view; a pill is a severity filter; a bare dot is status.**

## What changed from the first pass

The first pass only separated panels from chips. Measured in the dark theme before the fix:
`Clear`, `Save log…`, `+ Save`, `Rescan`, `Start stream` were 28px high, `border-radius: 9999px`,
transparent, 1px `#5d6f80`, 11px/400 — the same pill as an unselected chip (23px, same border, same
type), separated by 5px of height. That is why the complaint still stood for those buttons.

The fix is one token: `.btn` now uses `var(--radius-md)` instead of `var(--control-radius)`.
Presets were then pulled out of the pill family into a 6px marked chip, so preset, level and action
are three different shapes.

## Review measurements (dark theme, 1320×860)

| Control | Height | Radius | Contrast |
| --- | --- | --- | --- |
| Panel `Device panel` | 34px | 8px | 11.06:1 |
| Action `Clear` | 28px | 12px | 14.45:1 |
| Level `Info` (unselected) | 23px | 9999px | 5.65:1 |
| Preset `Errors only` (unselected) | 20px | 6px | 5.65:1 |

All text passes WCAG AA for its size. All four themes render the same hierarchy; the rail footer
stays inside the pane at 1320×860 in every theme, with iOS filters expanded (footer bottom 778 vs
pane inner edge 776).

## Accepted risk

Preset (6px) and action (12px) are both rectangles; their separation rests on size (20 vs 28px), the
bookmark glyph, the muted colour and the `PRESETS` heading, not on shape alone. It reads correctly in
all four themes, but if presets are ever mistaken for buttons again, the fallback is to give presets
the capsule shape too — then **every filter is a pill and every button is a rectangle**, and the
bookmark plus the two section labels separate saved views from severity.

## Open polish (not blocking)

- Preset chips are the smallest target in the rail at 20px high, 10.5px type. On desktop that is fine;
  before any touch use, raise padding to `5px 10px` and type to 11px (≈26px target).
- Unselected preset and level text sits at 5.65:1. That passes AA; if the 10.5px preset type stays,
  consider `--text` at 80% for ≈8:1.

## Verification expected of frontend

- `npm run check` clean, `npm test` green.
- UI suite asserts: actions have radius > 0 and < 100, level chips are full-round, presets are not
  pills, and actions are squarer than pills.
- Render all four themes at 1320×860 and confirm no control is clipped.
