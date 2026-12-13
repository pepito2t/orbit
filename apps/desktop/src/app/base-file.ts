import { CORE_SCHEMA, dump, load } from "js-yaml";
import { asDate, evaluateExpression, isEmpty, isTruthy, UnsupportedExpression } from "./base-expr";
import type { PropertyValue } from "./front-matter";

/** A filter: one expression, or `and` / `or` / `not` over a list of filters (Obsidian Bases). */
export type BaseFilter =
  | string
  | { and: BaseFilter[] }
  | { or: BaseFilter[] }
  | { not: BaseFilter[] };

export type Direction = "ASC" | "DESC";

export interface BaseSort {
  property: string;
  direction: Direction;
}

export interface BaseView {
  type: string;
  name: string;
  filters?: BaseFilter;
  /** Column property ids, in order. */
  order?: string[];
  sort?: BaseSort[];
  groupBy?: BaseSort;
  /** Column widths in pixels, by property id (`note.status`, `file.name`). */
  columnSize?: Record<string, number>;
  limit?: number;
  [other: string]: unknown;
}

export interface BaseFile {
  filters?: BaseFilter;
  formulas?: Record<string, string>;
  properties?: Record<string, { displayName?: string; [other: string]: unknown }>;
  views: BaseView[];
  [other: string]: unknown;
}

export class InvalidBase extends Error {}

const DEFAULT_VIEW: BaseView = { type: "table", name: "Table", order: ["file.name"] };

/** A `.base` file's YAML. Keys Orbit does not use are kept, so saving writes them back. */
export function parseBase(text: string): BaseFile {
  let value: unknown;
  try {
    value = load(text, { schema: CORE_SCHEMA });
  } catch (error) {
    throw new InvalidBase(error instanceof Error ? error.message : String(error));
  }
  if (value === undefined || value === null) return { views: [{ ...DEFAULT_VIEW }] };
  if (typeof value !== "object" || Array.isArray(value)) throw new InvalidBase("not a mapping");
  const base = value as BaseFile;
  const views = Array.isArray(base.views)
    ? base.views.filter((view): view is BaseView => typeof view === "object" && view !== null)
    : [];
  return { ...base, views: views.length > 0 ? views : [{ ...DEFAULT_VIEW }] };
}

export function serializeBase(base: BaseFile): string {
  return dump(base, { schema: CORE_SCHEMA, lineWidth: -1, quotingType: '"', noCompatMode: true });
}

/** A new base showing the notes of `folder` (empty: the whole folder) in a table. */
export function newBaseText(folder: string): string {
  const filters: BaseFilter = {
    and: [folder ? `file.inFolder(${JSON.stringify(folder)})` : 'file.ext == "md"'],
  };
  return serializeBase({ filters, views: [{ ...DEFAULT_VIEW }] });
}

