export type ErrorCode = "#REF!" | "#DIV/0!" | "#NAME?" | "#VALUE!" | "#N/A" | "#ERROR!" | "#CYCLE!";

export class FormulaError {
  constructor(readonly code: ErrorCode) {}
}

/** A day as an Excel serial number (days since 1899-12-30), shown as an ISO date. */
export class SheetDate {
  constructor(readonly serial: number) {}
}

export type CellValue = number | string | boolean | null | FormulaError | SheetDate;

const MAX_COLUMNS = 16384;

export function columnName(index: number): string {
  let name = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

function columnIndex(letters: string): number {
  let index = 0;
  for (const letter of letters.toUpperCase()) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

export function cellName(row: number, col: number): string {
  return `${columnName(col)}${row + 1}`;
}

export function isFormula(text: string): boolean {
  return text.length > 1 && text.startsWith("=");
}

// ---------- Tokens ----------

interface Ref {
  row: number;
  col: number;
  absRow: boolean;
  absCol: boolean;
}

type Token =
  | { kind: "number"; value: number; start: number; end: number }
  | { kind: "string"; value: string; start: number; end: number }
  | { kind: "ref"; ref: Ref; start: number; end: number }
  | { kind: "name"; value: string; start: number; end: number }
  | { kind: "error"; value: ErrorCode; start: number; end: number }
  | { kind: "op"; value: string; start: number; end: number };

class ParseError extends Error {}

const ERROR_CODES: ErrorCode[] = [
  "#REF!",
  "#DIV/0!",
  "#NAME?",
  "#VALUE!",
  "#N/A",
  "#ERROR!",
  "#CYCLE!",
];
const OPERATORS = [
  "<>",
  "<=",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "^",
  "&",
  "=",
  "<",
  ">",
  "%",
  "(",
  ")",
  ",",
  ";",
  ":",
];
const NUMBER = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i;
const REF = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?![\w(])/;
const NAME = /^[A-Za-z_][\w.]*/;

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < source.length) {
    const rest = source.slice(index);
    const space = /^\s+/.exec(rest);
    if (space) {
      index += space[0].length;
      continue;
    }
    const start = index;
    const number = NUMBER.exec(rest);
    const ref = REF.exec(rest);
    const name = NAME.exec(rest);
    if (number) {
      index += number[0].length;
      tokens.push({ kind: "number", value: Number(number[0]), start, end: index });
    } else if (rest.startsWith('"')) {
      let value = "";
      index++;
      for (;;) {
        if (index >= source.length) throw new ParseError("unterminated string");
        if (source[index] === '"' && source[index + 1] === '"') {
          value += '"';
          index += 2;
        } else if (source[index] === '"') {
          index++;
          break;
        } else {
          value += source[index++];
        }
      }
      tokens.push({ kind: "string", value, start, end: index });
    } else if (ref && columnIndex(ref[2] ?? "") < MAX_COLUMNS && Number(ref[4]) > 0) {
      index += ref[0].length;
      tokens.push({
        kind: "ref",
        ref: {
          absCol: ref[1] === "$",
          col: columnIndex(ref[2] ?? ""),
          absRow: ref[3] === "$",
          row: Number(ref[4]) - 1,
        },
        start,
        end: index,
      });
    } else if (name) {
      index += name[0].length;
      tokens.push({ kind: "name", value: name[0].toUpperCase(), start, end: index });
    } else if (rest.startsWith("#")) {
      const code = ERROR_CODES.find((candidate) => rest.toUpperCase().startsWith(candidate));
      if (!code) throw new ParseError("unknown error literal");
      index += code.length;
      tokens.push({ kind: "error", value: code, start, end: index });
    } else {
      const op = OPERATORS.find((candidate) => rest.startsWith(candidate));
      if (!op) throw new ParseError(`unexpected ${rest[0]}`);
      index += op.length;
      tokens.push({ kind: "op", value: op, start, end: index });
    }
  }
  return tokens;
}

// ---------- Parser ----------

type Node =
  | { type: "literal"; value: CellValue }
  | { type: "ref"; row: number; col: number }
  | { type: "range"; top: number; left: number; bottom: number; right: number }
  | { type: "unary"; op: string; arg: Node }
  | { type: "binary"; op: string; left: Node; right: Node }
  | { type: "call"; name: string; args: Node[] }
  | { type: "name"; name: string };

