import { t } from "../i18n";
import { INBOX_LABEL, INVOLVEMENT_LABELS } from "./forges";
import { type GitPlace, shownPlace } from "./git";
import type { ModuleId } from "./layout";
import { MAILBOX_LABELS, placeOfPane } from "./mail";
import { layout, taskView } from "./state";

const GIT_PLACE_LABELS: Partial<Record<GitPlace["kind"], string>> = {
  changes: "Changes",
  history: "History",
  stash: "Stash",
  pipelines: "Pipelines",
};

function forgeSubView(place: GitPlace): string | null {
  if (place.kind === "inbox") {
    const involvement = place.involvement && INVOLVEMENT_LABELS[place.involvement];
    return t(involvement || INBOX_LABEL);
  }
  const label = GIT_PLACE_LABELS[place.kind];
  return label ? t(label) : null;
}

/** The part of a module the title bar names after it: "Mail / Inbox", "Tasks / List". */
export function subViewLabel(module: ModuleId): string | null {
  if (module === "mail") {
    const place = placeOfPane(layout.focused);
    return place.mailbox === "folder" ? (place.folder ?? null) : t(MAILBOX_LABELS[place.mailbox]);
  }
  if (module === "tasks") return taskView() === "board" ? t("Kanban") : t("List");
  if (module === "forges") return forgeSubView(shownPlace());
  return null;
}
