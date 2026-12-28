import { commands, type FileKind } from "../bindings";
import { t } from "../i18n";
import { showError } from "./state";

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

/** Opens a file Orbit has no view for in the system's app for it. */
export async function openInItsApp(vault: string, path: string): Promise<void> {
  try {
    await commands.openPlainFile(vault, path);
  } catch (failure) {
    showError(failure, t("Couldn't open this file."));
  }
}

export function isConflict(failure: unknown): boolean {
  return (
    typeof failure === "object" &&
    failure !== null &&
    "kind" in failure &&
    failure.kind === "Conflict"
  );
}

/** The file changed elsewhere: theirs stays, ours goes to a copy beside it. Returns its path. */
export function keepCopyBeside(
  vault: string,
  path: string,
  kind: PlainKind,
  text: string,
): Promise<string> {
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const title = t("{title} (my edits)", { title: fileTitle(path) });
  return commands.createPlainFile(vault, folder, title, kind, text);
}
