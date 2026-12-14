import type { BlockKind, FeedItem, ForgeItemView, ThreadView } from "../bindings";
import { t } from "../i18n";
import { displayTitle, KIND_META } from "./blocks";

/** What the other apps know about a feed item, beyond its block. */
export interface FeedContext {
  /** Forge items by block id. */
  forge: ReadonlyMap<string, ForgeItemView>;
  /** Inbox threads by block id. */
  threads: ReadonlyMap<string, ThreadView>;
}

/** Changed within this long of its creation: the change is the creation. */
const JUST_CREATED_MS = 60_000;

/** What happened to a block, [created, changed since], by kind. */
const HAPPENED: Partial<Record<BlockKind, () => [string, string]>> = {
  doc: () => [t("Doc created"), t("Doc edited")],
  agent_chat: () => [t("New agent conversation"), t("Agent conversation continued")],
  person: () => [t("New contact"), t("Contact updated")],
  file: () => [t("File added"), t("File updated")],
  code_session: () => [t("Coding session started"), t("Coding session updated")],
  mail_thread: () => [t("Mail received"), t("New message")],
};

const repoName = (item: ForgeItemView) => item.repo.split("/").pop() ?? item.repo;

/** A pull request or issue as the feed names it: "PR #482 · Add the dune palette". */
export function feedTitle(item: FeedItem, context: FeedContext): string {
  const { block } = item.summary;
  const forge = context.forge.get(block.id);
  if (!forge || forge.number === null) return displayTitle(block);
  return forge.kind === "issue"
    ? t("Issue #{number} · {title}", { number: forge.number, title: forge.title })
    : t("PR #{number} · {title}", { number: forge.number, title: forge.title });
}

function forgeDetail(item: ForgeItemView): string {
  const repo = repoName(item);
  if (item.involvement === "review_requested") {
    return t("{name} requested your review", { name: item.author });
  }
  if (item.involvement === "assigned") return t("Assigned to you · {repo}", { repo });
  if (item.involvement === "mentioned") return t("You were mentioned · {repo}", { repo });
  if (item.involvement === "authored") {
    if (item.ci === "failure") return t("Checks failed · {repo}", { repo });
    if (item.ci === "success") return t("Checks passed · {repo}", { repo });
    return t("Opened by you · {repo}", { repo });
  }
  return repo;
}

function threadDetail(thread: ThreadView): string {
  const name = thread.people[0] ?? t("Me");
  return thread.messages > 1
    ? t("{name} · {count} messages", { name, count: thread.messages })
    : t("From {name}", { name });
}

/** A feed row's second line: what happened, from what the app knows, then the first tag. */
export function feedDetail(item: FeedItem, context: FeedContext): string {
  const { block, tags } = item.summary;
  const forge = context.forge.get(block.id);
  if (forge) return forgeDetail(forge);
  const thread = context.threads.get(block.id);
  if (thread) return threadDetail(thread);
  const happened = HAPPENED[block.kind]?.();
  const created = Date.parse(block.updated_at) - Date.parse(block.created_at) < JUST_CREATED_MS;
  const what = happened ? happened[created ? 0 : 1] : t(KIND_META[block.kind].label);
  return [what, tags[0]?.name].filter(Boolean).join(" · ");
}
