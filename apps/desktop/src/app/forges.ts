import { siGithub, siGitlab } from "simple-icons";
import { createSignal } from "solid-js";
import { commands, type ForgeAccountView, type ForgeItemView } from "../bindings";
import type { SwitchableAccount } from "../ui/AccountSwitcher";

/** The forge inbox, and its section of the Forges sidebar. */
export const INBOX_LABEL = "Pull requests & issues";

export const INVOLVEMENT_LABELS: Record<string, string> = {
  review_requested: "To review",
  assigned: "Assigned to me",
  mentioned: "Mentioned",
  authored: "My pull requests",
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
  /** A local repo's path: every open item of its project, read live, rather than the inbox. */
  repo?: string;
  /** One forge repo, picked under its account in the sidebar: the inbox's, not a repo tab's. */
  forgeRepo?: string;
}

export function inInbox(item: ForgeItemView, filter: InboxFilter): boolean {
  if (filter.involvement && item.involvement !== filter.involvement) return false;
  return !filter.forgeRepo || item.repo === filter.forgeRepo;
}

/** Each repo tab's open items as last read: shown at once while they are read again. */
const [repoItems, setRepoItems] = createSignal<ReadonlyMap<string, ForgeItemView[]>>(new Map());

export const knownRepoItems = (path: string): ForgeItemView[] | undefined => repoItems().get(path);

export async function loadRepoItems(path: string): Promise<ForgeItemView[]> {
  const items = await commands.forgeRepoItems(path);
  setRepoItems((known) => new Map(known).set(path, items));
  return items;
}

export type KindFilter = "all" | "pull_request" | "issue";

/** Pull requests, issues or both in a repo tab's list; kept from one repo to the next. */
export const [kindFilter, setKindFilter] = createSignal<KindFilter>("all");

/** The first `perAccount` items of each account, in order; what is left, and from how many accounts. */
export function firstPerAccount(
  items: readonly ForgeItemView[],
  perAccount: number,
): { shown: ForgeItemView[]; hidden: number; hiddenAccounts: number } {
  const seen = new Map<string, number>();
  const shown: ForgeItemView[] = [];
  const hiddenFrom = new Set<string>();
  for (const item of items) {
    const count = seen.get(item.account_id) ?? 0;
    seen.set(item.account_id, count + 1);
    if (count < perAccount) shown.push(item);
    else hiddenFrom.add(item.account_id);
  }
  return { shown, hidden: items.length - shown.length, hiddenAccounts: hiddenFrom.size };
}

/** Each account's repos in the inbox, with how many items each has there, busiest first. */
export function reposByAccount(
  items: readonly ForgeItemView[],
): Map<string, { repo: string; count: number }[]> {
  const counts = new Map<string, Map<string, number>>();
  for (const item of items) {
    const repos = counts.get(item.account_id) ?? new Map<string, number>();
    repos.set(item.repo, (repos.get(item.repo) ?? 0) + 1);
    counts.set(item.account_id, repos);
  }
  return new Map(
    [...counts].map(([account, repos]) => [
      account,
      [...repos]
        .map(([repo, count]) => ({ repo, count }))
        .sort((a, b) => b.count - a.count || a.repo.localeCompare(b.repo)),
    ]),
  );
}

const ACCOUNT_KEY = "orbit.forge.account";

/** The forge account the inbox shows; `null`: every account. */
const [forgeAccount, setForgeAccountState] = createSignal<string | null>(
  localStorage.getItem(ACCOUNT_KEY),
);

export { forgeAccount };

export function setForgeAccount(id: string | null): void {
  setForgeAccountState(id);
  if (id) localStorage.setItem(ACCOUNT_KEY, id);
  else localStorage.removeItem(ACCOUNT_KEY);
}

/** "GitHub · login", plus the host for a self-managed GitLab. */
function accountDetail(account: ForgeAccountView): string {
  const service = account.kind === "github" ? "GitHub" : "GitLab";
  const hosted = account.host === "github.com" || account.host === "gitlab.com";
  return hosted
    ? `${service} · ${account.login}`
    : `${service} · ${account.login} · ${account.host}`;
}

export function switchableForges(accounts: readonly ForgeAccountView[]): SwitchableAccount[] {
  return accounts.map((entry) => ({
    id: entry.id,
    name: entry.name ?? entry.login,
    detail: accountDetail(entry),
    avatar: entry.avatar,
    brand: entry.kind === "github" ? siGithub : siGitlab,
  }));
}

/** The selected account, or `null` once it is gone. */
export function activeForgeAccount(accounts: readonly SwitchableAccount[]): string | null {
  return accounts.some((entry) => entry.id === forgeAccount()) ? forgeAccount() : null;
}
