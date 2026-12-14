/**
 * The part of the Obsidian Bases expression language Orbit evaluates: literals, properties
 * (`file.name`, `note.status`, `status`), `== != > < >= <= + - * / % && || !`, parentheses, and
 * the common functions and methods. Anything else throws `UnsupportedExpression`.
 */

export class UnsupportedExpression extends Error {}

type Node =
  | { kind: "literal"; value: unknown }
  | { kind: "name"; name: string }
  | { kind: "member"; object: Node; name: string }
  | { kind: "index"; object: Node; index: Node }
  | { kind: "call"; callee: Node; args: Node[] }
  | { kind: "unary"; op: string; operand: Node }
  | { kind: "binary"; op: string; left: Node; right: Node };

type Token = { type: "num" | "str" | "id" | "op"; text: string; value?: unknown };

const OPERATORS = [
  "==",
  "!=",
  ">=",
  "<=",
  "&&",
  "||",
  ">",
  "<",
  "+",
  "-",
  "*",
  "/",
  "%",
  "!",
  "(",
  ")",
  "[",
  "]",
  ",",
  ".",
];

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  while (at < source.length) {
    const char = source[at] ?? "";
    if (/\s/.test(char)) {
      at += 1;
    } else if (char === '"' || char === "'") {
      let end = at + 1;
      let text = "";
      while (end < source.length && source[end] !== char) {
        if (source[end] === "\\") end += 1;
        text += source[end] ?? "";
        end += 1;
      }
      if (end >= source.length) throw new UnsupportedExpression("unclosed string");
      tokens.push({ type: "str", text, value: text });
      at = end + 1;
    } else if (/\d/.test(char)) {
      const match = /^\d+(\.\d+)?/.exec(source.slice(at));
      const text = match?.[0] ?? char;
      tokens.push({ type: "num", text, value: Number(text) });
      at += text.length;
    } else if (/[\p{L}_$]/u.test(char)) {
      const match = /^[\p{L}\p{N}_$]+/u.exec(source.slice(at));
      const text = match?.[0] ?? char;
      tokens.push({ type: "id", text });
      at += text.length;
    } else {
      const op = OPERATORS.find((candidate) => source.startsWith(candidate, at));
      if (!op) throw new UnsupportedExpression(`unexpected ${char}`);
      tokens.push({ type: "op", text: op });
      at += op.length;
    }
  }
  return tokens;
}

const PRECEDENCE: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  ">": 4,
  "<": 4,
  ">=": 4,
  "<=": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
  "%": 6,
};

/** Parses an expression; throws `UnsupportedExpression` on syntax Orbit does not read. */
function parseExpression(source: string): Node {
  const tokens = tokenize(source);
  let at = 0;
  const peek = () => tokens[at];
  const expect = (text: string) => {
    if (peek()?.text !== text) throw new UnsupportedExpression(`expected ${text}`);
    at += 1;
  };

  const primary = (): Node => {
    const token = tokens[at++];
    if (!token) throw new UnsupportedExpression("unexpected end");
    if (token.type === "num" || token.type === "str")
      return { kind: "literal", value: token.value };
    if (token.type === "id") {
      if (token.text === "true" || token.text === "false") {
        return { kind: "literal", value: token.text === "true" };
      }
      if (token.text === "null") return { kind: "literal", value: null };
      return { kind: "name", name: token.text };
    }
    if (token.text === "(") {
      const inner = binary(0);
      expect(")");
      return inner;
    }
    if (token.text === "[") {
      const items: Node[] = [];
      while (peek()?.text !== "]") {
        items.push(binary(0));
        if (peek()?.text === ",") at += 1;
        else break;
      }
      expect("]");
      return { kind: "call", callee: { kind: "name", name: "list" }, args: items };
    }
    if (token.text === "!" || token.text === "-") {
      return { kind: "unary", op: token.text, operand: postfix(primary()) };
    }
    throw new UnsupportedExpression(`unexpected ${token.text}`);
  };

  const postfix = (start: Node): Node => {
    let node = start;
    for (;;) {
      const token = peek();
      if (token?.text === ".") {
        at += 1;
        const name = tokens[at++];
        if (name?.type !== "id") throw new UnsupportedExpression("expected a name");
        node = { kind: "member", object: node, name: name.text };
      } else if (token?.text === "[") {
        at += 1;
        const index = binary(0);
        expect("]");
        node = { kind: "index", object: node, index };
      } else if (token?.text === "(") {
        at += 1;
        const args: Node[] = [];
        while (peek()?.text !== ")") {
          args.push(binary(0));
          if (peek()?.text === ",") at += 1;
          else break;
        }
        expect(")");
        node = { kind: "call", callee: node, args };
      } else {
        return node;
      }
    }
  };

  const binary = (minimum: number): Node => {
    let left = postfix(primary());
    for (;;) {
      const op = peek();
      const precedence = op?.type === "op" ? PRECEDENCE[op.text] : undefined;
      if (!op || precedence === undefined || precedence <= minimum) return left;
      at += 1;
      left = { kind: "binary", op: op.text, left, right: binary(precedence) };
    }
  };

  const tree = binary(0);
  if (at < tokens.length) throw new UnsupportedExpression("unexpected text after the expression");
  return tree;
}

