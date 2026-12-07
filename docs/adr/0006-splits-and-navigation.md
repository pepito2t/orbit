# 0006 — Splits et navigation

- Statut : accepté
- Date : 2026-12-07

## Contexte

Plusieurs panneaux côte à côte, chacun avec son propre historique, sans perdre le focus clavier.

## Décision

- **Modèle pur** (`app/layout.ts`) : `Layout { panes, focused, maximized }`, chaque `Pane` a un historique de `Route` (`module` ou `block`). Toutes les opérations (naviguer, retour, suivant, ouvrir dans un nouveau split, fermer, focus, maximiser) sont des fonctions pures testées.
- **Store Solid** avec `reconcile` par `id` de pane : un pane garde son composant (et son état) quand les autres changent.
- **Limites** : 6 splits maximum (au-delà, le dernier est réutilisé), 50 entrées d'historique par pane, jamais 0 pane.
- **Persistance** en `localStorage`, validée au chargement : tout ce qui est mal formé est écarté plutôt que de faire échouer l'app. Un block supprimé affiche « Ce block n'existe plus ».
- **Arbre de splits** (mis à jour Phase 4) : `Layout.tree` décrit l'agencement. Les feuilles désignent les panes ; un split est « row » (côte à côte, `:vs`) ou « column » (empilé, `:sp`) et partage l'espace à parts égales. Découper dans le même sens qu'un split parent ajoute un frère plutôt qu'un niveau, comme vim. Fermer un pane remplace un split à un seul enfant par cet enfant.
- **Focus directionnel** : `⇧H/J/K/L` et `Ctrl-w h/j/k/l` vont au pane le plus proche dans cette direction, calculé sur la géométrie de l'arbre. Jusqu'à 6 panes.
- Un layout sauvegardé sans arbre, ou avec un arbre incohérent, est remis en une rangée côte à côte.
- Pas encore de redimensionnement à la souris : les parts restent égales.
- **Focus** : chaque pane désigne son élément principal (`data-autofocus`). Il reçoit le focus quand le pane devient actif ou change de route, et quand son contenu finit de charger si rien d'autre n'a le focus. Un dialogue dont l'élément d'origine a disparu rend le focus au pane actif (événement `orbit:restore-focus`).

## Conséquences

- Un test de parcours (`App.test.tsx`) vérifie l'élément focalisé après chaque étape clavier.
