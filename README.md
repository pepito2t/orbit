# Orbit

Workspace desktop keyboard-first : mail, documents, tâches, recherche et agents IA dans une fenêtre, reliés par des @mentions. Tauri 2 + Rust + SolidJS, local-first.

Spec : [`docs/SPEC.md`](docs/SPEC.md) · Décisions : [`docs/adr/`](docs/adr) · Démo par phase : [`docs/CHANGELOG.md`](docs/CHANGELOG.md)

## Prérequis

- Rust stable (≥ 1.95), Node 22, pnpm 12
- Linux : `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev libssl-dev`
- Optionnel : `cargo install cargo-nextest`

## Lancer

```bash
pnpm install
pnpm dev            # app en mode dev
pnpm tauri build    # bundle de l'OS courant
```

Données : `orbit.db` dans le dossier data de l'app (`~/Library/Application Support/dev.orbit.workspace/` sur macOS).

## Vérifier

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo nextest run --workspace   # ou cargo test --workspace
pnpm check                      # biome + tsc
pnpm test                       # vitest
pnpm bindings                   # régénère apps/desktop/src/bindings.ts
```

## Raccourcis

Le registre global arrive en Phase 1. Disponibles aujourd'hui :

| Où | Touche | Action |
|---|---|---|
| Liste | `j` / `k`, `↓` / `↑` | Élément suivant / précédent |
| Liste | `Home` / `End`, `PageUp` / `PageDown` | Début / fin, page |
| Liste | `Entrée` | Ouvrir |
| Dialogue | `Esc` | Fermer |
| Menu / onglets | flèches, `Entrée` | Naviguer, valider |

## Avancement

| Phase | Contenu | État |
|---|---|---|
| 0 | Fondations | ✅ en revue |
| 1 | Shell keyboard-first | — |
| 2 | Docs, tâches, @mentions, coffres Markdown (Obsidian) | — |
| 3 | Sync multi-appareils (serveur Dokploy) | — |
| 4 | Recherche unifiée, Home | — |
| 5 | Email | — |
| 6 | Calendrier (Google, Microsoft, CalDAV) | — |
| 7 | Forges Git (GitHub / GitLab multi-comptes) | — |
| 8 | Agents IA (multi-fournisseurs, MCP) | — |
