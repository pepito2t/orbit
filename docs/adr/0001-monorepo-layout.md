# 0001 — Monorepo and hexagonal architecture

- Status: accepted
- Date: 2026-12-07

## Context

Orbit combines a Rust core (storage, search, mail, AI) and a SolidJS UI in a Tauri app. Solo developer: the structure must be readable and the boundaries clear.

## Decision

- A single repo: Cargo workspace (`crates/*` + `apps/desktop/src-tauri`) and pnpm workspace (`apps/*`).
- `orbit-core` = pure domain, no I/O or runtime. It defines the **ports** (`orbit_core::ports`): async traits that adapters implement (`orbit-store` for SQLite, later mail, AI…).
- `src-tauri` contains only thin commands that delegate to the crates.
- The 8 crates from the spec exist from Phase 0; those not yet in use contain only a one-line doc.
- Lints shared at the workspace level: `unwrap_used` / `expect_used` denied outside tests, `unsafe_code` forbidden.

## Consequences

- The domain is tested without a database or network.
- Ports use `fn … -> impl Future + Send` (native async): no `async-trait` dependency, but the traits cannot be used as `dyn`. Acceptable as long as concrete types are injected.
