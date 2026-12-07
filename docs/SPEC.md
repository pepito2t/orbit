# Orbit — Spécification

Workspace unifié keyboard-first (inspiré de macro.com). Nom de code : Orbit.

## 1. Contexte et objectif

Orbit est une application desktop multi-OS (macOS, Windows, Linux ; mobile plus tard) qui réunit dans une seule fenêtre email, documents, tâches, recherche, et agents IA, avec tous les objets reliés entre eux par des @mentions bidirectionnelles.

L'inspiration produit est macro.com (workspace "tout-en-un", keyboard-first, très inspiré de Superhuman et Linear). Sa documentation publique (https://docs.macro.com) peut être consultée pour comprendre les comportements attendus.

Règles strictes de propreté :

- Le code de Macro est sous licence AGPLv3 (github.com/macro-inc/macro). Ne pas lire, ne pas copier et ne pas s'inspirer de leur code source. On reproduit des comportements, pas du code.
- Ne réutiliser ni leur nom, ni leur logo, ni leurs assets, ni leurs textes. Orbit a sa propre identité visuelle.

Développeur solo. Connaît bien TypeScript, Python, Bash et apprend Rust. Commenter le code Rust non trivial (lifetimes, async, ownership) de façon pédagogique mais concise.

## 2. Stack imposée