/** What an expression is evaluated against: `file.*`, `note.*` and bare names. */
export interface ExprScope {
  file: Record<string, unknown>;
  note: Record<string, unknown>;
}

const UNITS: Record<string, number> = {
  s: 1000,
  second: 1000,
  m: 60_000,
  minute: 60_000,
  h: 3_600_000,
  hour: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  w: 604_800_000,
  week: 604_800_000,
  M: 2_592_000_000,
  month: 2_592_000_000,
  y: 31_536_000_000,
  year: 31_536_000_000,
};

function durationMs(text: string): number | null {
  const match = /^\s*(-?\d+(?:\.\d+)?)?\s*([a-zA-Z]+?)s?\s*$/.exec(text);
  if (!match?.[2]) return null;
  const unit = UNITS[match[2]] ?? UNITS[match[2].toLowerCase()];
  return unit === undefined ? null : Number(match[1] ?? 1) * unit;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

export function asDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === "string" && ISO_DATE.test(value)) {
    // `Date` reads only `+02:00` offsets everywhere: `+0200` gets its colon.
    const iso = value.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const date = new Date(value.length === 10 ? `${value}T00:00:00` : iso);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function comparable(left: unknown, right: unknown): [unknown, unknown] {
  const leftDate = asDate(left);
  const rightDate = asDate(right);
  if (leftDate && rightDate) return [leftDate.getTime(), rightDate.getTime()];
  return [left, right];
}

export function isEmpty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

function equal(left: unknown, right: unknown): boolean {
  const [a, b] = comparable(left, right);
  if (isEmpty(a) && isEmpty(b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => equal(item, b[index]));
  }
  return a === b;
}

function truthy(value: unknown): boolean {
  return !isEmpty(value) && value !== false && value !== 0;
}

function contains(container: unknown, item: unknown): boolean {
  if (Array.isArray(container)) return container.some((value) => equal(value, item));
  if (typeof container === "string") return container.includes(String(item));
  return false;
}

function normalizeTag(tag: unknown): string {
  return String(tag).replace(/^#/, "").toLowerCase();
}

function fileMethod(file: Record<string, unknown>, name: string, args: unknown[]): unknown {
  switch (name) {
    case "inFolder": {
      // macOS may hand back decomposed accents (NFD) for a path typed composed in the base.
      const folder = String(args[0] ?? "")
        .replace(/^\/+|\/+$/g, "")
        .normalize("NFC");
      const own = String(file.folder ?? "").normalize("NFC");
      return folder === "" || own === folder || own.startsWith(`${folder}/`);
    }
    case "hasTag": {
      const tags = ((file.tags as unknown[]) ?? []).map(normalizeTag);
      return args.some((arg) => {
        const wanted = normalizeTag(arg);
        return tags.some((tag) => tag === wanted || tag.startsWith(`${wanted}/`));
      });
    }
    case "hasLink": {
      const target = String(args[0] ?? "")
        .replace(/^\[\[|\]\]$/g, "")
        .toLowerCase();
      return ((file.links as unknown[]) ?? []).some(
        (link) =>
          String(link)
            .replace(/^\[\[|\]\]$/g, "")
            .toLowerCase() === target,
      );
    }
    case "hasProperty":
      return String(args[0] ?? "") in ((file.properties as object) ?? {});
    default:
      throw new UnsupportedExpression(`file.${name}()`);
  }
}

function valueMethod(target: unknown, name: string, args: unknown[]): unknown {
  switch (name) {
    case "isEmpty":
      return isEmpty(target);
    case "isTruthy":
      return truthy(target);
    case "toString":
      return target === null || target === undefined ? "" : String(target);
    case "contains":
      return contains(target, args[0]);
    case "containsAll":
      return args.every((arg) => contains(target, arg));
    case "containsAny":
      return args.some((arg) => contains(target, arg));
    case "startsWith":
      return typeof target === "string" && target.startsWith(String(args[0] ?? ""));
    case "endsWith":
      return typeof target === "string" && target.endsWith(String(args[0] ?? ""));
    case "lower":
      return String(target ?? "").toLowerCase();
    case "upper":
      return String(target ?? "").toUpperCase();
    case "trim":
      return String(target ?? "").trim();
    case "join":
      return Array.isArray(target) ? target.join(String(args[0] ?? ",")) : String(target ?? "");
    default:
      throw new UnsupportedExpression(`${name}()`);
  }
}

function member(target: unknown, name: string): unknown {
  if (name === "length") {
    return Array.isArray(target) || typeof target === "string" ? target.length : 0;
  }
  const date = asDate(target);
  if (date) {
    const fields: Record<string, () => number> = {
      year: () => date.getFullYear(),
      month: () => date.getMonth() + 1,
      day: () => date.getDate(),
      hour: () => date.getHours(),
      minute: () => date.getMinutes(),
    };
    if (fields[name]) return fields[name]();
  }
  if (typeof target === "object" && target !== null && !Array.isArray(target)) {
    return (target as Record<string, unknown>)[name] ?? null;
  }
  throw new UnsupportedExpression(`.${name}`);
}

function startOfToday(): Date {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today;
}

function globalCall(name: string, args: unknown[]): unknown {
  switch (name) {
    case "today":
      return startOfToday();
    case "now":
      return new Date();
    case "date":
      return asDate(args[0]);
    case "number": {
      const number = Number(args[0]);
      return Number.isFinite(number) ? number : null;
    }
    case "list":
      return args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
    case "if":
      return truthy(args[0]) ? args[1] : (args[2] ?? null);
    default:
      throw new UnsupportedExpression(`${name}()`);
  }
}

function arithmetic(op: string, left: unknown, right: unknown): unknown {
  const date = asDate(left);
  if (date && (op === "+" || op === "-")) {
    const otherDate = asDate(right);
    if (otherDate && op === "-") return date.getTime() - otherDate.getTime();
    const ms = typeof right === "number" ? right : durationMs(String(right));
    if (ms === null) throw new UnsupportedExpression("duration");
    return new Date(date.getTime() + (op === "+" ? ms : -ms));
  }
  if (op === "+" && (typeof left === "string" || typeof right === "string")) {
    return `${left ?? ""}${right ?? ""}`;
  }
  const a = Number(left);
  const b = Number(right);
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return a / b;
    default:
      return a % b;
  }
}

function evaluate(node: Node, scope: ExprScope): unknown {
  switch (node.kind) {
    case "literal":
      return node.value;
    case "name":
      if (node.name === "file") return scope.file;
      if (node.name === "note") return scope.note;
      if (node.name === "formula" || node.name === "this") {
        throw new UnsupportedExpression(node.name);
      }
      return scope.note[node.name] ?? null;
    case "member":
      return member(evaluate(node.object, scope), node.name);
    case "index": {
      const target = evaluate(node.object, scope);
      const index = evaluate(node.index, scope);
      if (Array.isArray(target)) return target[Number(index)] ?? null;
      if (typeof target === "object" && target !== null) {
        return (target as Record<string, unknown>)[String(index)] ?? null;
      }
      return null;
    }
    case "call": {
      const args = node.args.map((arg) => evaluate(arg, scope));
      if (node.callee.kind === "name") return globalCall(node.callee.name, args);
      if (node.callee.kind === "member") {
        const target = evaluate(node.callee.object, scope);
        if (target === scope.file) return fileMethod(scope.file, node.callee.name, args);
        return valueMethod(target, node.callee.name, args);
      }
      throw new UnsupportedExpression("call");
    }
    case "unary": {
      const value = evaluate(node.operand, scope);
      return node.op === "!" ? !truthy(value) : -Number(value);
    }
    case "binary": {
      if (node.op === "&&")
        return truthy(evaluate(node.left, scope)) && truthy(evaluate(node.right, scope));
      if (node.op === "||")
        return truthy(evaluate(node.left, scope)) || truthy(evaluate(node.right, scope));
      const left = evaluate(node.left, scope);
      const right = evaluate(node.right, scope);
      if (node.op === "==") return equal(left, right);
      if (node.op === "!=") return !equal(left, right);
      if ([">", "<", ">=", "<="].includes(node.op)) {
        const [a, b] = comparable(left, right);
        if (isEmpty(a) || isEmpty(b)) return false;
        const x = a as number | string;
        const y = b as number | string;
        return node.op === ">"
          ? x > y
          : node.op === "<"
            ? x < y
            : node.op === ">="
              ? x >= y
              : x <= y;
      }
      return arithmetic(node.op, left, right);
    }
  }
}

const cache = new Map<string, Node>();

/** Evaluates `source` in `scope`; throws `UnsupportedExpression` when Orbit can't. */
export function evaluateExpression(source: string, scope: ExprScope): unknown {
  let tree = cache.get(source);
  if (!tree) {
    tree = parseExpression(source);
    cache.set(source, tree);
  }
  return evaluate(tree, scope);
}

export function isTruthy(value: unknown): boolean {
  return truthy(value);
}
