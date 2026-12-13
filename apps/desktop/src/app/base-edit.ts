import {
  type BaseFile,
  type BaseFilter,
  type BaseView,
  type Direction,
  propertyId,
  sizeKey,
} from "./base-file";

/** Every change returns a new base: the view is saved as a whole file. */
function withView(base: BaseFile, index: number, change: (view: BaseView) => BaseView): BaseFile {
  return { ...base, views: base.views.map((view, at) => (at === index ? change(view) : view)) };
}

export const columnsOf = (view: BaseView): string[] =>
  (view.order ?? ["file.name"]).map(propertyId);

/** Moves column `from` to the place of column `to`. */
export function moveColumn(base: BaseFile, index: number, from: string, to: string): BaseFile {
  return withView(base, index, (view) => {
    const order = columnsOf(view);
    const at = order.indexOf(from);
    const target = order.indexOf(to);
    if (at < 0 || target < 0 || at === target) return view;
    order.splice(at, 1);
    order.splice(target, 0, from);
    return { ...view, order };
  });
}

export function addColumn(base: BaseFile, index: number, id: string): BaseFile {
  return withView(base, index, (view) => {
    const order = columnsOf(view);
    return order.includes(id) ? view : { ...view, order: [...order, id] };
  });
}

export function hideColumn(base: BaseFile, index: number, id: string): BaseFile {
  return withView(base, index, (view) => ({
    ...view,
    order: columnsOf(view).filter((column) => column !== id),
  }));
}

export function setColumnWidth(base: BaseFile, index: number, id: string, width: number): BaseFile {
  return withView(base, index, (view) => ({
    ...view,
    columnSize: { ...view.columnSize, [sizeKey(id)]: Math.round(width) },
  }));
}

export function columnWidth(view: BaseView, id: string, fallback: number): number {
  const size = view.columnSize?.[sizeKey(id)] ?? view.columnSize?.[id];
  return typeof size === "number" && size > 0 ? size : fallback;
}

/** Sorts by `id` alone, or stops sorting by it (`null`). */
export function sortBy(
  base: BaseFile,
  index: number,
  id: string,
  direction: Direction | null,
): BaseFile {
  return withView(base, index, (view) => {
    const others = (view.sort ?? []).filter((sort) => propertyId(sort.property) !== id);
    const sort = direction ? [{ property: id, direction }, ...others] : others;
    const { sort: _old, ...rest } = view;
    return sort.length > 0 ? { ...rest, sort } : rest;
  });
}

export function groupBy(base: BaseFile, index: number, id: string | null): BaseFile {
  return withView(base, index, (view) => {
    const { groupBy: _old, ...rest } = view;
    return id ? { ...rest, groupBy: { property: id, direction: "ASC" } } : rest;
  });
}

/** A view's filters as a list joined by `and` or `or`, for the filter editor. */
export function filterList(view: BaseView): { join: "and" | "or"; items: BaseFilter[] } {
  const filters = view.filters;
  if (filters === undefined || filters === null) return { join: "and", items: [] };
  if (typeof filters === "string") return { join: "and", items: [filters] };
  if ("or" in filters) return { join: "or", items: filters.or ?? [] };
  if ("and" in filters) return { join: "and", items: filters.and ?? [] };
  return { join: "and", items: [filters] };
}

export function setFilters(
  base: BaseFile,
  index: number,
  join: "and" | "or",
  items: BaseFilter[],
): BaseFile {
  return withView(base, index, (view) => {
    const { filters: _old, ...rest } = view;
    if (items.length === 0) return rest;
    return { ...rest, filters: join === "or" ? { or: items } : { and: items } };
  });
}

export type FilterOperator =
  | "is"
  | "is not"
  | "contains"
  | "does not contain"
  | "is empty"
  | "is not empty"
  | ">"
  | "<";

export const FILTER_OPERATORS: FilterOperator[] = [
  "is",
  "is not",
  "contains",
  "does not contain",
  "is empty",
  "is not empty",
  ">",
  "<",
];

const quote = (value: string) => JSON.stringify(value);

function literal(value: string): string {
  const text = value.trim();
  if (/^-?\d+(\.\d+)?$/.test(text) || text === "true" || text === "false") return text;
  return quote(text);
}

function reference(id: string): string {
  if (id.startsWith("file.") || id.startsWith("formula.")) return id;
  return /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(id) ? id : `note[${quote(id)}]`;
}

/** The Bases expression for "`id` `operator` `value`". */
export function filterExpression(id: string, operator: FilterOperator, value: string): string {
  const target = reference(id);
  switch (operator) {
    case "is":
      return `${target} == ${literal(value)}`;
    case "is not":
      return `${target} != ${literal(value)}`;
    case "contains":
      return `${target}.contains(${quote(value.trim())})`;
    case "does not contain":
      return `!${target}.contains(${quote(value.trim())})`;
    case "is empty":
      return `${target}.isEmpty()`;
    case "is not empty":
      return `!${target}.isEmpty()`;
    default:
      return `${target} ${operator} ${literal(value)}`;
  }
}

export function addView(base: BaseFile, type: "table" | "cards", name: string): BaseFile {
  const current = base.views[0];
  const order = current ? columnsOf(current) : ["file.name"];
  return { ...base, views: [...base.views, { type, name, order }] };
}

export function renameView(base: BaseFile, index: number, name: string): BaseFile {
  return withView(base, index, (view) => ({ ...view, name }));
}

export function setViewType(base: BaseFile, index: number, type: "table" | "cards"): BaseFile {
  return withView(base, index, (view) => ({ ...view, type }));
}

export function removeView(base: BaseFile, index: number): BaseFile {
  return base.views.length > 1
    ? { ...base, views: base.views.filter((_, at) => at !== index) }
    : base;
}

/** A label for a property id: its `displayName`, else its name (`file.mtime` → "Modified"). */
export function propertyLabel(
  base: BaseFile,
  id: string,
  fileLabels: Record<string, string>,
): string {
  const display = base.properties?.[id]?.displayName ?? base.properties?.[sizeKey(id)]?.displayName;
  if (typeof display === "string" && display !== "") return display;
  return fileLabels[id] ?? (id.startsWith("formula.") ? id.slice(8) : id);
}
