import { commands } from "../bindings";
import { t } from "../i18n";
import { showError } from "./state";

export type PlainKind = "base" | "csv";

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

/** Opens a sheet in the system's app for it, and shows a base in its folder. */
export async function openInItsApp(vault: string, path: string): Promise<void> {
  try {
    await commands.openPlainFile(vault, path);
  } catch (failure) {
    showError(failure, t("Couldn't open this file."));
  }
}
