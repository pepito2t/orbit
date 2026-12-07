# 0005 — Modèle de keymap

- Statut : accepté
- Date : 2026-12-07

## Contexte

Orbit doit être utilisable 100 % au clavier, avec des raccourcis simples (`c`, `?`), des combinaisons (`⌘K`, `⌥[`) et des séquences (`g h`), sur macOS, Windows et Linux.

## Décision

- **Registre unique** (`keymap/keymap.ts`) : chaque commande a un id, un titre, un groupe, ses raccourcis et une condition `when`. La palette `⌘K` et l'écran d'aide `?` sont générés depuis ce registre.
- **Un seul écouteur** `keydown` sur `window`, en phase de bulle. Un composant qui gère une touche lui-même (la liste avec `j`/`k`/`Entrée`) appelle `preventDefault`, et le registre l'ignore : chaque touche a un seul propriétaire. Les touches de la liste sont publiées dans `LIST_KEYS` pour l'aide.
- **Correspondance** :
  - avec `mod` (⌘ sur macOS, Ctrl ailleurs) ou `alt` : comparaison sur `event.code` (touche physique), car Option change le caractère sur macOS (`⌥[` tape « “ ») ;
  - sans modificateur : comparaison sur `event.key` (caractère tapé), pour que `?` marche sur toutes les dispositions ; une lettre avec `shift` exige Shift, une lettre sans `shift` le refuse.
- **Séquences** de deux touches, délai 1 s, indicateur visuel pendant l'attente.
- **Suspension** : dans un champ texte, seules les combinaisons avec modificateur passent. Quand un dialogue ou un menu est ouvert, seules les commandes marquées `allowInOverlay` passent (`⌘K`).

## Conséquences

- Les raccourcis par défaut supposent une disposition US/ABC (`[`, `]`, `\`). Ils sont dans un seul tableau, prêts à être rendus configurables.
- `Ctrl+Esc` (fermer le split hors macOS) ouvre le menu Démarrer sur Windows : à remplacer quand la configuration utilisateur existera.
- `⇧J` / `⇧K` ne sont pas liés : les splits sont côte à côte uniquement (ADR 0006).
