import { t } from "../i18n";
import type { SwitchableAccount } from "../ui/AccountSwitcher";
import { activeForgeAccount, INBOX_LABEL, INVOLVEMENT_LABELS } from "./forges";
import { gitSidebarTitle } from "./GitSidebar";
import { type GitPlace, gitRepo, shownPlace } from "./git";
import type { ModuleId } from "./layout";
import { MAILBOX_LABELS, placeOfPane } from "./mail";
import { isMessages, MESSENGER_LABELS } from "./messages";
import { moduleMeta } from "./modules";
import { layout } from "./state";

const GIT_PLACE_LABELS: Partial<Record<GitPlace["kind"], string>> = {
  changes: "Changes",
  history: "History",
  stash: "Stash",
  pipelines: "Pipelines",
};

const lastSegment = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Over every one of several accounts the inbox reads "All accounts", else its filter. */
function forgeSubView(place: GitPlace, accounts: readonly SwitchableAccount[]): string | null {
  if (place.kind === "overview") {
    const repo = gitRepo();
    return repo ? lastSegment(repo) : null;
  }
  if (place.kind === "review") return place.from ? forgeSubView(place.from, accounts) : null;
  if (place.kind === "inbox") {
    if (place.repo) return t(INBOX_LABEL);
    if (place.forgeRepo) return place.forgeRepo;
    if (accounts.length > 1 && activeForgeAccount(accounts) === null) return t("All accounts");
    const involvement = place.involvement && INVOLVEMENT_LABELS[place.involvement];
    return t(involvement || INBOX_LABEL);
  }
  const label = GIT_PLACE_LABELS[place.kind];
  return label ? t(label) : null;
}

/** The module the title bar starts with, as its sidebar names it ("Git" over a local repo). */
export function moduleTitle(module: ModuleId): string {
  if (module === "docs") return t("Notes");
  if (module === "forges") return gitSidebarTitle();
  if (isMessages(module)) return t("Messages");
  return moduleMeta(module).label;
}

/** The part of a module the title bar names after it: "Mail / Inbox", "Tasks / Kanban". */
export function subViewLabel(
  module: ModuleId,
  forgeAccounts: readonly SwitchableAccount[] = [],
): string | null {
  if (module === "mail") {
    const place = placeOfPane(layout.focused);
    return place.mailbox === "folder" ? (place.folder ?? null) : t(MAILBOX_LABELS[place.mailbox]);
  }
  if (module === "tasks") return t("Kanban");
  if (module === "forges") return forgeSubView(shownPlace(), forgeAccounts);
  if (isMessages(module)) return MESSENGER_LABELS[module];
  return null;
}
