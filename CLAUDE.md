# Orbit

Workspace desktop keyboard-first. Spec complète : `docs/SPEC.md`. Décisions : `docs/adr/`.

## Règles projet

- Travail phase par phase (SPEC §5). En fin de phase : tests verts, clippy propre, CI verte, démo dans `docs/CHANGELOG.md`, README à jour, puis arrêt et attente de validation.
- Ne jamais lire ni copier le code source de Macro (AGPLv3). Aucun nom, logo, asset ou texte de Macro.
- Stack imposée (SPEC §2). Si un choix bloque, s'arrêter et proposer une alternative argumentée.
- Architecture hexagonale : `orbit-core` sans I/O ; les adapters implémentent les traits de `orbit-core::ports`.
- Pas de `unwrap()`/`expect()` hors tests. `thiserror` dans les crates, `anyhow` dans l'app, logs via `tracing`.
- Toutes les couleurs via variables CSS (`apps/desktop/src/theme/tokens.css`). Aucune couleur en dur dans les composants.
- Plus de 2 nouvelles dépendances pour une fonctionnalité : les justifier (PR + ADR si structurant).
- Une ADR (`docs/adr/NNNN-titre.md`) par décision structurante.

## Commentaires

- Rust non trivial (lifetimes, async, ownership, traits génériques) : commentaire pédagogique court, une à deux lignes.
- Ailleurs : zéro commentaire, sauf un WHY non évident.

## Commandes

```bash
pnpm install
pnpm dev                 # tauri dev
pnpm check               # biome + tsc
pnpm test                # vitest
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo nextest run --workspace
```
