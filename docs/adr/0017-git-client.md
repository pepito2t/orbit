# 0017 — Client Git local

- Statut : accepté
- Date : 2026-12-07

## Contexte

Objectif : les fonctions de GitFourchette dans Orbit (GitFourchette est sous GPL : on n'en reprend ni le code ni le look).

## Décisions

- **Moteur : la commande `git`**, pas une bibliothèque. Les hooks, la signature des commits, les credential helpers et la config SSH de l'utilisateur marchent comme dans un terminal ; libgit2 en ignore une partie. Sorties lues en format machine (`status --porcelain=v2 -z`, `log` séparé par NUL).
- **Jamais d'invite cachée** (`GIT_TERMINAL_PROMPT=0`), lectures sans verrou d'index (`GIT_OPTIONAL_LOCKS=0`), réseau (fetch, pull, push) abandonné après 2 minutes. Les commandes tournent sur un thread bloquant.
- **Indexation à la ligne** : Orbit construit un patch avec les seules lignes choisies et le passe à `git apply --cached` ; à l'envers pour retirer de l'index. Une signature du hunk accompagne la demande : si le fichier a changé entre l'affichage et l'action, rien n'est indexé.
- **Sûreté** : seuls les dépôts ajoutés par l'utilisateur sont touchés ; noms de branches et ids de commit validés avant d'atteindre git ; `pull` en avance rapide seulement (jamais de merge implicite) ; le premier push fixe l'upstream.
- **Graphe** : calculé en Rust (colonnes stables, segments par demi-ligne), dessiné en SVG ligne par ligne.
- Les objets Git ne deviennent pas des blocks (volume) ; plus tard, seulement quand on les mentionne.
- **Tout Git sous une icône** : un onglet par dépôt ; la colonne latérale commune aux modules liste Modifications, Historique, Branches, Remotes, Tags et Stashes, et pilote la zone principale. Les actions passent par un seul menu (`Entrée` ou `a`) plutôt que par une touche chacune.
- **Noms validés en Rust** (règles de `check-ref-format`, rien qui commence par `-`), ids de commit en hexadécimal, chemins après `--`, stash désigné par son numéro.
- **Opérations interrompues** : merge, rebase, cherry-pick et revert non interactifs. L'état vient des fichiers que git garde (`MERGE_HEAD`, `rebase-merge`…, via `rev-parse --git-path`), jamais de ses messages. `GIT_EDITOR=true` : aucun éditeur ne peut bloquer, le message préparé par git est gardé.
- **Destructif, avec confirmation** : annuler un fichier (un fichier non suivi est supprimé), supprimer une branche (`-d`, puis `-D` seulement si l'utilisateur confirme), un tag, un stash, abandonner une opération. Le stash inclut les fichiers non suivis.

## Reporté (pour la parité GitFourchette)

Rebase interactif, choix « nous / eux » d'un conflit en un geste, push des tags et suppression de branches distantes, sous-modules.
