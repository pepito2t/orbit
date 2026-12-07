import type { ForgeItemView } from "../bindings";

export const INVOLVEMENT_LABELS: Record<string, string> = {
  review_requested: "À relire",
  assigned: "Assigné",
  authored: "Les miens",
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
  success: "CI réussie",
  failure: "CI en échec",
  pending: "CI en cours",
};