| Couche | Choix | Pourquoi |
|---|---|---|
| Shell desktop | Tauri 2 | Multi-OS (mac/win/linux + iOS/Android plus tard), binaire léger, cœur en Rust |
| Cœur / logique | Rust (workspace Cargo, edition 2021, tokio) | Perf, sync, indexation, IMAP, IA |
| UI | SolidJS + TypeScript + Vite | Réactivité fine sans VDOM, idéal pour des listes très rapides |
| Styles | Tailwind CSS v4 + variables CSS (tokens) | Thèmes clair/sombre propres |
| IPC typé | tauri-specta (génère les types TS depuis Rust) | Zéro désynchro front/back |
| Stockage local | SQLite via sqlx (migrations versionnées, mode WAL) | Local-first |
| Recherche plein texte | tantivy | Objectif < 50 ms |
| Documents collaboratifs | ProseMirror/Tiptap (core, sans React) + Loro (CRDT, crate Rust loro + loro-crdt côté JS) | Édition riche + sync/merge futurs |
| Listes longues | @tanstack/solid-virtual | 60 fps sur 10k+ items |
| Email | async-imap + lettre (SMTP) + mail-parser ; connexion Google (OAuth, XOAUTH2) | IMAP (Gmail en priorité, Infomaniak et autres compatibles) |
| Secrets | crate keyring (trousseau de l'OS) | Jamais de mot de passe/token en clair dans SQLite |
| IA | Multi-fournisseurs derrière un port `LlmProvider` : adapter Anthropic natif + adapter compatible OpenAI (OpenRouter, Ollama, LM Studio, Mistral, OpenCode Zen…), via reqwest + streaming SSE ; serveur MCP via le SDK Rust officiel rmcp | Aucun fournisseur imposé ; agents avec accès aux données locales |
| Sync serveur | Axum + Postgres, déployé sur Dokploy (Traefik, HTTPS, connexion des utilisateurs avec GitHub) | Multi-appareils ; SQLite local reste la référence |
| Qualité | cargo clippy -D warnings, rustfmt, Biome (TS), Vitest, cargo nextest | |
| CI | GitHub Actions, matrice macOS / Windows / Ubuntu, build tauri build | |

Si un de ces choix paraît bloquant pendant l'implémentation, s'arrêter et proposer une alternative argumentée au lieu de changer en silence.

## 3. Architecture

```
orbit/
├── Cargo.toml                 # workspace
├── crates/
│   ├── orbit-core/            # modèle de domaine pur (Block, Link, Tag, Property…), aucune I/O
│   ├── orbit-store/           # SQLite (sqlx), migrations, repositories
│   ├── orbit-search/          # index tantivy, indexation incrémentale
│   ├── orbit-docs/            # Loro docs, conversion Markdown <-> ProseMirror JSON
│   ├── orbit-mail/            # IMAP/SMTP, sync, classification Signal/Noise
│   ├── orbit-ai/              # client Claude, outils (tools) exposés aux agents
│   ├── orbit-mcp/             # serveur MCP exposant le workspace
│   └── orbit-events/          # bus d'événements interne (tokio broadcast)
├── apps/
│   └── desktop/
│       ├── src-tauri/         # commandes Tauri fines, qui délèguent aux crates
│       └── src/               # SolidJS
│           ├── app/           # layout, splits, routing
│           ├── keymap/        # registre de raccourcis + séquences (g h)
│           ├── command/       # palette Cmd+K
│           ├── modules/       # home, mail, docs, tasks, search, agent
│           ├── ui/            # composants (List, Pill, Kbd, Tabs…)
│           └── theme/         # tokens
└── docs/
    ├── SPEC.md
    └── adr/                   # 1 ADR par décision structurante
```

Principes :

- **Architecture hexagonale** : orbit-core ne dépend de rien ; les adapters (SQLite, IMAP, Claude) implémentent des traits définis dans le core.
- **Local-first** : tout fonctionne hors-ligne ; le réseau sert à la sync mail, à l'IA et à la sync multi-appareils (Phase 3). SQLite local reste la source de vérité ; le serveur de sync échange un journal d'opérations (alimenté par le bus d'événements) et les docs Loro. Le client ne se connecte jamais directement à la base serveur.
- **UI optimiste** : chaque action (archiver, marquer fait, changer un statut) est appliquée instantanément côté UI, persistée en arrière-plan, et annulable.
- **Notifications** : un seul modèle de notification (source, block lié, lu/non lu, priorité) alimenté par le bus d'événements. Affichage dans un centre de notifications intégré (et le feed Home) ; envoi en notification OS (plugin Tauri `notification`) selon des règles par source, avec un mode Ne pas déranger. Le serveur de sync relaie plus tard vers les autres appareils.
- **Événements** : toute mutation émet un événement (BlockCreated, BlockUpdated, MentionAdded, MailReceived…) consommé par l'indexeur de recherche, le feed Home et, plus tard, les routines IA.

### Modèle de données (cœur)

Tout est un Block :

```
Block { id: Uuid v7, kind: Doc | Task | MailThread | Mail | AgentChat | File | Person,
        title, created_at, updated_at, archived_at?, done_at? }
Link  { source_block, target_block, context (extrait de texte), created_at }   // @mentions -> backlinks
Tag   { id, name, color }  + BlockTag (n-n)
Property { block_id, key, value (JSON typé : text | number | date | select | person) }
```

Une @mention crée un Link ; le panneau References d'un block liste ses backlinks. Les liens sont toujours bidirectionnels.

## 4. Design system

Langage visuel : sombre par défaut, quasi monochrome, dense, typographique, dans la lignée de Superhuman / Linear / Raycast. Thème clair disponible.

- Fond quasi noir, surfaces légèrement plus claires par paliers, bordures fines 1 px à faible contraste, une seule couleur d'accent.
- Police sans-serif (Inter ou Geist) pour l'UI, monospace (JetBrains Mono ou Geist Mono) pour les chips de raccourcis `<Kbd>` et le code.
- Densité élevée : rangées de liste ~32 px desktop, 13–14 px de texte de corps.
- Animations ≤ 120 ms, uniquement opacité/transform. Respecter `prefers-reduced-motion`.
- UI riche et visuelle, pas seulement du texte : icônes par module et par type de block, avatars, statuts et priorités en icônes colorées, tags en couleur, événements de calendrier en blocs colorés. Chaque couleur passe quand même par les tokens.
- Les @mentions s'affichent comme des pills inline vivantes (icône du type + titre + métadonnée courante, ex. statut de tâche) ; survol = aperçu.
- Chaque bouton/menu affiche son raccourci clavier à droite.
- Toutes les couleurs passent par des variables CSS (`--bg`, `--bg-elev-1`, `--bg-elev-2`, `--border`, `--text`, `--text-muted`, `--accent`, `--danger`). Aucune couleur en dur dans les composants.
- Accessibilité : focus visible, contrastes WCAG AA, navigation 100 % clavier.

### Layout

```
┌──────────┬───────────────────────────┬─────────────────────────────┐
│ Sidebar  │ Liste (feed / inbox /     │ Preview / détail            │
│ (modules,│ tâches / docs)            │ (ou split supplémentaire)   │
│ favoris) │ groupée par temps         │                             │
└──────────┴───────────────────────────┴─────────────────────────────┘
```

- Rail d'icônes à gauche (créer, recherche, modules), sidebar du module courant, puis contenu.
- Barre de titre : back/forward et fil d'Ariane du split actif, recherche `⌘K`. Onglets multiples : plus tard.
- Pattern liste + aperçu partout.
- Splits : panneaux côte à côte dans une seule fenêtre, chacun avec son propre historique back/forward. Maximiser / fermer un split.
- Sidebar repliable.

### Raccourcis (configurables, registre central)

| Action | Raccourci |
|---|---|
| Palette de commandes | Cmd/Ctrl+K |
| Recherche globale | / |
| Aller à Home / Mail / Docs / Tâches | g h / g m / g d / g t (séquences) |
| Item suivant / précédent | j / k (et flèches) |
| Ouvrir | Enter ; ouvrir dans un nouveau split : Shift+Enter ou Shift+clic |
| Marquer fait / archiver | e |
| Snooze | h (dans Mail) |
| Annuler | Cmd/Ctrl+Z |
| Filtrer | f |
| Nouveau split | Cmd/Ctrl+\ |
| Focus split gauche/bas/haut/droite | Shift+H/J/K/L |
| Back / forward dans le split | Alt+[ / Alt+] |
| Maximiser / fermer le split | Shift+Esc / Cmd/Ctrl+Esc |
| Créer (contextuel) | c |
| Aide raccourcis | ? |

Le registre gère : scopes (global / module / éditeur), séquences à 2 touches avec timeout, désactivation automatique quand un champ texte a le focus, Cmd sur mac / Ctrl ailleurs. Chaque commande est aussi accessible via la palette.

## 5. Fonctionnalités par phase

Travailler phase par phase. À la fin de chaque phase : tests verts, clippy propre, l'app se lance sur les 3 OS en CI, courte démo écrite dans `docs/CHANGELOG.md`. Puis s'arrêter et attendre la validation avant la phase suivante.

### Phase 0 — Fondations

- Monorepo, workspace Cargo, app Tauri 2 + Solid qui démarre.
- tauri-specta branché, une commande d'exemple typée de bout en bout.
- SQLite + migrations, orbit-core avec Block/Link/Tag/Property + tests unitaires.
- Thème (tokens clair/sombre), composants de base : List virtualisée, Kbd, Pill, Tabs, Menu, Dialog.
- CI GitHub Actions (lint + tests + build 3 OS).
- ✅ Critère : fenêtre vide stylée, bascule clair/sombre, CI verte.

### Phase 1 — Shell keyboard-first

- Sidebar, layout liste + aperçu, système de splits complet (création, focus, historique par split, maximiser, fermer, persistance de la disposition).
- Registre de raccourcis + palette Cmd+K (fuzzy match, commandes + navigation vers n'importe quel block par titre).
- Écran d'aide `?` généré depuis le registre.
- ✅ Critère : tout faire au clavier, sans souris.

### Phase 2 — Docs + Tâches + @mentions

- Docs : éditeur riche ProseMirror basé sur Markdown (titres, listes, checklists, code, citations, tableaux simples), slash menu `/`, autosave, stockage Loro + export/import `.md`.
- Tâches : titre, description riche, statut (Todo / En cours / Fait / Annulé), priorité, échéance, tags ; vues liste et kanban ; `c` pour créer.
- @mentions dans tout champ riche : autocomplete multi-types, pills vivantes, aperçu au survol, création des Link, panneau References (backlinks).
- Tags colorés partagés entre tous les types de blocks.
- Coffres Markdown (Obsidian, ZenNotes…) : monter un ou plusieurs dossiers `.md` ; chaque fichier devient un block Doc, les `[[wikiliens]]` deviennent des Links (backlinks), l'édition dans Orbit réécrit le fichier, les modifications externes sont détectées (watcher). Le fichier reste la source de vérité pour ces docs.
- ✅ Critère : mentionner une tâche dans un doc fait apparaître le doc dans les References de la tâche, et le statut de la tâche se met à jour en direct dans la pill. Un coffre Obsidian existant s'ouvre, ses wikiliens apparaissent en backlinks, et une modification faite dans Obsidian apparaît dans Orbit.

### Transverse — Réglages et serveur MCP (livrés en Phase 2)

- Réglages (`⌘,`) : thème clair / sombre / système, raccourcis reconfigurables, coffres Markdown, connexion Claude (MCP), données. Chaque phase y ajoute sa section (comptes mail, calendriers, forges, fournisseurs LLM).
- Serveur MCP intégré au binaire (`--mcp --db <base>`) : recherche, lecture, création et mise à jour de tâches et de docs (ADR 0010).

### Phase 3 — Sync multi-appareils

- Serveur `orbit-server` (Axum + Postgres) déployé sur Dokploy, derrière Traefik, HTTPS.
- **Comptes Orbit : connexion GitHub obligatoire.** Au premier lancement, un écran d'accueil demande « Se connecter avec GitHub » (device flow d'une OAuth App GitHub : un code à saisir sur github.com, aucun secret dans l'app). Rien d'autre n'est accessible avant. Ensuite la session est gardée (jeton dans le trousseau) : l'app reste utilisable hors ligne, sans redemander la connexion.
- Le serveur reçoit le jeton GitHub, vérifie l'utilisateur auprès de GitHub (`GET /user`), crée ou retrouve sa ligne `users` (id GitHub, login, nom, avatar, e-mail principal) et émet ses propres jetons courts (≤ 15 min) avec rotation du jeton de rafraîchissement. Chaque utilisateur ne voit que ses données.
- Journal d'opérations local (mutations issues du bus d'événements), push/pull incrémental, résolution des conflits documentée en ADR ; docs synchronisés via Loro.
- L'app reste 100 % fonctionnelle hors-ligne ; la sync reprend à la reconnexion.
- **Orbit Cloud pour les vaults** : les notes restent des fichiers `.md` sur chaque machine (source de vérité locale, Obsidian continue de marcher) ; leur contenu est aussi poussé vers la base hébergée et redescendu sur les autres appareils, qui réécrivent le fichier. Un vault se synchronise sans Dropbox/iCloud/Git.
- ✅ Critère : deux appareils modifient hors-ligne, se reconnectent et convergent vers le même état (test d'intégration reproductible).

### Phase 4 — Recherche unifiée + Home

- Index tantivy incrémental (titres, corps de docs, tâches, mails, messages d'agents), alimenté par le bus d'événements.
- Recherche `/` : résultats < 50 ms sur 50k items, filtres par type et par tags (Any/All), recherche exacte entre guillemets, aperçu `l` / fermer `h`.
- Centre de notifications (panneau + badge non lus sur le rail) : liste, marquer lu, ouvrir le block lié, règles par source (in-app seulement / OS / muet), Ne pas déranger. Notifications OS via le plugin Tauri `notification`. Premières sources : échéances de tâches.
- Home : feed unifié groupé par temps (« Il y a quelques minutes », « Dernière heure », « Ce matin », puis par date) des éléments récents et à traiter ; `e` = fait, `f` = filtres (Non lu / Lu / Tout, type), undo.
- ✅ Critère : bench reproductible (cargo bench ou script) qui prouve le budget de latence.

### Phase 5 — Email

- Multi-comptes IMAP/SMTP (identifiants dans le trousseau OS), sync incrémentale (IDLE si dispo), threads, pièces jointes stockées comme blocks File.
- Inbox unifiée avec onglets Signal / Noise : Noise = newsletters, reçus, notifications, promos (heuristiques sur en-têtes List-Unsubscribe, Precedence, expéditeurs noreply, puis classification IA optionnelle). Clic droit → reclasser l'expéditeur.
- Triage Superhuman-like : `j`/`k`, `e` archiver, `h` snooze (« si pas de réponse » / « quoi qu'il arrive »), dossiers Brouillons / Envoyés / Programmés / Archive / Corbeille.
- Composer avec choix de l'adresse d'envoi ; @mention d'une personne = ajout en CC ; @mention d'un doc = insertion d'un lien.
- « Transformer en tâche » (le mail devient la source liée de la tâche).
- Notifications OS uniquement pour le Signal non lu.
- Gmail complet : connexion Google (OAuth), étoiles synchronisées, libellés, catégories Gmail (Promotions, Réseaux sociaux, Notifications, Forums) = Noise, corbeille, avatars.
- ✅ Critère : fonctionne avec Gmail (connexion Google ou mot de passe d'application) et un compte IMAP standard (Infomaniak) ; OAuth Microsoft = phase ultérieure.

### Phase 6 — Calendrier

- Multi-comptes : plusieurs comptes Google (OAuth) d'abord ; Microsoft et CalDAV (Infomaniak, iCloud, Nextcloud…) ensuite. Identifiants et jetons dans le trousseau OS.
- **Sélecteur de compte visuel** dans chaque section multi-comptes (Mail, Calendrier, forges) : avatars, « Tous », bascule en un clic ou `[` / `]`.
- Vues jour / semaine / mois, agenda « à venir » dans la sidebar, création et modification d'événements, invitations (accepter / refuser).
- Événements = blocks : mentionnables, liables aux docs, tâches et mails.
- Rappels : notification OS et dans le centre de notifications avant chaque événement (délai par défaut réglable, par compte et par événement), avec un bouton pour rejoindre la visio.
- ✅ Critère : un compte Google et un compte CalDAV affichés ensemble ; un événement créé dans Orbit apparaît chez le fournisseur et inversement.

### Phase 7 — Forges Git (GitHub / GitLab)

- Multi-comptes et multi-instances : GitHub.com, GitHub Enterprise, GitLab.com, GitLab auto-hébergé. Jetons (PAT d'abord, OAuth plus tard) dans le trousseau OS.
- Issues, PR/MR, reviews et statuts de pipeline synchronisés comme blocks : cherchables, mentionnables, liables aux tâches.
- Inbox des notifications de forge (review demandée, mention, pipeline en échec) dans le feed Home.
- Actions depuis Orbit : commenter, assigner, ouvrir dans le navigateur ; « Transformer en tâche ».
- ✅ Critère : deux comptes GitHub et une instance GitLab auto-hébergée connectés en même temps ; une PR mentionnée dans un doc apparaît dans ses References avec son statut à jour.
- **Client Git local, au niveau de GitFourchette** (mêmes fonctions, code écrit pour Orbit : GitFourchette est sous GPL, on ne reprend ni son code ni son look). Module « Dépôts », moteur `git2`/`gix` côté Rust :
  - historique en graphe, recherche dans les commits, blame, comparaison de deux commits ;
  - indexation fine : stage / unstage / discard par fichier, par hunk et par ligne ;
  - commit (amend, sign-off), branches (créer, renommer, supprimer, suivre, « masquer toutes les autres »), merge, rebase, cherry-pick, revert, tags, stash ;
  - résolution de conflits guidée, fetch / pull / push par remote ;
  - parcourir les fichiers d'un commit, ouvrir le dossier dans le terminal ou l'éditeur ;
  - un commit, une branche ou un fichier est un block : mentionnable avec `@`, liable aux tâches et aux PR de la forge.
- ✅ Critère (client Git) : sur un vrai dépôt, indexer quelques lignes d'un fichier, committer, rebaser une branche avec un conflit résolu dans Orbit, pousser ; `git log` en ligne de commande montre le même résultat.

### Phase 8 — Agents IA

- Panneau agent (et composer « Sur quoi on travaille ? » dans Home quand rien n'est sélectionné) : Enter lance un chat, `@` référence des blocks, `/` attache une « skill » (instructions sauvegardées).
- Client LLM multi-fournisseurs en streaming (Anthropic, compatibles OpenAI dont OpenCode Zen, Ollama…) ; clés dans le trousseau ; fournisseur et modèle configurables par agent.
- Outils exposés à l'agent : search, read_block, create_task, update_task, create_doc, draft_email (jamais d'envoi sans confirmation), list_backlinks.
- Les chats d'agent sont des blocks (cherchables, mentionnables).
- Serveur MCP : déjà livré dès la Phase 2 (ADR 0010) ; cette phase y ajoute les outils mail, calendrier et agents.
- ✅ Critère : « Résume les mails de la semaine de X et crée les tâches correspondantes » fonctionne de bout en bout, avec confirmation avant écriture.

### Backlog (ne pas implémenter sans demande)

Chat/canaux d'équipe, appels, collaboration temps réel multi-utilisateurs (Loro + serveur de sync), CRM construit depuis les mails, routines (agents déclenchés par événements ou cron), canvas infini, apps mobiles Tauri, snippets via `;`.

## 6. Budgets de performance (à tester)

- Démarrage à froid → fenêtre interactive : < 800 ms sur une machine récente.
- Changement d'item `j`/`k` → aperçu affiché : < 16 ms (pas de requête réseau sur ce chemin).
- Recherche : < 50 ms p95 sur 50k blocks.
- Scroll de liste de 10k items : 60 fps (virtualisation obligatoire).
- RAM au repos : < 250 Mo.
- Aucune opération bloquante sur le thread UI ; tout l'I/O est async côté Rust.

## 7. Méthode de travail

- Écrire un ADR court (`docs/adr/NNNN-titre.md`) pour chaque décision structurante (format de stockage des docs, stratégie d'index, modèle de keymap…).
- Petits commits atomiques en Conventional Commits (`feat(mail): …`).
- Tests : unitaires sur orbit-core et orbit-search, tests d'intégration sur orbit-store (SQLite en mémoire), tests de composants Solid pour le keymap et la palette.
- Pas de `unwrap()` hors tests ; erreurs avec thiserror (libs) et anyhow (app) ; logs avec tracing.
- Si une fonctionnalité demande plus de 2 nouvelles dépendances, les justifier.
- À chaque fin de phase, mettre à jour README.md (comment lancer, raccourcis, état d'avancement).
