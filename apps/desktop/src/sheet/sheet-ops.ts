import {
  type AxisEdit,
  type CellValue,
  FormulaError,
  formatValue,
  SheetDate,
  type SheetEngine,
  shiftFormula,
  translateFormula,
} from "./formula";

export type Rows = string[][];

/** A rectangle of cells, inclusive on both ends. */
export interface CellRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export function normalize(
  anchor: { row: number; col: number },
  focus: { row: number; col: number },
): CellRange {
  return {
    top: Math.min(anchor.row, focus.row),
    left: Math.min(anchor.col, focus.col),
    bottom: Math.max(anchor.row, focus.row),
    right: Math.max(anchor.col, focus.col),
  };
}

export function cellText(rows: Rows, row: number, col: number): string {
  return rows[row]?.[col] ?? "";
}

/** Writes a block of cell texts at (row, col), padding rows that are too short; the input is not mutated. */
export function writeBlock(rows: Rows, row: number, col: number, block: Rows): Rows {
  const next = rows.slice();
  block.forEach((line, offset) => {
    const target = row + offset;
    while (next.length <= target) next.push([]);
    const cells = (next[target] ?? []).slice();
    while (cells.length < col) cells.push("");
    line.forEach((text, index) => {
      cells[col + index] = text;
    });
    next[target] = cells;
  });
  return next;
}

export function readBlock(rows: Rows, range: CellRange): Rows {
  const block: Rows = [];
  for (let row = range.top; row <= range.bottom; row++) {
    const line: string[] = [];
    for (let col = range.left; col <= range.right; col++) line.push(cellText(rows, row, col));
    block.push(line);
  }
  return block;
}

export function clearRange(rows: Rows, range: CellRange): Rows {
  const blank = readBlock(rows, range).map((line) => line.map(() => ""));
  return writeBlock(rows, range.top, range.left, blank);
}

/** A block copied from (fromRow, fromCol) as it reads pasted at (toRow, toCol): formulas follow the move. */
export function moveBlock(block: Rows, rowOffset: number, colOffset: number): Rows {
  return block.map((line) => line.map((text) => translateFormula(text, rowOffset, colOffset)));
}

function shiftAll(rows: Rows, edit: AxisEdit): Rows {
  return rows.map((line) => line.map((text) => shiftFormula(text, edit)));
}

export function insertRows(rows: Rows, at: number, count: number): Rows {
  const shifted = shiftAll(rows, { axis: "row", at, count });
  while (shifted.length < at) shifted.push([]);
  shifted.splice(at, 0, ...Array.from({ length: count }, () => []));
  return shifted;
}

export function deleteRows(rows: Rows, at: number, count: number): Rows {
  const shifted = shiftAll(rows, { axis: "row", at, count: -count });
  shifted.splice(at, count);
  return shifted;
}

export function insertColumns(rows: Rows, at: number, count: number): Rows {
  return shiftAll(rows, { axis: "col", at, count }).map((line) => {
    if (line.length <= at) return line;
    const next = line.slice();
    next.splice(at, 0, ...Array.from({ length: count }, () => ""));
    return next;
  });
}

export function deleteColumns(rows: Rows, at: number, count: number): Rows {
  return shiftAll(rows, { axis: "col", at, count: -count }).map((line) => {
    const next = line.slice();
    next.splice(at, count);
    return next;
  });
}

function sortKey(value: CellValue): [number, number | string] {
  if (value === null) return [3, 0];
  if (value instanceof FormulaError) return [4, value.code];
  if (typeof value === "number") return [0, value];
  if (value instanceof SheetDate) return [0, value.serial];
  if (typeof value === "boolean") return [2, value ? 1 : 0];
  return [1, value.toLowerCase()];
}

/**
 * Sorts the rows below the header row by the computed values of one column: numbers, then text,
 * then booleans, with empty cells and errors last either way. Formulas move like a copy, so a
 * row's `=A5*B5` reads `=A2*B2` once that row lands on row 2.
 */
export function sortRows(rows: Rows, engine: SheetEngine, col: number, descending: boolean): Rows {
  const order = rows
    .slice(1)
    .map((line, index) => ({ line, from: index + 1, key: sortKey(engine.value(index + 1, col)) }));
  const sign = descending ? -1 : 1;
  order.sort((a, b) => {
    const lastA = a.key[0] >= 3;
    const lastB = b.key[0] >= 3;
    if (lastA || lastB) return Number(lastA) - Number(lastB) || a.key[0] - b.key[0];
    if (a.key[0] !== b.key[0]) return sign * (a.key[0] - b.key[0]);
    const [, x] = a.key;
    const [, y] = b.key;
    return (
      sign *
      (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y)))
    );
  });
  const header = rows[0] ?? [];
  return [
    header,
    ...order.map(({ line, from }, index) =>
      line.map((text) => translateFormula(text, index + 1 - from, 0)),
    ),
  ];
}

/** Fills `target` (which contains `source`) by repeating the source cells, formulas moving with each copy. */
export function fillRange(rows: Rows, source: CellRange, target: CellRange): Rows {
  const height = source.bottom - source.top + 1;
  const width = source.right - source.left + 1;
  const block: Rows = [];
  for (let row = target.top; row <= target.bottom; row++) {
    const line: string[] = [];
    for (let col = target.left; col <= target.right; col++) {
      const fromRow = source.top + ((((row - source.top) % height) + height) % height);
      const fromCol = source.left + ((((col - source.left) % width) + width) % width);
      line.push(translateFormula(cellText(rows, fromRow, fromCol), row - fromRow, col - fromCol));
    }
    block.push(line);
  }
  return writeBlock(rows, target.top, target.left, block);
}

/** Row indices that pass a "contains" filter on one column; the header row always shows. */
export function filteredRows(
  rowCount: number,
  engine: SheetEngine,
  filter: { col: number; text: string } | null,
): number[] {
  const all = Array.from({ length: rowCount }, (_, index) => index);
  const needle = filter?.text.trim().toLowerCase();
  if (!filter || !needle) return all;
  return all.filter(
    (row) => row === 0 || formatValue(engine.value(row, filter.col)).toLowerCase().includes(needle),
  );
}