const BINARY_PRECEDENCE: Record<string, number> = {
  "=": 1,
  "<>": 1,
  "<": 1,
  ">": 1,
  "<=": 1,
  ">=": 1,
  "&": 2,
  "+": 3,
  "-": 3,
  "*": 4,
  "/": 4,
  "^": 5,
};
const UNARY_PRECEDENCE = 6;

function parse(source: string): Node {
  const tokens = tokenize(source);
  let position = 0;
  const peek = (): Token | undefined => tokens[position];
  const isOp = (token: Token | undefined, value: string): boolean =>
    token?.kind === "op" && token.value === value;
  const expectOp = (value: string) => {
    if (!isOp(peek(), value)) throw new ParseError(`expected ${value}`);
    position++;
  };

  const primary = (): Node => {
    const token = tokens[position++];
    if (!token) throw new ParseError("unexpected end");
    switch (token.kind) {
      case "number":
        return { type: "literal", value: token.value };
      case "string":
        return { type: "literal", value: token.value };
      case "error":
        return { type: "literal", value: new FormulaError(token.value) };
      case "ref": {
        const next = tokens[position + 1];
        if (isOp(peek(), ":") && next?.kind === "ref") {
          position += 2;
          return {
            type: "range",
            top: Math.min(token.ref.row, next.ref.row),
            left: Math.min(token.ref.col, next.ref.col),
            bottom: Math.max(token.ref.row, next.ref.row),
            right: Math.max(token.ref.col, next.ref.col),
          };
        }
        return { type: "ref", row: token.ref.row, col: token.ref.col };
      }
      case "name": {
        if (!isOp(peek(), "(")) {
          if (token.value === "TRUE" || token.value === "FALSE") {
            return { type: "literal", value: token.value === "TRUE" };
          }
          return { type: "name", name: token.value };
        }
        position++;
        const args: Node[] = [];
        if (!isOp(peek(), ")")) {
          for (;;) {
            args.push(expression(0));
            if (isOp(peek(), ",") || isOp(peek(), ";")) position++;
            else break;
          }
        }
        expectOp(")");
        return { type: "call", name: token.value, args };
      }
      case "op": {
        if (token.value === "(") {
          const inner = expression(0);
          expectOp(")");
          return inner;
        }
        if (token.value === "-" || token.value === "+") {
          return { type: "unary", op: token.value, arg: expression(UNARY_PRECEDENCE) };
        }
        throw new ParseError(`unexpected ${token.value}`);
      }
    }
  };

  const expression = (minPrecedence: number): Node => {
    let left = primary();
    for (;;) {
      const token = peek();
      if (isOp(token, "%")) {
        position++;
        left = { type: "unary", op: "%", arg: left };
        continue;
      }
      const precedence = token?.kind === "op" ? BINARY_PRECEDENCE[token.value] : undefined;
      // `<=` keeps equal precedence for the caller, which makes every binary operator left-associative.
      if (token?.kind !== "op" || precedence === undefined || precedence <= minPrecedence) break;
      position++;
      left = { type: "binary", op: token.value, left, right: expression(precedence) };
    }
    return left;
  };

  const tree = expression(0);
  if (position < tokens.length) throw new ParseError("trailing tokens");
  return tree;
}

// ---------- Coercion ----------

function isError(value: unknown): value is FormulaError {
  return value instanceof FormulaError;
}

/** Excel shows at most 15 significant digits, which also hides float noise like 0.1 + 0.2. */
function formatNumber(value: number): string {
  return String(Number(value.toPrecision(15)));
}

const EPOCH = Date.UTC(1899, 11, 30);
const DAY = 86_400_000;

function serialToIso(serial: number): string {
  return new Date(EPOCH + Math.round(serial) * DAY).toISOString().slice(0, 10);
}

export function formatValue(value: CellValue): string {
  if (value === null) return "";
  if (typeof value === "number") return formatNumber(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof FormulaError) return value.code;
  if (value instanceof SheetDate) return serialToIso(value.serial);
  return value;
}

const NUMERIC_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** The value a non-formula cell's text stands for. */
export function literalValue(text: string): CellValue {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (NUMERIC_TEXT.test(trimmed)) return Number(trimmed);
  const upper = trimmed.toUpperCase();
  if (upper === "TRUE" || upper === "FALSE") return upper === "TRUE";
  return text;
}

function toNumber(value: CellValue): number | FormulaError {
  if (value === null) return 0;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof SheetDate) return value.serial;
  if (value instanceof FormulaError) return value;
  return NUMERIC_TEXT.test(value.trim()) ? Number(value.trim()) : new FormulaError("#VALUE!");
}

