# 0004 — Primitives UI, tokens et versions front

- Statut : accepté
- Date : 2026-12-07

## Contexte

UI dense, sombre par défaut, 100 % clavier, accessible (WCAG AA). Menus, dialogues et onglets accessibles demandent beaucoup de gestion de focus.

## Décision

- **SolidJS 1.9**, pas 2.0 : en décembre 2026, `@tanstack/solid-virtual` et `vite-plugin-solid` stables ciblent encore Solid 1. Migration quand l'écosystème suit.
- **Kobalte 0.13** (primitives headless pour Solid 1) pour `Tabs`, `Menu`, `Dialog` : focus trap, roving tabindex et ARIA fournis. `List`, `Kbd`, `Pill` sont faits maison.
- `Dialog` rend le focus à l'élément qui l'a ouvert, même sans `Dialog.Trigger`.
- **Tokens** : variables CSS dans `theme/tokens.css` (`--bg`, `--bg-elev-1/2`, `--border`, `--text`, `--text-muted`, `--accent`, `--accent-contrast`, `--danger`), thème via `data-theme` sur `<html>`, sombre par défaut, préférence en `localStorage`.
- **Tailwind v4** : la palette par défaut est supprimée (`--color-*: initial`), seules les couleurs issues des tokens existent. Une couleur en dur ne compile donc pas en classe utilitaire.
- Un test vérifie le contraste AA (≥ 4.5) des paires texte/fond des deux thèmes.
- Polices Geist / Geist Mono auto-hébergées (`@fontsource-variable`) : pas de CDN, l'app reste hors-ligne.
- Animations ≤ 120 ms, opacité/transform, coupées sous `prefers-reduced-motion`.

## Conséquences

- 3 dépendances front ajoutées hors spec : `@kobalte/core`, `@fontsource-variable/geist`, `@fontsource-variable/geist-mono`.
