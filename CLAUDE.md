# Orbit

Desktop workspace, mouse first with keyboard shortcuts as a bonus (ADR 0034). Full spec: `docs/SPEC.md`. Decisions: `docs/adr/`.

## Project rules

- Work phase by phase (SPEC §5). At the end of a phase: green tests, clean clippy, green CI, demo in `docs/CHANGELOG.md`, README up to date, then stop and wait for validation.
- Never read or copy Macro's source code (AGPLv3). No Macro name, logo, asset or text.
- Mandated stack (SPEC §2). If a choice blocks, stop and propose a reasoned alternative.
- Hexagonal architecture: `orbit-core` without I/O; adapters implement the traits of `orbit-core::ports`.
- No `unwrap()`/`expect()` outside tests. `thiserror` in crates, `anyhow` in the app, logs via `tracing`.
- All colors via CSS variables (`apps/desktop/src/theme/tokens.css`). No hard-coded color in components.
- More than 2 new dependencies for a feature: justify them (PR + ADR if structural).
- One ADR (`docs/adr/NNNN-title.md`) per structural decision.
- Everything in the repository is written in English: code, comments, docs, ADRs, changelog, commit messages, issues and PRs. The app UI is English by default and translated through `t()`; French lives only in `apps/desktop/src/i18n`.

## Comments

- Non-trivial Rust (lifetimes, async, ownership, generic traits): short pedagogical comment, one or two lines.
- Elsewhere: zero comments, except a non-obvious WHY.

## Commands

```bash
pnpm install
pnpm dev                 # tauri dev
pnpm check               # biome + tsc
pnpm test                # vitest
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo nextest run --workspace
```