function toBoolean(value: CellValue): boolean | FormulaError {
  if (value === null) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (value instanceof SheetDate) return value.serial !== 0;
  if (value instanceof FormulaError) return value;
  const upper = value.toUpperCase();
  if (upper === "TRUE" || upper === "FALSE") return upper === "TRUE";
  return new FormulaError("#VALUE!");
}

function typeRank(value: CellValue): number {
  if (typeof value === "string") return 1;
  if (typeof value === "boolean") return 2;
  return 0;
}

/** Excel ordering: numbers < text < booleans, text compared without case; an empty cell takes the other side's type. */
function compare(left: CellValue, right: CellValue): number {
  const emptyLike = (other: CellValue): CellValue =>
    typeof other === "string" ? "" : typeof other === "boolean" ? false : 0;
  const a = left === null ? emptyLike(right) : left;
  const b = right === null ? emptyLike(left) : right;
  const rankDifference = typeRank(a) - typeRank(b);
  if (rankDifference !== 0) return rankDifference;
  if (typeof a === "string" && typeof b === "string") {
    return a.localeCompare(b, undefined, { sensitivity: "accent" });
  }
  const x = toNumber(a);
  const y = toNumber(b);
  if (isError(x) || isError(y)) return 0;
  return x - y;
}

// ---------- Evaluation ----------

/** A range argument, or a single reference, which functions read like a 1x1 range. */
interface Range {
  cells: CellValue[][];
  /** Columns the range names; `cells` stops at the data's edge. */
  width: number;
}

type Arg = CellValue | Range;

function isRange(arg: Arg): arg is Range {
  return typeof arg === "object" && arg !== null && "cells" in arg;
}

function scalar(arg: Arg): CellValue {
  if (!isRange(arg)) return arg;
  const [row] = arg.cells;
  if (arg.cells.length === 1 && arg.width === 1) return row?.[0] ?? null;
  return new FormulaError("#VALUE!");
}

/** Numbers to aggregate: in ranges only real numbers count, a typed argument is coerced. */
function numbers(args: Arg[]): number[] | FormulaError {
  const result: number[] = [];
  for (const arg of args) {
    if (isRange(arg)) {
      for (const row of arg.cells) {
        for (const cell of row) {
          if (isError(cell)) return cell;
          if (typeof cell === "number") result.push(cell);
          else if (cell instanceof SheetDate) result.push(cell.serial);
        }
      }
    } else {
      const value = toNumber(arg);
      if (isError(value)) return value;
      result.push(value);
    }
  }
  return result;
}

function flatten(args: Arg[]): CellValue[] {
  return args.flatMap((arg) => (isRange(arg) ? arg.cells.flat() : [arg]));
}

function logical(args: Arg[], combine: (values: boolean[]) => boolean): CellValue {
  const values: boolean[] = [];
  for (const arg of args) {
    const cells = isRange(arg)
      ? arg.cells.flat().filter((cell) => typeof cell !== "string")
      : [arg];
    for (const cell of cells) {
      if (cell === null && isRange(arg)) continue;
      const value = toBoolean(cell);
      if (isError(value)) return value;
      values.push(value);
    }
  }
  return values.length === 0 ? new FormulaError("#VALUE!") : combine(values);
}

function roundHalfAway(value: number, digits: number): number {
  const factor = 10 ** digits;
  // toPrecision drops binary noise first, so ROUND(1.005, 2) gives 1.01 as in Excel.
  return (
    (Math.sign(value) * Math.round(Number((Math.abs(value) * factor).toPrecision(15)))) / factor
  );
}

function vlookup(args: Arg[]): CellValue {
  const [keyArg, tableArg, columnArg, approximateArg] = args;
  if (
    keyArg === undefined ||
    tableArg === undefined ||
    columnArg === undefined ||
    !isRange(tableArg)
  ) {
    return new FormulaError("#VALUE!");
  }
  const key = scalar(keyArg);
  if (isError(key)) return key;
  const column = toNumber(scalar(columnArg));
  if (isError(column)) return column;
  const approximate = approximateArg === undefined ? true : toBoolean(scalar(approximateArg));
  if (isError(approximate)) return approximate;
  const index = Math.trunc(column) - 1;
  if (index < 0) return new FormulaError("#VALUE!");
  if (index >= tableArg.width) return new FormulaError("#REF!");

  let match: CellValue[] | undefined;
  for (const row of tableArg.cells) {
    const candidate = row[0] ?? null;
    if (candidate === null || typeRank(candidate) !== typeRank(key)) continue;
    const order = compare(candidate, key);
    if (order === 0) {
      match = row;
      break;
    }
    if (!approximate) continue;
    if (order > 0) break;
    match = row;
  }
  return match ? (match[index] ?? null) : new FormulaError("#N/A");
}

