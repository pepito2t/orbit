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

## Reporté (pour la parité GitFourchette)

Rebase / merge / cherry-pick / revert avec résolution de conflits guidée, stash, tags, blame, comparaison de deux commits, recherche dans l'historique, annuler les modifications d'un fichier.
