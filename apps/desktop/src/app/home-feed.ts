import type { BlockKind, FeedItem, ThreadView } from "../bindings";
import { t } from "../i18n";
import { KIND_META } from "./blocks";

/** What the other apps know about a feed item, beyond its block. */
export interface FeedContext {
  /** Inbox threads by block id. */
  threads: ReadonlyMap<string, ThreadView>;
}

/** Changed within this long of its creation: the change is the creation. */
const JUST_CREATED_MS = 60_000;

/** What happened to a block, [created, changed since], by kind. */
const HAPPENED: Partial<Record<BlockKind, () => [string, string]>> = {
  doc: () => [t("Doc created"), t("Doc edited")],
  person: () => [t("New contact"), t("Contact updated")],
  file: () => [t("File added"), t("File updated")],
  mail_thread: () => [t("Mail received"), t("New message")],
};

function threadDetail(thread: ThreadView): string {
  const name = thread.people[0] ?? t("Me");
  return thread.messages > 1
    ? t("{name} · {count} messages", { name, count: thread.messages })
    : t("From {name}", { name });
}

/** A feed row's second line: what happened, from what the app knows, then the first tag. */
export function feedDetail(item: FeedItem, context: FeedContext): string {
  const { block, tags } = item.summary;
  const thread = context.threads.get(block.id);
  if (thread) return threadDetail(thread);
  const happened = HAPPENED[block.kind]?.();
  const created = Date.parse(block.updated_at) - Date.parse(block.created_at) < JUST_CREATED_MS;
  const what = happened ? happened[created ? 0 : 1] : t(KIND_META[block.kind].label);
  return [what, tags[0]?.name].filter(Boolean).join(" · ");
}