function serialOf(date: Date): number {
  return Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - EPOCH) / DAY);
}

type Builtin = (args: Arg[], engine: SheetEngine) => CellValue;

function arity(min: number, max: number, run: Builtin): Builtin {
  return (args, engine) =>
    args.length < min || args.length > max ? new FormulaError("#VALUE!") : run(args, engine);
}

const FUNCTIONS: Record<string, Builtin> = {
  SUM: arity(1, 255, (args) => {
    const values = numbers(args);
    return isError(values) ? values : values.reduce((total, value) => total + value, 0);
  }),
  AVERAGE: arity(1, 255, (args) => {
    const values = numbers(args);
    if (isError(values)) return values;
    if (values.length === 0) return new FormulaError("#DIV/0!");
    return values.reduce((total, value) => total + value, 0) / values.length;
  }),
  MIN: arity(1, 255, (args) => {
    const values = numbers(args);
    return isError(values)
      ? values
      : values.length === 0
        ? 0
        : values.reduce((a, b) => Math.min(a, b));
  }),
  MAX: arity(1, 255, (args) => {
    const values = numbers(args);
    return isError(values)
      ? values
      : values.length === 0
        ? 0
        : values.reduce((a, b) => Math.max(a, b));
  }),
  COUNT: arity(
    1,
    255,
    (args) =>
      flatten(args).filter((value) => typeof value === "number" || value instanceof SheetDate)
        .length,
  ),
  COUNTA: arity(1, 255, (args) =>
    args.reduce<number>(
      (count, arg) =>
        count + (isRange(arg) ? arg.cells.flat().filter((value) => value !== null).length : 1),
      0,
    ),
  ),
  AND: arity(1, 255, (args) => logical(args, (values) => values.every(Boolean))),
  OR: arity(1, 255, (args) => logical(args, (values) => values.some(Boolean))),
  ROUND: arity(1, 2, (args) => {
    const value = toNumber(scalar(args[0] ?? null));
    const digits = toNumber(scalar(args[1] ?? 0));
    if (isError(value)) return value;
    if (isError(digits)) return digits;
    return roundHalfAway(value, Math.trunc(digits));
  }),
  CONCAT: arity(1, 255, (args) => {
    const values = flatten(args);
    const error = values.find(isError);
    return error ?? values.map(formatValue).join("");
  }),
  TODAY: arity(0, 0, (_args, engine) => new SheetDate(serialOf(engine.today()))),
  VLOOKUP: arity(3, 4, vlookup),
};
FUNCTIONS.CONCATENATE = FUNCTIONS.CONCAT as Builtin;

function arithmetic(op: string, left: CellValue, right: CellValue): CellValue {
  if (op === "&") {
    if (isError(left)) return left;
    if (isError(right)) return right;
    return formatValue(left) + formatValue(right);
  }
  if (["=", "<>", "<", ">", "<=", ">="].includes(op)) {
    if (isError(left)) return left;
    if (isError(right)) return right;
    const order = compare(left, right);
    switch (op) {
      case "=":
        return order === 0;
      case "<>":
        return order !== 0;
      case "<":
        return order < 0;
      case ">":
        return order > 0;
      case "<=":
        return order <= 0;
      default:
        return order >= 0;
    }
  }
  const a = toNumber(left);
  if (isError(a)) return a;
  const b = toNumber(right);
  if (isError(b)) return b;
  switch (op) {
    case "+":
    case "-": {
      const result = op === "+" ? a + b : a - b;
      // A date plus or minus days stays a date; the gap between two dates is a number of days.
      const leftDate = left instanceof SheetDate;
      const rightDate = right instanceof SheetDate;
      return leftDate !== rightDate && (leftDate || op === "+") ? new SheetDate(result) : result;
    }
    case "*":
      return a * b;
    case "/":
      return b === 0 ? new FormulaError("#DIV/0!") : a / b;
    default: {
      const result = a ** b;
      return Number.isFinite(result) ? result : new FormulaError("#VALUE!");
    }
  }
}

/** Thrown when a chain of formulas gets too deep for the JS stack; the engine evaluates that cell first, then retries. */
class Deferred {
  constructor(readonly key: number) {}
}

