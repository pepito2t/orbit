# 0001 — Monorepo et architecture hexagonale

- Statut : accepté
- Date : 2026-12-07

## Contexte

Orbit mélange un cœur Rust (stockage, recherche, mail, IA) et une UI SolidJS dans une app Tauri. Développeur solo : il faut une structure lisible et des frontières nettes.

## Décision

- Un seul repo : workspace Cargo (`crates/*` + `apps/desktop/src-tauri`) et workspace pnpm (`apps/*`).
- `orbit-core` = domaine pur, sans I/O ni runtime. Il définit les **ports** (`orbit_core::ports`) : traits async que les adapters implémentent (`orbit-store` pour SQLite, plus tard mail, IA…).
- `src-tauri` ne contient que des commandes fines qui délèguent aux crates.
- Les 8 crates de la spec existent dès la Phase 0 ; celles qui ne servent pas encore ne contiennent qu'une ligne de doc.
- Lints partagés au niveau workspace : `unwrap_used` / `expect_used` refusés hors tests, `unsafe_code` interdit.

## Conséquences

- Le domaine se teste sans base ni réseau.
- Les ports utilisent `fn … -> impl Future + Send` (async natif) : pas de dépendance `async-trait`, mais les traits ne sont pas utilisables en `dyn`. Acceptable tant qu'on injecte des types concrets.
