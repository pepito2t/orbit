# 0089 — Sheets open in their own app

- Status: accepted
- Date: 2026-12-29
- Supersedes ADR 0067, amends ADR 0065

## Context

Orbit carried a spreadsheet grid and its own formula engine. Numbers, Excel and LibreOffice do this better, on the same `.csv` files.

## Decisions

- The grid, the formula engine and "New sheet" are removed.
- `.csv` stays a plain file kind: it is listed in the Notes tree and still synced. Dropping the kind would make vault sync read every sheet as deleted.
- A click opens the file in the system's app for it (`open_plain_file`, same path checks as reading). `![[x.csv]]` shows as a chip.
- No file is changed or deleted.