const MAX_DEPTH = 200;

export interface EngineOptions {
  today?: () => Date;
}

/**
 * Evaluates a grid of cell texts. Values are computed on demand and cached until `setRows`, so
 * every read after an edit sees the recalculated dependents.
 */
export class SheetEngine {
  private rows: string[][] = [];
  private readonly values = new Map<number, CellValue>();
  private readonly trees = new Map<string, Node | FormulaError>();
  private readonly inProgress = new Set<number>();
  private readonly pending = new Set<number>();
  readonly today: () => Date;

  constructor(rows: string[][], options: EngineOptions = {}) {
    this.today = options.today ?? (() => new Date());
    this.setRows(rows);
  }

  setRows(rows: string[][]): void {
    this.rows = rows;
    this.values.clear();
  }

  value(row: number, col: number): CellValue {
    const target = row * MAX_COLUMNS + col;
    const stack = [target];
    this.pending.clear();
    this.pending.add(target);
    while (stack.length > 0) {
      const key = stack[stack.length - 1] as number;
      if (!this.values.has(key)) {
        try {
          this.compute(key);
        } catch (error) {
          if (!(error instanceof Deferred)) throw error;
          stack.push(error.key);
          this.pending.add(error.key);
          continue;
        }
      }
      stack.pop();
      this.pending.delete(key);
    }
    return this.values.get(target) ?? null;
  }

  private text(row: number, col: number): string {
    return this.rows[row]?.[col] ?? "";
  }

  private tree(text: string): Node | FormulaError {
    let tree = this.trees.get(text);
    if (tree === undefined) {
      try {
        tree = parse(text.slice(1));
      } catch (error) {
        if (!(error instanceof ParseError)) throw error;
        tree = new FormulaError("#ERROR!");
      }
      this.trees.set(text, tree);
    }
    return tree;
  }

  private compute(key: number): CellValue {
    const row = Math.floor(key / MAX_COLUMNS);
    const col = key % MAX_COLUMNS;
    const text = this.text(row, col);
    if (!isFormula(text)) {
      const value = literalValue(text);
      this.values.set(key, value);
      return value;
    }
    const tree = this.tree(text);
    if (tree instanceof FormulaError) {
      this.values.set(key, tree);
      return tree;
    }
    this.inProgress.add(key);
    try {
      const result = this.evaluate(tree);
      const value = isRange(result) ? scalar(result) : result;
      this.values.set(key, value);
      return value;
    } finally {
      this.inProgress.delete(key);
    }
  }

  private cell(row: number, col: number): CellValue {
    const key = row * MAX_COLUMNS + col;
    const cached = this.values.get(key);
    if (cached !== undefined) return cached;
    if (this.inProgress.has(key) || this.pending.has(key)) return new FormulaError("#CYCLE!");
    if (isFormula(this.text(row, col)) && this.inProgress.size >= MAX_DEPTH)
      throw new Deferred(key);
    return this.compute(key);
  }

  private evaluate(node: Node): Arg {
    switch (node.type) {
      case "literal":
        return node.value;
      case "name":
        return new FormulaError("#NAME?");
      case "ref":
        return this.cell(node.row, node.col);
      case "range": {
        // Cells past the data are empty, so the range stops at the data's edge.
        const bottom = Math.min(node.bottom, this.rows.length - 1);
        let widest = 0;
        for (let row = node.top; row <= bottom; row++) {
          widest = Math.max(widest, this.rows[row]?.length ?? 0);
        }
        const end = Math.min(node.right, widest - 1);
        const cells: CellValue[][] = [];
        for (let row = node.top; row <= bottom; row++) {
          const right = Math.min(end, (this.rows[row]?.length ?? 0) - 1);
          const line: CellValue[] = [];
          for (let col = node.left; col <= end; col++) {
            line.push(col <= right ? this.cell(row, col) : null);
          }
          cells.push(line);
        }
        return { cells, width: node.right - node.left + 1 };
      }
      case "unary": {
        const value = toNumber(scalar(this.evaluate(node.arg)));
        if (isError(value)) return value;
        return node.op === "-" ? -value : node.op === "%" ? value / 100 : value;
      }
      case "binary":
        return arithmetic(
          node.op,
          scalar(this.evaluate(node.left)),
          scalar(this.evaluate(node.right)),
        );
      case "call": {
        if (node.name === "IF") return this.evaluateIf(node.args);
        const builtin = FUNCTIONS[node.name];
        if (!builtin) return new FormulaError("#NAME?");
        return builtin(
          node.args.map((arg) =>
            arg.type === "ref"
              ? { cells: [[this.cell(arg.row, arg.col)]], width: 1 }
              : this.evaluate(arg),
          ),
          this,
        );
      }
    }
  }

