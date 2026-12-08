import type { ForgeItemView } from "../bindings";

/** The forge inbox, and its section of the Forges sidebar. */
export const INBOX_LABEL = "Pull requests & issues";

export const INVOLVEMENT_LABELS: Record<string, string> = {
  review_requested: "To review",
  assigned: "Assigned",
  authored: "Mine",
  mentioned: "Mentions",
};

const ORDER = ["review_requested", "assigned", "authored", "mentioned"];

/** Inbox order: by reason (reviews first), then newest. */
export function inboxOrder(items: readonly ForgeItemView[]): ForgeItemView[] {
  const rank = (item: ForgeItemView) => {
    const at = ORDER.indexOf(item.involvement);
    return at === -1 ? ORDER.length : at;
  };
  return [...items].sort((a, b) => rank(a) - rank(b) || b.updated_at.localeCompare(a.updated_at));
}

/** `orbit/app#12` on GitHub, `ops/infra!5` for a GitLab merge request. */
export function reference(item: ForgeItemView, gitlab: boolean): string {
  const sign = item.kind === "pull_request" && gitlab ? "!" : "#";
  return `${item.repo}${sign}${item.number}`;
}

export const CI_LABELS: Record<string, string> = {
  success: "CI passed",
  failure: "CI failed",
  pending: "CI running",
};

/** What an inbox entry of the sidebar keeps: one involvement, or one repo's items. */
export interface InboxFilter {
  involvement?: string;
  /** `owner/name` paths, matched regardless of case. */
  repos?: readonly string[];
}

export function inInbox(item: ForgeItemView, filter: InboxFilter): boolean {
  if (filter.involvement && item.involvement !== filter.involvement) return false;
  const repo = item.repo.toLowerCase();
  return !filter.repos || filter.repos.some((path) => path.toLowerCase() === repo);
}
