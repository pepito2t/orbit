# Orbit

Workspace desktop keyboard-first : mail, documents, tâches, recherche et agents IA dans une fenêtre, reliés par des @mentions. Tauri 2 + Rust + SolidJS, local-first.

Spec : [`docs/SPEC.md`](docs/SPEC.md) · Décisions : [`docs/adr/`](docs/adr) · Démo par phase : [`docs/CHANGELOG.md`](docs/CHANGELOG.md)

## Installer

Les versions sont sur [GitHub Releases](https://github.com/pepito2t/orbit/releases) (macOS, Windows, Linux) et se mettent à jour depuis l'app. Sur macOS : `brew install --cask pepito2t/tap/orbit`. Publier une version : [`docs/RELEASING.md`](docs/RELEASING.md).

## Prérequis

- Rust stable (≥ 1.95), Node 22, pnpm 12
- Linux : `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev libssl-dev`
- Optionnel : `cargo install cargo-nextest`

## Lancer

```bash
pnpm install
pnpm dev            # app en mode dev
pnpm tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'   # bundle de l'OS courant, sans la clé de signature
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

## Claude (MCP)

Orbit inclut un serveur MCP. Le plus simple : Réglages → Claude (MCP) → copier la commande. À la main :

```bash
claude mcp add orbit --scope user -- /chemin/vers/orbit-desktop --mcp --db "$HOME/Library/Application Support/dev.orbit.workspace/orbit.db"
```

Outils : `search_blocks`, `read_block`, `list_tasks`, `create_task`, `update_task`, `create_doc`, `append_to_doc`.

## Raccourcis

`⌘` = Ctrl hors macOS. `?` dans l'app affiche la liste complète.

| Touche | Action |
|---|---|
| `⌘K` | Palette de commandes et recherche de blocks |
| `/` | Recherche plein texte (`l` aperçu, `h` fermer) |
| `e` / `f` / `⌘Z` (Home) | Fait ou archiver / filtres / annuler |
| `g n` | Notifications |
| `?` | Aide des raccourcis |
| `g h` / `g m` / `g c` / `g d` / `g t` / `g f` / `g r` / `g a` | Home / Mail / Calendrier / Docs / Tâches / Forges / Dépôts / Agents |
| `j` / `k`, `↓` / `↑` | Élément suivant / précédent |
| `Entrée` / `⇧Entrée` | Ouvrir / ouvrir dans un nouveau split |
| `c` | Créer (doc ou tâche selon le module) |
| `⌥[` / `⌥]` | Retour / suivant dans le split |
| `⌘\` / `⌘⇧\` | Nouveau split à droite / en dessous (`Ctrl-w v` / `Ctrl-w s`) |
| `⇧H/J/K/L` | Split à gauche / dessous / dessus / droite (`Ctrl-w h/j/k/l`) |
| `⇧Esc` / `⌘Esc` | Maximiser / fermer le split |
| `⌘B` | Afficher / masquer la sidebar |
| `:` | Ligne de commande vim : `:e titre`, `:vs`, `:sp`, `:q`, `:task titre`, `:done`, `:set theme=light`… |
| `gg` / `G`, `Ctrl-d` / `Ctrl-u` | Haut / bas de liste, demi-page |
| `⌘,` | Réglages (raccourcis modifiables) |
| `@` / `/` (dans l'éditeur) | Mentionner un block / insérer un bloc |
| `Esc` (dans l'éditeur) | Revenir au titre, raccourcis actifs |
| `Entrée` (sur le titre) | Renommer |
| `1` `2` `3`, `e`, `s`, `#`, `m`, `c` (Mail) | Signal / Noise / Archivées, archiver, étoile, corbeille, reclasser l'expéditeur, écrire |
| `r` / `⇧R`, `t` (conversation) | Répondre / à tous, transformer en tâche |
| `v` (Tâches) | Liste / kanban |
| `h` `j` `k` `l`, `⇧←` / `⇧→` (kanban) | Naviguer, déplacer la carte |

## Serveur de synchro

`orbit-server` lit `DATABASE_URL`, `JWT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` et `ORBIT_ALLOWED_GITHUB_IDS` (ids GitHub numériques séparés par des virgules, seuls comptes admis ; absente, tout compte GitHub peut s'inscrire).

## Avancement

| Phase | Contenu | État |
|---|---|---|
| 0 | Fondations | ✅ |
| 1 | Shell keyboard-first | ✅ |
| 2 | Docs, tâches, @mentions, coffres Markdown (Obsidian) | ✅ |
| 3 | Compte GitHub, sync multi-appareils, coffres via Orbit Cloud | livré, testé en local (Postgres Docker) ; déploiement Dokploy à configurer |
| 4 | Recherche unifiée, Home, notifications | ✅ |
| 5 | Email : Gmail (connexion Google, étoiles, libellés, catégories), IMAP/SMTP, Signal / Noise | livré, à confirmer avec ton compte Gmail (IDLE, snooze à venir) |
| 6 | Calendrier Google (agenda, création, rappels) | livré, à essayer avec ton compte (Microsoft, CalDAV à venir) |
| 7 | Forges GitHub / GitLab multi-comptes, client Git local | livré (jetons personnels ; branches, tags, stashes, blame, merge, rebase, cherry-pick, revert) |
| 8 | Agents IA multi-fournisseurs, outils avec confirmation | livré (MCP mail/calendrier à décider) |