  // IF only evaluates the branch it takes, so a guard like IF(B1=0, 0, A1/B1) never touches the other side.
  private evaluateIf(args: Node[]): Arg {
    const [condition, whenTrue, whenFalse] = args;
    if (condition === undefined || whenTrue === undefined || args.length > 3) {
      return new FormulaError("#VALUE!");
    }
    const test = toBoolean(scalar(this.evaluate(condition)));
    if (isError(test)) return test;
    if (test) return this.evaluate(whenTrue);
    return whenFalse === undefined ? false : this.evaluate(whenFalse);
  }
}

// ---------- Reference rewriting ----------

/** Rows or columns inserted (`count` > 0) or deleted (`count` < 0) at index `at`. */
export interface AxisEdit {
  axis: "row" | "col";
  at: number;
  count: number;
}

function refText(ref: Ref): string {
  return `${ref.absCol ? "$" : ""}${columnName(ref.col)}${ref.absRow ? "$" : ""}${ref.row + 1}`;
}

type Span = { start: number; end: number; refs: Ref[] };

/** Each reference or range in a formula with its place in the source; null when it does not tokenize. */
function referenceSpans(formula: string): Span[] | null {
  let tokens: Token[];
  try {
    tokens = tokenize(formula);
  } catch (error) {
    if (error instanceof ParseError) return null;
    throw error;
  }
  const spans: Span[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token?.kind !== "ref") continue;
    const colon = tokens[index + 1];
    const end = tokens[index + 2];
    if (colon?.kind === "op" && colon.value === ":" && end?.kind === "ref") {
      spans.push({ start: token.start, end: end.end, refs: [token.ref, end.ref] });
      index += 2;
    } else {
      spans.push({ start: token.start, end: token.end, refs: [token.ref] });
    }
  }
  return spans;
}

function rewrite(text: string, replace: (refs: Ref[]) => string): string {
  if (!isFormula(text)) return text;
  const body = text.slice(1);
  const spans = referenceSpans(body);
  if (!spans || spans.length === 0) return text;
  let result = "";
  let cursor = 0;
  for (const span of spans) {
    result += body.slice(cursor, span.start) + replace(span.refs);
    cursor = span.end;
  }
  return `=${result}${body.slice(cursor)}`;
}

function shiftIndex(index: number, edit: AxisEdit): number | null {
  if (index < edit.at) return index;
  if (edit.count > 0) return index + edit.count;
  return index < edit.at - edit.count ? null : index + edit.count;
}

/** Keeps a formula pointing at the same cells after rows or columns move; references to deleted cells become #REF!. */
export function shiftFormula(text: string, edit: AxisEdit): string {
  const key = edit.axis === "row" ? "row" : "col";
  return rewrite(text, (refs) => {
    const [first, last] = refs;
    if (!first) return "#REF!";
    if (!last) {
      const index = shiftIndex(first[key], edit);
      return index === null ? "#REF!" : refText({ ...first, [key]: index });
    }
    // A range shrinks when part of it is deleted; it only breaks when all of it goes.
    const low = Math.min(first[key], last[key]);
    const high = Math.max(first[key], last[key]);
    let newLow = shiftIndex(low, edit);
    let newHigh = shiftIndex(high, edit);
    if (newLow === null && newHigh === null) return "#REF!";
    if (newLow === null) newLow = edit.at;
    if (newHigh === null) newHigh = edit.at - 1;
    if (newHigh < newLow) return "#REF!";
    const [lowRef, highRef] = first[key] <= last[key] ? [first, last] : [last, first];
    return `${refText({ ...lowRef, [key]: newLow })}:${refText({ ...highRef, [key]: newHigh })}`;
  });
}

/** The formula as it reads when copied `rows` down and `cols` right; `$` parts stay put. */
export function translateFormula(text: string, rows: number, cols: number): string {
  return rewrite(text, (refs) => {
    const moved = refs.map((ref) => ({
      ...ref,
      row: ref.absRow ? ref.row : ref.row + rows,
      col: ref.absCol ? ref.col : ref.col + cols,
    }));
    if (moved.some((ref) => ref.row < 0 || ref.col < 0 || ref.col >= MAX_COLUMNS)) return "#REF!";
    return moved.map(refText).join(":");
  });
}
