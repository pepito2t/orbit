# 0004 — UI primitives, tokens and front-end versions

- Status: accepted
- Date: 2026-12-07

## Context

Dense UI, dark by default, 100% keyboard, accessible (WCAG AA). Accessible menus, dialogs and tabs require a lot of focus management.

## Decision

- **SolidJS 1.9**, not 2.0: in December 2026, stable `@tanstack/solid-virtual` and `vite-plugin-solid` still target Solid 1. Migrate when the ecosystem follows.
- **Kobalte 0.13** (headless primitives for Solid 1) for `Tabs`, `Menu`, `Dialog`: focus trap, roving tabindex and ARIA provided. `List`, `Kbd`, `Pill` are home-made.
- `Dialog` returns focus to the element that opened it, even without `Dialog.Trigger`.
- **Tokens**: CSS variables in `theme/tokens.css` (`--bg`, `--bg-elev-1/2`, `--border`, `--text`, `--text-muted`, `--accent`, `--accent-contrast`, `--danger`), theme via `data-theme` on `<html>`, dark by default, preference in `localStorage`.
- **Tailwind v4**: the default palette is removed (`--color-*: initial`), only colors coming from the tokens exist. A hard-coded color therefore does not compile into a utility class.
- A test checks the AA contrast (≥ 4.5) of the text/background pairs in both themes.
- Geist / Geist Mono fonts self-hosted (`@fontsource-variable`): no CDN, the app stays offline.
- Animations ≤ 120 ms, opacity/transform, disabled under `prefers-reduced-motion`.

## Consequences

- 3 front-end dependencies added beyond the spec: `@kobalte/core`, `@fontsource-variable/geist`, `@fontsource-variable/geist-mono`.
