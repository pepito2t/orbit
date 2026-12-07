# 0003 — IPC typé avec tauri-specta

- Statut : accepté
- Date : 2026-12-07

## Contexte

Le front appelle des commandes Rust. Les types doivent rester synchronisés sans les écrire deux fois.

## Décision

- `tauri-specta` 2.0.0-rc.29 + `specta` rc.28 + `specta-typescript` 0.0.15, versions épinglées (`=`) car pré-release.
- `apps/desktop/src/bindings.ts` est généré par le test `export_bindings` (`pnpm bindings`) et commité. La CI le régénère et échoue s'il diffère.
- Les types du domaine dérivent `specta::Type` derrière la feature `specta` d'`orbit-core` : le core reste sans dépendance par défaut.
- Les commandes renvoient `Result<T, CommandError>`. `CommandError` est générique (`{ kind: "Internal" }`) ; le détail est loggué via `tracing`, jamais envoyé au front.
- Avec cette version, une erreur de commande est une **exception** côté TS (la promesse est rejetée avec le `CommandError`), pas un objet `Result`.
- Pas de commentaire `///` sur les commandes : specta les recopie dans `bindings.ts`.

## Conséquences

- Ajouter une commande = l'écrire, l'ajouter à `collect_commands!`, lancer `pnpm bindings`.
