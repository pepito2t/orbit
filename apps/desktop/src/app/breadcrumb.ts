import { t } from "../i18n";
import type { ModuleId } from "./layout";
import { MAILBOX_LABELS, placeOfPane } from "./mail";
import { isMessages, MESSENGER_LABELS } from "./messages";
import { moduleMeta } from "./modules";
import { layout } from "./state";

/** The module the title bar starts with, as its sidebar names it. */
export function moduleTitle(module: ModuleId): string {
  if (module === "docs") return t("Notes");
  if (isMessages(module)) return t("Messages");
  return moduleMeta(module).label;
}

/** The part of a module the title bar names after it: "Mail / Inbox", "Tasks / Kanban". */
export function subViewLabel(module: ModuleId): string | null {
  if (module === "mail") {
    const place = placeOfPane(layout.focused);
    return place.mailbox === "folder" ? (place.folder ?? null) : t(MAILBOX_LABELS[place.mailbox]);
  }
  if (module === "tasks") return t("Kanban");
  if (isMessages(module)) return MESSENGER_LABELS[module];
  return null;
}
