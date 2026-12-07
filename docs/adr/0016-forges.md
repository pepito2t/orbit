# 0016 — Forges (GitHub, GitLab)

- Statut : accepté
- Date : 2026-12-07

## Décisions

- **Comptes** : plusieurs GitHub (github.com, Enterprise) et GitLab (gitlab.com, auto-hébergé), avec un jeton personnel vérifié à l'ajout (permission manquante nommée : `repo` pour un jeton GitHub classique, `read_api` pour GitLab). Jeton dans le trousseau. Instances en https seulement. Plus tard : OAuth.
- **Les items sont des blocks** (`issue`, `pull_request`) : cherchables, mentionnables, liables aux tâches. Pour ça, la contrainte CHECK sur `blocks.kind` a été retirée (migration 0014, reconstruction de table selon la procédure SQLite, sauvegarde automatique avant toute migration, testée sur une base peuplée).
- **Id stable** : dérivé (UUID v5) de l'hôte, du dépôt, du type et du numéro. La même PR a le même block sur chaque appareil : une mention synchronisée pointe juste. Les détails vivants (état, CI, libellés) restent par appareil (`forge_items`).
- **Volume** : seuls deviennent des blocks les items qui concernent l'utilisateur (relecture demandée, assigné, auteur, mentionné). Un item qui sort de la boîte garde son block ; s'il est mentionné quelque part, son état continue d'être rafraîchi (20 au plus par passe).
- **CI** : GitHub, check runs puis statuts de commit en repli ; GitLab, `head_pipeline`. Calculée pour les 20 PR les plus récentes.
- **Limites d'appels** : un compte limité attend l'heure de reprise annoncée par la forge.
- **Écriture** : commenter (GitHub) uniquement sur action explicite ; « Transformer en tâche » crée une tâche liée.
- **Versions mélangées** : un block d'un type inconnu (envoyé par une version plus récente) est mis de côté (`sync_deferred`) et appliqué après mise à jour, au lieu de casser la synchro.
- **Liens externes** : ouverts dans le navigateur par une commande Rust qui n'accepte que http(s).

## Reporté

Requêtes conditionnelles (ETag), commentaires GitLab, assignation, notifications de forge, OAuth.
