import type { FileKind } from "../bindings";

export type PlainKind = Exclude<FileKind, "markdown">;

/** The kind of a vault file that is no doc, by its exact extension (ADR 0065). */
export function plainKindOf(path: string): PlainKind | null {
  if (path.endsWith(".base")) return "base";
  if (path.endsWith(".csv")) return "csv";
  return null;
}

/** "Projets/Tâches.base" → "Tâches". */
export function fileTitle(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}
