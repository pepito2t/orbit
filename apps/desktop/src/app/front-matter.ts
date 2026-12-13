import { CORE_SCHEMA, dump, load } from "js-yaml";

/** The property types a base column shows and edits, as Obsidian names them. */
export type PropertyType = "text" | "number" | "date" | "datetime" | "checkbox" | "list" | "link";

export type PropertyValue = string | number | boolean | null | PropertyValue[];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const LINK = /^\[\[[^\]]+\]\]$/;

/**
 * A note's properties from the YAML of its front matter. Dates stay strings (`2026-01-31`), as
 * the core schema reads them, so writing one back gives the same text. Unreadable YAML: none.
 */
export function parseProperties(yaml: string): Record<string, PropertyValue> {
  try {
    const value = load(yaml, { schema: CORE_SCHEMA });
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, PropertyValue>)
      : {};
  } catch {
    return {};
  }
}

export function typeOfValue(value: PropertyValue): PropertyType | null {
  if (value === null || value === "") return null;
  if (typeof value === "boolean") return "checkbox";
  if (typeof value === "number") return "number";
  if (Array.isArray(value)) return "list";
  if (DATE.test(value)) return "date";
  if (DATETIME.test(value)) return "datetime";
  if (LINK.test(value)) return "link";
  return "text";
}

/** A column's type: the most common type of its filled values, text when none is filled. */
export function inferType(values: readonly PropertyValue[]): PropertyType {
  const counts = new Map<PropertyType, number>();
  for (const value of values) {
    const type = typeOfValue(value);
    if (type) counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  let best: PropertyType = "text";
  let most = 0;
  for (const [type, count] of counts) {
    if (count > most) [best, most] = [type, count];
  }
  return best;
}

/** What a cell editor typed, as the value of a property of `type`; empty input clears it. */
export function valueFromInput(type: PropertyType, input: string): PropertyValue {
  const text = input.trim();
  if (text === "") return null;
  switch (type) {
    case "number": {
      const number = Number(text.replace(",", "."));
      return Number.isFinite(number) ? number : text;
    }
    case "checkbox":
      return text === "true";
    case "list":
      return text
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");
    case "link":
      return LINK.test(text) ? text : `[[${text}]]`;
    default:
      return text;
  }
}

/** A value as one line of text: lists joined by commas, links without their brackets. */
export function displayValue(value: PropertyValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(displayValue).join(", ");
  if (typeof value === "string" && LINK.test(value)) return value.slice(2, -2);
  return String(value);
}

const TOP_KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"-][^:]*?)\s*:(\s|$)/;

function keyOfLine(line: string): string | null {
  const match = TOP_KEY.exec(line);
  if (!match?.[1]) return null;
  const raw = match[1];
  if (raw.startsWith('"') || raw.startsWith("'")) {
    const parsed = parseProperties(`${raw}: 0`);
    return Object.keys(parsed)[0] ?? null;
  }
  return raw;
}

/** `[start, end)` lines of top-level key `key`: its line and the indented or `- ` lines under it. */
function blockOf(lines: readonly string[], key: string): [number, number] | null {
  const start = lines.findIndex((line) => keyOfLine(line) === key);
  if (start < 0) return null;
  let end = start + 1;
  let last = start + 1;
  while (end < lines.length) {
    const line = lines[end] ?? "";
    if (line.trim() === "") {
      end += 1;
      continue;
    }
    if (!/^[\s-]/.test(line)) break;
    end += 1;
    last = end;
  }
  return [start, last];
}

function dumpEntry(key: string, value: PropertyValue): string[] {
  // An empty property is written `key:`, as Obsidian does, not `key: null`.
  if (value === null) return dumpEntry(key, 0).map((line) => line.replace(/ 0$/, ""));
  const text = dump(
    { [key]: value },
    { schema: CORE_SCHEMA, lineWidth: -1, quotingType: '"', noCompatMode: true },
  );
  return text.replace(/\n$/, "").split("\n");
}

/**
 * Front matter YAML with `key` set to `value` (`null` empties it, `undefined` removes it),
 * renamed to `rename` when given. Only that key's lines change: other keys, comments and their order stay as written.
 */
export function setProperty(
  yaml: string,
  key: string,
  value: PropertyValue | undefined,
  rename?: string,
): string {
  const lines = yaml === "" ? [] : yaml.replace(/\n$/, "").split("\n");
  const block = blockOf(lines, key);
  const entry = value === undefined ? [] : dumpEntry(rename ?? key, value);
  if (block) lines.splice(block[0], block[1] - block[0], ...entry);
  else lines.push(...entry);
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}
