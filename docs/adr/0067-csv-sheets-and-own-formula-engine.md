# 0067. Sheets are CSV files; formulas run on a small engine of our own

Date: 2026-12-13 · Status: superseded by [0089](0089-sheets-open-in-their-own-app.md)

## Context

Notes needs an Excel-like spreadsheet with formulas, next to the Notion-like bases. The notes folder stays the source of truth the user owns (ADR 0026), so a sheet must be a file other apps read. Formulas need a parser, functions, recalculation and the usual errors. HyperFormula is GPL or commercial; GPL is excluded.

## Decision

- **A sheet is a `.csv` file** in the notes folder. A formula is stored as the cell's text (`=SUM(A1:A3)`), as Excel and LibreOffice write it when they save CSV, so the file opens everywhere and other apps recompute it.
- **Round trip:** the reader keeps the file's delimiter (`,`, `;` or tab, from the first line), line ending, trailing newline and ragged rows; the writer quotes only cells that need it. Opening and saving an untouched file gives the same bytes. Trailing empty rows are dropped when an edit leaves them.
- **No sidecar.** Column widths are view state, kept per file in local storage; the file stays plain CSV. Number formats, colours and merged cells are out of scope: a sidecar (`name.csv.orbit.json`) can come later if they are needed, and nothing here blocks it.
- **Our own engine** (`apps/desktop/src/sheet/formula.ts`, no dependency): a tokenizer, a Pratt parser and an evaluator, about 800 lines.
  - Why not a library: `fast-formula-parser` (MIT) pulls `chevrotain` plus helper packages and brings hundreds of functions we would not test; `formula.js` (MIT) has functions but no parser, so we would still write the parser, the references and the recalculation, which are the hard part. The functions asked for are a few lines each; the whole engine is pure, fully tested logic, and keeps the "two dependencies" budget.
  - Values: number, text, boolean, empty, error and a date (an Excel serial, shown as ISO; a date plus days stays a date).
  - Operators `+ - * / ^ & % = <> < > <= >=` with Excel's precedence (`-2^2` is 4), references `A1`, `$A$1`, ranges `A1:B3`, `,` or `;` between arguments.
  - Functions: SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, IF (lazy: only the branch taken runs), AND, OR, ROUND (half away from zero, without float noise), CONCAT / CONCATENATE, TODAY, VLOOKUP (exact and sorted lookups).
  - Errors: `#REF!` (deleted cells, a VLOOKUP column past the table), `#DIV/0!`, `#NAME?` (unknown function or name), `#VALUE!` (wrong types or argument count), `#N/A` (VLOOKUP miss), `#ERROR!` (a formula that does not parse), `#CYCLE!` (a circular reference).
- **Recalculation pulls:** a cell's value is computed when it is read and cached until the next edit, which drops the cache. Only the cells on screen (and what they depend on) are ever computed, so a 10k-row sheet stays cheap; a dependency graph for incremental invalidation is not needed at this size. A deep chain (10k running totals) does not overflow the stack: past 200 nested formulas the engine computes the deepest cell first and retries.
- **References follow edits:** inserting or deleting rows and columns rewrites every formula so it points at the same cells (a range shrinks or grows; references to deleted cells become `#REF!`). Copy, paste, fill and sort move relative references as Excel does; `$` parts stay.
- **The grid** (`SheetView`) is virtualized on rows with `@tanstack/solid-virtual`, already a dependency. Sorting and filtering keep row 1 as the header. Filtering is view state and never changes the file.

## Consequences

- No new dependency. New functions are one entry in the `FUNCTIONS` table plus a test line.
- Whole-column ranges (`A:A`), cross-file references, array formulas and named ranges are not supported yet.
- A sheet opened in Excel shows the same formulas; a function we lack shows `#NAME?` in Orbit only.
