# 0007 — Stockage des documents

- Statut : accepté
- Date : 2026-12-07

## Contexte

Docs et descriptions de tâches sont du texte riche, éditable hors-ligne et synchronisable entre appareils (Phase 3). Les notes Obsidian / ZenNotes doivent rester des fichiers `.md` lisibles par ces outils.

## Décision

| Doc | Source de vérité | Copie |
|---|---|---|
| Doc Orbit (doc, description de tâche) | Snapshot Loro dans `doc_contents.snapshot` | Markdown dans `doc_contents.markdown` (recherche, export) |
| Note d'un coffre | Le fichier `.md` sur le disque | Markdown en cache dans `doc_contents.markdown` |

- **Éditeur** : Tiptap 3 (ProseMirror) sans framework, monté dans un composant Solid. Il est lié à Loro via `loro-prosemirror`, qui gère aussi l'annulation (l'historique Tiptap est désactivé pour ces docs).
- **Sauvegarde automatique** 600 ms après la dernière frappe, et au démontage. Si le Markdown produit est identique au dernier enregistré, rien n'est écrit : ouvrir un doc ne le modifie pas.
- **Markdown importé** sans historique Loro : il est enregistré une fois pour créer le snapshot.
- **Fichiers de coffre** : écriture atomique (fichier temporaire puis renommage). Avant d'écrire, Orbit compare la date de modification du fichier à celle qu'il a lue. Si le fichier a changé ailleurs, il refuse d'écraser (`Conflict`). Si seul l'horodatage a bougé (même texte), l'éditeur réenregistre ; sinon il garde le texte tapé et affiche un bandeau « Garder ma version » / « Prendre la version du fichier ». Un doc Orbit fait de même, et un corps écrit par Claude avant le premier enregistrement de l'éditeur compte comme un conflit.
- **Markdown sans snapshot** (écrit par Claude via MCP) : l'ancien snapshot est gardé (`base_snapshot`) et l'éditeur applique le Markdown comme une modification sur cet historique, pour que la fusion avec un autre appareil ne duplique rien.
- Le snapshot traverse l'IPC en tableau JSON de nombres (`shortcut` noté dans le code).
- **Chargement** : Loro (WebAssembly inclus en base64) et l'éditeur sont chargés au premier doc ouvert, pas au démarrage. Le bundle de démarrage passe de 7 Mo à 243 Ko.

## Conséquences

- La Phase 3 synchronisera les docs Orbit en échangeant des mises à jour Loro. Les notes de coffre suivront le fichier, la synchro de fichiers restant l'affaire de l'utilisateur.
- Une modification faite dans Orbit pendant une modification externe du même fichier n'est jamais écrasée automatiquement : l'utilisateur choisit. Fermer le volet pendant ce choix abandonne le texte tapé.
