# Orbit design kit

The tokens, themes and rules are in [ADR 0054](adr/0054-warm-design-system.md); the mockups in the designer's handoff. Use these pieces, don't fork them; if one is missing, add it to `apps/desktop/src/ui/`.

## Rules in one breath

- Colours only through tokens (Tailwind `bg-elev-2`, `text-muted`, `border-border`…). A kind colour is a dot, a tile, a 2 px bar or a ring, never a fill; the accent is the only fill.
- Window, rail and content on `bg`; sidebars and list panels on `elev-1`; cards, inputs, menus and dialogs on `elev-2`.
- `text-faint` (about 2.4:1 light, 3.2:1 dark) is for decorative marks only: rings, separators, icons next to a label. Anything read, placeholders included, is `text-muted` or stronger.
- Hover is `bg-hover`, selection `bg-selected`, keyboard focus a 1.5 px accent outline. Never an elevation for a state.
- Radii: `rounded-key` (6) small buttons, keycaps; `rounded-tile` (9) inputs, tiles, menus; `rounded-card` (12) cards, bubbles; `rounded-dialog` (18) dialogs; `rounded-full` chips and avatars.
- Type: `text-display`, `text-title`, `text-body`, `text-row`, `text-meta`, `text-label uppercase`, `font-mono text-mono` for times, counts and keys, `text-code`.
- Motion: `animate-pop-in` or `duration-[var(--dur)]`; opacity and 4 px translate, 120 ms.

## Components (`apps/desktop/src/ui/`)

| Piece | File | Use |
|---|---|---|
| `OrbitRing` | `OrbitRing.tsx` | The signature ring; `size` 13 (section), 24 (greeting), 40–52 (empty states, wizards); `tint` a kind, `accent` or `muted`. `TINT_TEXT` / `TINT_BG` map a tint to classes. |
| `SectionHeader` | `SectionHeader.tsx` | Ring + 11 px capitals + count or action on the right; `plain` drops the ring in dense lists; `as` picks the heading level. |
| `Card` / `card` | `Card.tsx`, `inputs.ts` | Paper surface with a 1 px edge and 12 px corners, no shadow at rest. |
| `Chip` | `Chip.tsx` | Pill. Static tag with `dot` (kind) or `color` (user colour); with `onClick` a filter chip, `pressed` and `count`. |
| `Kbd`, `Shortcut` | `Kbd.tsx`, `Shortcut.tsx` | Keycap; `Shortcut keys="mod+k"` formats a binding for the platform. |
| Buttons | `inputs.ts` | `primaryButton` (one per zone), `secondaryButton`, `ghostButton`, `dangerButton` (outlined), `dangerFillButton` (confirm step), `smallButton`, `iconButton` (add a `size-*`). |
| `field` | `inputs.ts` | Text input / textarea; `aria-invalid="true"` for errors, `disabled` greys it. Pair with `NO_TEXT_ASSIST` for command fields. |
| `checkbox`, `radio` | `inputs.ts` | Class for a native `<input type=checkbox|radio>`; supports `indeterminate`. |
| `Toggle` | `Toggle.tsx` | On/off switch (`role="switch"`), label required. |
| `rowStates`, `listRow` | `inputs.ts` | Row hover / selected (`aria-selected`, `aria-current`, `data-selected`) / keyboard focus; `listRow` adds the flex layout. Add height (`h-8`), padding and text colour yourself: never append a class that fights one already in the string (Tailwind does not let the later one win). |
| `List` | `List.tsx` | Virtualised keyboard list with sections, loading, empty and error states; rows already carry the states. |
| `Avatar` | `Avatar.tsx` | Round photo or initials; `tint` a kind (person by default). |
| `MessageBubble` | `MessageBubble.tsx` | Chat message: theirs on paper, mine in the accent, tail on the last of a run, mono time. |
| `EmptyState` | `Feedback.tsx` | Ring + title + sentence + action, for any surface that can be empty. |
| `ErrorState` | `Feedback.tsx` | What went wrong and Retry. |
| `SkeletonRows`, `SkeletonText` | `Feedback.tsx` | First-load placeholders for lists and documents. |
| `Spinner`, `OrbitLoader` | `Feedback.tsx` | Work in progress, inline or full-area. |
| `Dialog` | `Dialog.tsx` | Modal on the scrim, `elev-2`, 18 px corners; `bare` for palette-style. |
| `ConfirmDialog` | `ConfirmDialog.tsx` | "Delete 3 tasks?": message, Cancel, the action (`danger` for red). |
| `menuContent`, `menuItem`, `RowMenu` | `inputs.ts`, `RowMenu.tsx` | Menus and the right-click menu on rows. |
| `KanbanBoard` | `KanbanBoard.tsx` | Columns of cards with keyboard selection and pointer drag; `ordered` reorders within a column (ADR 0059). |
| `DetailPane` | `DetailPane.tsx` | Resizable detail column with its 40 px header and close button. |
| Toast | `app/App.tsx` (`showSuccess`, `showError`, `showToast` in `app/state.ts`) | One at a time at the bottom, with actions. |