/** `note.status` and `note["status"]` → `status`; file and formula ids stay as they are. */
export function propertyId(raw: string): string {
  const bracket = /^note\[["'](.+)["']\]$/.exec(raw);
  if (bracket?.[1]) return bracket[1];
  return raw.startsWith("note.") ? raw.slice(5) : raw;
}

export const isFileProperty = (id: string) => id.startsWith("file.");

/** The key `columnSize` uses, as Obsidian writes it: `note.status`, `file.name`. */
export const sizeKey = (id: string) =>
  isFileProperty(id) || id.startsWith("formula.") ? id : `note.${id}`;

export const FILE_PROPERTIES = [
  "file.name",
  "file.folder",
  "file.path",
  "file.mtime",
  "file.ctime",
  "file.size",
  "file.tags",
];

/** A note as the backend lists it, with its front matter parsed. */
export interface NoteRecord {
  id: string;
  path: string;
  /** The front matter's YAML as written, for `setProperty`. */
  yaml: string;
  properties: Record<string, PropertyValue>;
  modifiedMs: number;
  createdMs: number | null;
  size: number;
}

function linksIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(linksIn);
  if (typeof value !== "string") return [];
  return [...value.matchAll(/\[\[([^\]|#]+)/g)].map((match) => match[1] ?? "");
}

function tagsOf(properties: Record<string, PropertyValue>): string[] {
  const tags = properties.tags ?? properties.tag;
  if (Array.isArray(tags)) return tags.map(String);
  if (typeof tags === "string") return tags.split(/[\s,]+/).filter(Boolean);
  return [];
}

/** The `file.*` properties of a note. */
export function fileScope(note: NoteRecord): Record<string, unknown> {
  const name = note.path.slice(note.path.lastIndexOf("/") + 1);
  const slash = note.path.lastIndexOf("/");
  return {
    name,
    basename: name.replace(/\.md$/, ""),
    path: note.path,
    folder: slash < 0 ? "" : note.path.slice(0, slash),
    ext: "md",
    size: note.size,
    mtime: new Date(note.modifiedMs),
    ctime: note.createdMs === null ? null : new Date(note.createdMs),
    tags: tagsOf(note.properties),
    links: linksIn(Object.values(note.properties)),
    properties: note.properties,
  };
}

/** A note's value for a property id (`file.name` shows the name without `.md`). */
export function propertyValue(note: NoteRecord, id: string): unknown {
  if (id === "file.name") return fileScope(note).basename;
  if (isFileProperty(id)) return fileScope(note)[id.slice(5)] ?? null;
  if (id.startsWith("formula.")) return null;
  return note.properties[id] ?? null;
}

function matches(filter: BaseFilter | undefined, note: NoteRecord, failures: Set<string>): boolean {
  if (filter === undefined || filter === null) return true;
  if (typeof filter === "string") {
    try {
      return isTruthy(evaluateExpression(filter, { file: fileScope(note), note: note.properties }));
    } catch (error) {
      if (!(error instanceof UnsupportedExpression)) throw error;
      failures.add(filter);
      return false;
    }
  }
  if ("and" in filter) return (filter.and ?? []).every((part) => matches(part, note, failures));
  if ("or" in filter) return (filter.or ?? []).some((part) => matches(part, note, failures));
  if ("not" in filter) return !(filter.not ?? []).some((part) => matches(part, note, failures));
  return true;
}

function sortKey(value: unknown): number | string {
  const date = asDate(value);
  if (date) return date.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (Array.isArray(value)) return value.join(", ").toLowerCase();
  return String(value).toLowerCase();
}

/** Compares two values for sorting; empty values always go last. */
export function compareValues(a: unknown, b: unknown, direction: Direction = "ASC"): number {
  if (isEmpty(a) || isEmpty(b)) return Number(isEmpty(a)) - Number(isEmpty(b));
  const x = sortKey(a);
  const y = sortKey(b);
  const order =
    typeof x === "number" && typeof y === "number"
      ? x - y
      : String(x).localeCompare(String(y), undefined, { numeric: true });
  return direction === "DESC" ? -order : order;
}

export interface BaseGroup {
  /** The grouped property's value, `null` for notes without one. */
  value: unknown;
  notes: NoteRecord[];
}

export interface BaseResult {
  groups: BaseGroup[];
  count: number;
  /** Filter expressions Orbit could not evaluate: the notes they test are left out. */
  unsupported: string[];
}

/** The notes a view shows: both filters, sorts in order, then grouped. */
export function runView(base: BaseFile, view: BaseView, notes: readonly NoteRecord[]): BaseResult {
  const failures = new Set<string>();
  let rows = notes.filter(
    (note) => matches(base.filters, note, failures) && matches(view.filters, note, failures),
  );
  const sorts = (view.sort ?? []).map((sort) => ({ ...sort, property: propertyId(sort.property) }));
  rows = [...rows].sort((a, b) => {
    for (const sort of sorts) {
      const order = compareValues(
        propertyValue(a, sort.property),
        propertyValue(b, sort.property),
        sort.direction,
      );
      if (order !== 0) return order;
    }
    return 0;
  });
  if (typeof view.limit === "number" && view.limit > 0) rows = rows.slice(0, view.limit);
  const groupBy = view.groupBy
    ? { ...view.groupBy, property: propertyId(view.groupBy.property) }
    : null;
  if (!groupBy)
    return {
      groups: [{ value: null, notes: rows }],
      count: rows.length,
      unsupported: [...failures],
    };
  const groups = new Map<string, BaseGroup>();
  for (const note of rows) {
    const value = propertyValue(note, groupBy.property);
    const key = isEmpty(value) ? "" : JSON.stringify(value);
    const group = groups.get(key) ?? { value: isEmpty(value) ? null : value, notes: [] };
    group.notes.push(note);
    groups.set(key, group);
  }
  const sorted = [...groups.values()].sort((a, b) =>
    compareValues(a.value, b.value, groupBy.direction),
  );
  return { groups: sorted, count: rows.length, unsupported: [...failures] };
}

/** Every note property used by the notes, sorted by name, for the "add a column" menu. */
export function knownProperties(notes: readonly NoteRecord[]): string[] {
  const names = new Set<string>();
  for (const note of notes) for (const key of Object.keys(note.properties)) names.add(key);
  return [...names].sort((a, b) => a.localeCompare(b));
}
