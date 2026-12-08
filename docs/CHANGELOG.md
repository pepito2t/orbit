# Changelog


## Appearance: themes, text size, density, airy layout, glass, menu bar icon

Try it:

1. Settings › Appearance › Theme: six themes (Orbit, Harbor, Dune, Fern, Bloom, Ink) shown as small light / dark previews. A theme sets the surfaces, the accent color and a menu bar icon; change any piece afterwards (e.g. another accent) and the panel reads "Custom (based on …)". Mode (System / Dark / Light) and eight accent colors sit below.
2. Text: five text sizes (12–16 px, default 13), also from anywhere with `⌘=` / `⌘+`, `⌘-` and `⌘0`. Interface font Geist or the system font; code font Geist Mono or the system monospace.
3. Layout › Panes: "Airy" floats each split, the agent panel included, as a rounded card with space around it; "Compact" keeps today's flush panes. Density (Compact / Comfortable / Spacious) scales spacing and list rows.
4. Layout › Glass (off by default, macOS and Windows 11): the desktop shows through, blurred by the system, behind the rail, sidebar and title bar; reading surfaces stay opaque. Off by itself when the system asks for reduced transparency.
5. Layout › Motion: follow the system or always reduce animations.
6. Menu bar: pick the tray icon (tile, mark, filled, core) or hide it. "Reset appearance" restores every default (language aside), with an undo.
7. Settings › About: the logo follows the accent color.

## Dépôts Git : branches, tags, stashes, conflits

À essayer :

