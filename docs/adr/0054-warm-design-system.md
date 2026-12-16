# 0054. A warm design system: tokens, themes and a shared kit

Date: 2026-12-12 · Status: accepted

## Context

Orbit's redesign gives the app warm stone neutrals, soft light and dark modes, colour only where it carries a meaning, and one signature (an open ring with a dot). Six views are restyled in parallel on top of one foundation, so the names below are what every view uses; no view adds its own colours, radii or copies of these components.

## Decision

### Tokens (`apps/desktop/src/theme/tokens.css`)

Light and dark share one set of names. Every colour is a variable; components never hold a hex value.

- Surfaces: `--bg` (window, rail, title bar, main content), `--bg-elev-1` (module sidebars, list panels), `--bg-elev-2` (cards, inputs, menus, popovers, dialogs), `--bg-hover`, `--bg-selected`, `--bg-stage` (empty states, full-window wizards), `--scrim` (behind dialogs).
- Lines: `--border` (all 1 px separators and card edges), `--border-strong` (input edges, unchecked boxes, toggle track).
- Text: `--text`, `--text-muted` (meta, second lines, labels), `--text-faint` (decorative marks only: rings, separators, icons beside a label; placeholders and any readable text use `--text-muted`).
- Accent: `--accent`, `--accent-hover`, `--accent-soft` (tinted surfaces, mention pills, pressed chips), `--accent-contrast` (text on the accent).
- States: `--danger`, `--danger-soft`, `--success`, `--success-soft`, `--warning`, `--warning-soft`, `--info-soft`. `--diff-added` stays as an alias of the success green.
- Kinds: `--kind-doc`, `--kind-task`, `--kind-mail`, `--kind-agent`, `--kind-file`, `--kind-person`, `--kind-forge`. A kind colour is a 6 px dot, a 26 px icon tile, a 2 px bar or the ring's tint, never a fill. The only full fill is the accent.
- Shapes: `--r-xs` 4, `--r-sm` 6, `--r-md` 9, `--r-lg` 12, `--r-xl` 18 (in rem, so text size and density scale them), `--r-pill`. Shadows `--shadow-1` (lifted card), `--shadow-2` (menus, toasts), `--shadow-3` (dialogs); one per node, none on a card at rest.
- Motion: `--dur` 120 ms, `--ease`. Opacity and a 4 px translate only, never scale. `pop-in` follows that. Reduced motion (system or `data-motion="reduce"`) zeroes every duration except the fade: `pop-in` becomes `fade-in` and `transition-opacity` keeps `--dur`.

Tailwind names (`theme/styles.css`): colours `bg`, `elev-1`, `elev-2`, `hover`, `selected`, `stage`, `scrim`, `border`, `border-strong`, `text`, `muted`, `faint`, `accent`, `accent-hover`, `accent-soft`, `accent-contrast`, `danger(-soft)`, `success(-soft)`, `warning(-soft)`, `info-soft`, `kind-*`; radii `rounded-dot`, `rounded-key`, `rounded-tile`, `rounded-card`, `rounded-dialog` (and `rounded-full` for pills); shadows `shadow-card`, `shadow-menu`, `shadow-dialog`; type `text-display` (24/600), `text-title` (17/600), `text-body` (13.5, 1.6 line height), `text-row` (12.5, rows, buttons, menu items), `text-meta` (11.5), `text-label` (11/600, +0.8 tracking, use with `uppercase`), `text-mono` (10.5, with `font-mono`: times, counts, keycaps), `text-code` (11.5, code and diffs). Existing Tailwind sizes and radii keep their values.

### Elevation semantics

In both modes the elevations climb toward the reader: in light, `--bg-elev-1` and `--bg-elev-2` are *lighter* than `--bg` (paper on a warm desk); before this they were darker. So an elevation is never a hover or selection fill any more: rows, tabs and buttons use `bg-hover` and `bg-selected`, and neutral fills (skeletons, tag chips, code blocks, header strips) use `bg-hover`. This change rewrote every `hover:`, `aria-selected:`, `aria-current`, `aria-pressed` and `data-[selected]` elevation in the app.

### Themes and accents (`theme/presets.css`, `theme/appearance.ts`)

> Since 2026-12-16 the default is `ink` with the `graphite` accent: a neutral grey was preferred to the warm stone. `orbit` with `slate` stays available, and a theme someone picked is kept. `graphite` is now a pure grey.

The handoff's warm stone palette is the default `orbit` theme. Harbor (cool blue-grey), Dune (sand), Fern (green), Bloom (rose) and Ink (neutral grey) are the same surfaces turned to their hue, with the same rules: light is never white, dark never ink black, text pairs reach WCAG AA and no more. Each theme sets every surface and text token in both modes.

The accents are `slate` (default: #5A6491 light, #97A0CE dark), `blue`, `teal`, `green`, `amber`, `orange`, `pink` and `graphite`, all muted to the same softness, each with `-hover`, `-soft` and `-contrast`. `slate` replaces `violet`; a saved `"violet"` is not a known accent any more and reads as the default, slate. `theme/tokens.test.ts` checks every theme × accent × mode: text, muted text, accent, danger and success at 4.5:1 on their surfaces (accent also on `--accent-soft`, text on `--bg-selected`), kind colours and warning at 3:1, avatar initials (`--bg-elev-2` on each kind) at 4.5:1, and the toggle (off track `--text-muted` on the page, thumb on either track) at 3:1. Light `--kind-task` and `--kind-forge` are a touch darker than the handoff (#9A692A, #A05F44) so initials on them reach AA. The handoff's light `--text-muted` (#786F63, 4.4:1 on `--bg`) is darkened to #73695D to reach 4.5:1. Muted text on `--bg-selected` is below 4.5:1 in light, as in the handoff; keep it for secondary meta only.

### Shared kit (`apps/desktop/src/ui/`)

`OrbitRing`, `SectionHeader`, `Card`, `Chip`, `Kbd` / `Shortcut`, `Toggle`, `Avatar`, `MessageBubble`, `EmptyState` / `ErrorState` / `SkeletonRows` / `SkeletonText` / `Spinner` (in `Feedback.tsx`), `Dialog`, `ConfirmDialog`, `RowMenu`, `DetailPane`, `List`, plus class strings in `inputs.ts`: `primaryButton`, `secondaryButton`, `ghostButton`, `dangerButton`, `dangerFillButton`, `smallButton`, `iconButton`, `field`, `checkbox`, `radio`, `rowStates`, `listRow`, `card`, `menuContent`, `menuItem`. `OrbitRing`'s `Tint` (a kind, `accent` or `muted`) is the one way to colour by kind (`TINT_TEXT`, `TINT_BG`). `docs/design.md` lists each with its use.

The shell (rail, title bar, module sidebar, detail pane header, toast) uses the kit and tokens; its structure is unchanged.

## Consequences

- A view restyle only composes these names; a missing piece is added to the kit, not forked in a view.
- Custom colours in `settings.json` (`appearance.colors`) accept the new tokens too.
- Hover, selection and focus look the same everywhere: hover is a fill, selection a stronger fill, keyboard focus a 1.5 px accent outline.
- Avatars without a photo are tinted by kind (a person by default) instead of a colour per name; group chats still colour sender names per person.
