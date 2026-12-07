# 0009 — Coffres Markdown (Obsidian, ZenNotes…)

- Statut : accepté
- Date : 2026-12-07

## Décision

- Un coffre est un dossier choisi par l'utilisateur. La boîte de dialogue est ouverte par Rust : la page ne fournit jamais de chemin où l'app écrit.
- **Synchronisation** (`vaults::sync_vault`) :
  - parcours des `.md` en ignorant les entrées cachées (`.obsidian`, `.trash`, `.git`), sans suivre les liens symboliques de dossiers ;
  - un fichier nouveau devient un block Doc ; un fichier modifié (date différente) met à jour son contenu et ses liens ; un fichier supprimé supprime son block ;
  - un fichier disparu dont le contenu est identique à un seul fichier apparu dans la même passe est un renommage ou un déplacement : le block garde ses tags, propriétés, liens et état lu ;
  - un fichier évincé par iCloud (`.Nom.md.icloud`) garde son block ; un fichier illisible est ignoré et retenté à la passe suivante ;
  - ajout, renommage ou suppression d'un fichier : les liens des autres notes sont recalculés depuis le cache, et seules les lignes de liens qui changent sont réécrites (le contenu et la date des notes restent intacts).
- **Surveillance** : une sync au démarrage, puis un watcher `notify` par coffre, avec une pause de 400 ms pour regrouper les rafales d'écritures. L'UI est prévenue par l'événement `workspace-changed`.
- **Titre** = nom du fichier, non renommable depuis Orbit pour l'instant (renommer le fichier casserait les `[[liens]]` des autres notes).
- **Retirer un coffre** retire ses notes d'Orbit ; les fichiers restent intacts.

## Dépendances ajoutées

- Rust : `notify` (surveillance des dossiers), `tauri-plugin-dialog` (dialogues natifs ouverts côté Rust), `unicode-normalization` (recherche sans accents, migration 0002).
- JS, imposés par la pile éditeur de la spec : `@tiptap/*`, `@floating-ui/dom` (pair de `@tiptap/suggestion`), `loro-crdt`, `loro-prosemirror`.