1. `g r` : un onglet par dépôt (« + » pour en ajouter, « × » pour le fermer : Orbit l'oublie, le dossier reste), `[` / `]` pour passer de l'un à l'autre.
2. La colonne de gauche montre le dépôt actif : Modifications, Historique, Branches (l'actuelle marquée), Remotes avec leurs branches, Tags, Stashes. `b` y place le curseur ; choisir une branche ou un tag saute à son commit dans l'historique, un stash montre son contenu.
3. `Entrée` (ou `a`) sur une entrée : ce qu'on peut en faire. Branche : passer dessus (une branche distante crée la branche locale qui la suit), nouvelle branche, fusionner, rebaser, renommer, supprimer (une branche non fusionnée demande confirmation). Tag : nouvelle branche, fusionner, supprimer. Stash : appliquer, appliquer et supprimer, supprimer.
4. Modifications : `d` annule les modifications d'un fichier après confirmation ; `a` propose aussi le blame et « Mettre tout de côté (stash) ».
5. Historique : `⌘F` cherche par message, auteur ou id dans toutes les branches ; `m` marque un commit, le suivant choisi lui est comparé ; `Entrée` : cherry-pick, revert, nouvelle branche ou tag ici, blame d'un fichier du commit.
6. Un merge, rebase, cherry-pick ou revert qui bute sur des conflits s'arrête : une bannière les compte, « Continuer » une fois les fichiers résolus et indexés, « Abandonner » revient à l'état d'avant.

## Versions publiées et mises à jour

À essayer :

1. Un tag `vX.Y.Z` construit Orbit pour macOS (universel), Windows et Linux et publie la Release GitHub (`docs/RELEASING.md`, ADR 0019). Chaque push sur `main` vérifie aussi que l'app compile sous macOS et Windows.
2. Quelques secondes après le lancement d'une version publiée : « Orbit X.Y.Z est disponible. » avec « Mettre à jour » (téléchargement avec pourcentage, installation, redémarrage) et « Ignorer » (plus proposée au lancement pour cette version).
3. Réglages › À propos : version, « Rechercher des mises à jour », liens (dépôt, versions, signaler un problème, licence) et les contributeurs du dépôt.
4. macOS : `brew install --cask pepito2t/tap/orbit`.

## Après la Phase 8 — Agenda complet, Apps, retours visuels

À essayer :

1. `g c` puis `c` : un événement avec invités (« Envoyer l'invitation » coché ou non), Google Meet, répétition, rappels, disponibilité, couleur, visibilité. `w` passe en vue Semaine (`←` / `→` changent de semaine, `j` / `k` d'événement, clic dans un créneau pour créer).
2. Sur une invitation : `y` oui, `m` peut-être, `n` non. Sur un événement répété, `e` ou `#` demandent « cette occurrence » ou « toute la série ».
3. Réglages › Apps : les apps liées à Orbit (Google, autre mail, GitHub, GitLab, Git, fournisseurs IA, Claude/MCP, coffres). WhatsApp, Slack, Notion… sont grisées « Bientôt ». Réglages › Compte Orbit : ton identité et la sync, distincte des comptes GitHub de travail.
4. Réglages › Apps › Fournisseurs IA : « Autoriser la lecture de mon agenda », comme pour le mail.
5. Les listes montrent des lignes grises au premier chargement ; une erreur s'affiche avec « Réessayer ». Les notifications distinguent succès (✓), information et erreur ; une erreur reste 8 s et se ferme.

## Phase 8 — Agents IA

À essayer :

1. Réglages › IA et agents : ajoute un fournisseur (Anthropic, OpenAI, OpenCode Zen ou Ollama en local), son modèle et sa clé. Coche « Autoriser la lecture de mes mails » si l'agent doit lire le mail.
2. Home, rien de sélectionné : « Sur quoi on travaille ? ». Écris « Résume les mails de la semaine de Camille et crée les tâches correspondantes », `Entrée`.
3. L'agent cherche et lit sans demander ; chaque tâche à créer s'affiche avec ses arguments : `y` accepte, `n` refuse (rien n'est écrit, l'agent s'arrête).
4. `@` dans le message référence un block, `/` en début de message ajoute une skill (Réglages › IA › Skills). `g a` : toutes les conversations ; chacune est un block, cherchable.
5. « Prépare une réponse à Camille » : le compositeur s'ouvre, marqué « préparé par un agent ». L'agent n'envoie jamais rien.
## Phase 7 — Forges GitHub / GitLab

Démo :

1. Réglages → GitHub / GitLab → « + GitHub » ou « + GitLab » : un jeton personnel (et l'adresse de l'instance si elle est auto-hébergée). Plusieurs comptes possibles.
2. `g f` : les PR et issues qui te concernent, groupées (À relire, Assigné, Les miens, Mentions), avec l'état de la CI ; sélecteur d'avatars entre comptes.
3. `Entrée` ouvre la page de la PR (état, CI, commentaire GitHub), `o` l'ouvre dans le navigateur, `t` en fait une tâche liée.
4. Mentionne une PR dans un doc avec `@` : la PR liste le doc dans ses références, et son état reste à jour même après fusion.
5. `g r` : tes dépôts Git (« + » pour en ajouter). Modifications : `espace` indexe un fichier, `Entrée` ouvre le diff où `v` choisit des lignes et `s` les indexe (`u` les retire) ; `c` puis `⌘↵` committe (amend, sign-off). Historique : le graphe des branches et le diff de chaque commit. `f` / `p` / `⇧P` : fetch, pull (avance rapide), push.

## Phase 6 — Calendrier (Google)

Démo :

1. Réglages → Mail → « Reconnecter » (ou « Continuer avec Google ») : la connexion demande maintenant aussi le calendrier.
2. `g c` : l'agenda des 30 prochains jours, groupé par jour ; puces pour afficher / masquer chaque calendrier ; sélecteur d'avatars si plusieurs comptes.
3. `c` crée un événement (journée entière possible), `e` modifie les tiens, `#` supprime (après confirmation). Rien n'est envoyé aux invités.
4. 10 minutes avant un événement : notification (Réglages → Notifications → Événements du calendrier).

## Phase 3 — Compte GitHub et synchronisation multi-appareils

Démo :

1. Premier lancement : écran d'accueil, rien d'autre n'est accessible. Si l'app ne connaît pas encore l'OAuth App GitHub, elle demande une fois son Client ID.
2. « Se connecter avec GitHub » : le navigateur ouvre github.com/login/device et Orbit affiche le code à saisir (bouton Copier). Après validation sur GitHub, Orbit s'ouvre.
3. Le jeton reste dans le trousseau, le profil (login, nom, e-mail, avatar) dans Orbit : les lancements suivants passent directement, même hors ligne.
4. Réglages → Compte : qui est connecté, « Se déconnecter » (les données restent, la session serveur est révoquée).
5. Réglages → Compte → Synchronisation : l'adresse du serveur (`orbit-server`). Docs, tâches, tags, liens et notes de coffres se synchronisent ; deux appareils qui modifient hors ligne convergent (`cargo test -p orbit-sync -- --ignored`, avec Postgres local).
6. Serveur : `crates/orbit-server` (Dockerfile, config Traefik dans `deploy/traefik/`). ADR 0014.

## Phase 5 — Email

Démo (app lancée) :

1. Réglages (`⌘,`) → Mail : une fois, l'ID et le secret de ton client Google Cloud, puis « Continuer avec Google » (le navigateur s'ouvre). Le jeton va dans le trousseau du système. Le mot de passe d'application reste possible dans « Autres méthodes ».
2. `g m` : la boîte, avec les onglets Signal / Noise / Archivées (`1` `2` `3`). Les newsletters et notifications arrivent dans Noise.
3. `e` archive (aussi sur le serveur, `⌘Z` annule), `s` étoile, `#` corbeille, `m` reclasse l'expéditeur dans l'autre onglet, `c` écrit un message. Les libellés Gmail et les avatars s'affichent sur chaque ligne ; les catégories Gmail (Promotions, Réseaux sociaux…) vont dans Noise.
4. `Entrée` ouvre la conversation (marquée lue ici et sur le serveur) : `r` répond, `⇧R` répond à tous, `⌘↵` envoie, `t` crée une tâche liée.
5. Un mail lu ou archivé sur ton téléphone l'est aussi dans Orbit à la synchro suivante (toutes les 2 minutes, ou le bouton de synchro).
6. Un nouveau mail Signal non lu notifie (Réglages → Notifications → Nouveaux mails).

Livré :

- `orbit-mail` : IMAP par lots bornés, SMTP, analyse, Signal / Noise, fils de conversation ; TLS vérifié contre Gmail et Infomaniak.
- Stockage local-first avec actions en attente, réconciliation avec les autres appareils, mail exclu du serveur MCP (ADR 0013).
- Tests de bout en bout contre un serveur GreenMail local (`cargo test -- --ignored`).

## Phase 4 — Recherche unifiée, Home, notifications

Démo (`pnpm dev`) :

1. `/` ouvre la recherche dans le split actif. Tape (les résultats suivent la frappe, sans tenir compte des accents) ; `"…"` cherche une phrase exacte ; filtre par type ou par tag (au moins un / tous).
2. `↓` passe aux résultats, `l` ouvre l'aperçu du contenu, `h` le ferme, `Entrée` ouvre.
3. Home : le fil du travail ouvert, avec un point pour ce qui est non lu. `e` termine une tâche (ou archive un doc), `⌘Z` annule, `f` donne le focus aux filtres (Non lu / Lu / Tout, types).
4. Mets une échéance à aujourd'hui sur une tâche : après 9 h, une notification arrive (système et centre). La cloche du rail affiche le nombre de non-lues ; `g n` ouvre le panneau, `Entrée` ouvre la tâche.
5. Réglages → Notifications : Système / Dans Orbit / Muet, Ne pas déranger, notification de test.
6. Splits : `⌘\` (ou `Ctrl-w v`) côte à côte, `⌘⇧\` (ou `Ctrl-w s`) en dessous, imbricables ; `⇧H/J/K/L` (ou `Ctrl-w h/j/k/l`) pour se déplacer.
7. Mode vim : `:` ouvre la ligne de commande (`:e plan`, `:vs`, `:sp`, `:task Appeler Camille`, `:done`, `:q`, `:set theme=light`, Tab pour compléter, ↑/↓ pour l'historique) ; `gg` / `G` et `Ctrl-d` / `Ctrl-u` dans les listes.

Livré :

- `orbit-search` (tantivy) et bench reproductible : `cargo bench -p orbit-search`, **p95 = 4 ms sur 50 000 blocks** (budget 50 ms) (ADR 0011).
- Indexation incrémentale par triggers SQL, qui couvre l'app, la synchro des coffres et le serveur MCP.
- Home actionnable avec lu / non lu, mise à jour optimiste et annulation ; centre de notifications et rappels d'échéance (ADR 0012).

## Phase 2 — Docs, tâches, @mentions, coffres Markdown

Démo (`pnpm dev`) :

1. `g d`, puis `c` : nouveau doc. Écris ; `/` ouvre le menu de blocs (titres, listes, checklist, citation, code, tableau, séparateur). L'enregistrement est automatique.
2. Tape `@` puis le début d'un titre : la mention devient une pill. Survole-la pour l'aperçu ; elle suit en direct le titre et le statut de sa cible.
3. Ouvre la tâche mentionnée : le doc apparaît dans « Références », avec sa phrase. Change le statut (menu Statut) : la pill du doc change aussi.
4. Tâches : statut, priorité, échéance, tags. `g t` affiche la liste groupée par statut ; `v` bascule en kanban (`h`/`l` changent de colonne, `j`/`k` de carte, `⇧←`/`⇧→` déplacent la carte, ou glisser-déposer).
5. Tags colorés : bouton Tags sur n'importe quel block, création à la volée.
6. Docs → « Coffres Markdown » → `+` : choisis ton dossier Obsidian. Les notes apparaissent ; les `[[wikiliens]]` deviennent des backlinks. Une modification faite dans Obsidian apparaît dans Orbit, et une modification faite dans Orbit réécrit le fichier.
7. `⌘K` → « Importer un fichier Markdown » / « Exporter en Markdown ».

Livré :

- Éditeur Tiptap + Loro, sauvegarde automatique sans écriture à l'ouverture, `Esc` pour quitter l'éditeur (ADR 0007).
- Mentions vivantes, liens remplacés dans la même transaction que le contenu, panneau Références (ADR 0008).
- Coffres Markdown avec watcher, écriture atomique, conflits détectés (ADR 0009).
- Recherche insensible aux accents, listes jusqu'à 10 000 blocks, erreurs de démarrage affichées (audit).
- Notes de coffre avec frontmatter, callouts, embeds, maths… ouvertes en lecture seule (Orbit ne les réécrit jamais de façon approximative) ; date du fichier vérifiée avant chaque écriture.

### En plus : Réglages et serveur MCP

8. `⌘,` ouvre les Réglages : thème (système possible), raccourcis (Modifier → tape la combinaison ; conflits refusés), coffres, Données.
9. Réglages → Claude (MCP) : copie la commande `claude mcp add …` dans un terminal. Claude peut alors chercher, lire, créer et mettre à jour tes tâches et docs ; les changements apparaissent dans Orbit en quelques secondes.

## Phase 1 — Shell keyboard-first

Démo (`pnpm dev`) :

1. `⌘K` → « Créer des données de démo » (en dev) remplit le workspace.
2. Rail d'icônes à gauche, sidebar du module (récents, bouton Nouveau), liste groupée par temps et aperçu.
3. `g h` / `g m` / `g d` / `g t` changent de module ; `j`/`k` naviguent ; `Entrée` ouvre ; `⇧Entrée` ouvre dans un nouveau split.
4. `⌘\` crée un split, `⇧H` / `⇧L` changent de split, `⌥[` / `⌥]` reculent et avancent dans l'historique du split, `⇧Esc` maximise, `⌘Esc` ferme. La disposition est conservée au redémarrage.
5. `⌘K` ouvre la palette : recherche floue dans les commandes et par titre dans tous les blocks.
6. `c` crée un doc ou une tâche selon le module, `?` affiche tous les raccourcis.

Livré :

- Registre de raccourcis (séquences, suspension dans les champs et dialogues), palette, aide générée (ADR 0005).
- Modèle de splits pur et persistant (ADR 0006).
- Commandes `list_blocks`, `search_blocks`, `get_block`, `create_block`.
- Couleurs par type de block (contraste vérifié), icônes Lucide, barre de titre intégrée sur macOS.
- Test de parcours clavier de bout en bout.

## Phase 0 — Fondations

Démo :

1. `pnpm install && pnpm dev` ouvre la fenêtre Orbit : sidebar (modules avec raccourcis à venir), liste virtualisée de 10 000 éléments, panneau de détail.
2. Dans la liste : `j`/`k` ou flèches pour naviguer, `Home`/`End`, `Entrée` ouvre un dialogue (`Esc` le ferme et rend le focus à la liste).
3. Le bouton **Actions** ouvre un menu clavier avec raccourcis affichés à droite.
4. L'onglet **Workspace** affiche le résultat de la commande typée `workspace_stats`, lue dans `orbit.db` (SQLite WAL, migrations appliquées au démarrage).
5. Le bouton **Thème** en bas de la sidebar bascule clair/sombre ; le choix est conservé au redémarrage.

Livré :

- Workspace Cargo (8 crates) + pnpm, CI GitHub Actions 3 OS (lint, tests, `tauri build`, smoke launch Linux).
- `orbit-core` : `Block`, `Link`, `Tag`, `Property` + ports ; `orbit-store` : adapter SQLite.
- IPC typé tauri-specta, bindings vérifiés en CI.
- Thème tokens clair/sombre, composants `List`, `Kbd`, `Pill`, `Tabs`, `Menu`, `Dialog`.
- ADR 0001 à 0004.
