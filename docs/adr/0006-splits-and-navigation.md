# 0006 — Splits et navigation

- Statut : accepté
- Date : 2026-12-07

## Contexte

Plusieurs panneaux côte à côte, chacun avec son propre historique, sans perdre le focus clavier.

## Décision

- **Modèle pur** (`app/layout.ts`) : `Layout { panes, focused, maximized }`, chaque `Pane` a un historique de `Route` (`module` ou `block`). Toutes les opérations (naviguer, retour, suivant, ouvrir dans un nouveau split, fermer, focus, maximiser) sont des fonctions pures testées.
- **Store Solid** avec `reconcile` par `id` de pane : un pane garde son composant (et son état) quand les autres changent.
- **Limites** : 4 splits maximum (au-delà, le dernier est réutilisé), 50 entrées d'historique par pane, jamais 0 pane.
- **Persistance** en `localStorage`, validée au chargement : tout ce qui est mal formé est écarté plutôt que de faire échouer l'app. Un block supprimé affiche « Ce block n'existe plus ».
- **Splits horizontaux uniquement** : `⇧H` / `⇧L` changent de split ; `⇧J` / `⇧K` restent libres.
- **Focus** : chaque pane désigne son élément principal (`data-autofocus`). Il reçoit le focus quand le pane devient actif ou change de route, et quand son contenu finit de charger si rien d'autre n'a le focus. Un dialogue dont l'élément d'origine a disparu rend le focus au pane actif (événement `orbit:restore-focus`).

## Conséquences

- Un test de parcours (`App.test.tsx`) vérifie l'élément focalisé après chaque étape clavier.
