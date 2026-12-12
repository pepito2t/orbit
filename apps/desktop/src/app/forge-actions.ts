import { createSignal } from "solid-js";
import { type ForgeItemView, commands as ipc, type MergeMethodView } from "../bindings";
import { t } from "../i18n";
import type { Command } from "../keymap/keymap";
import { notifyDataChanged } from "./blocks";
import { errorMessage } from "./errors";
import { activeRoute, pushUndo, showToast } from "./state";

/** Forge items whose page is open, by block id: the keys and the palette act on the focused one. */
const [pages, setPages] = createSignal<ReadonlyMap<string, ForgeItemView>>(new Map());

export function showForgePage(item: ForgeItemView): void {
  setPages((current) => new Map(current).set(item.block_id, item));
}

export function hideForgePage(id: string): void {
  setPages((current) => {
    const next = new Map(current);
    next.delete(id);
    return next;
  });
}

/** Whether the item's page is open somewhere: its merge dialog then lives there. */
export const hasForgePage = (id: string): boolean => pages().has(id);

export function focusedForgeItem(): ForgeItemView | undefined {
  const route = activeRoute();
  return route?.type === "block" ? pages().get(route.id) : undefined;
}

export const isOpen = (item: ForgeItemView): boolean =>
  item.state === "open" || item.state === "draft";
export const isOpenPull = (item: ForgeItemView): boolean =>
  item.kind === "pull_request" && isOpen(item);
export const canReopen = (item: ForgeItemView): boolean => item.state === "closed";

/** The pull request whose merge dialog is open. */
export const [mergeAsked, setMergeAsked] = createSignal<string | null>(null);

const [forgeBusy, setBusy] = createSignal(false);

export { forgeBusy };

/** One write at a time. The item is read again everywhere after it, refused or not: a refusal
 * often means the item changed (a push, a merge elsewhere). */
async function act(run: () => Promise<void>, failure: string): Promise<void> {
  if (forgeBusy()) return;
  setBusy(true);
  try {
    await run();
  } catch (error) {
    console.error("forge action failed", error);
    showToast(errorMessage(error, failure), "error");
  } finally {
    setBusy(false);
    notifyDataChanged();
  }
}

export function toggleOpen(item: ForgeItemView): Promise<void> {
  const open = !isOpen(item);
  return act(async () => {
    await ipc.forgeSetOpen(item.block_id, open);
    pushUndo({
      label: open ? t("Reopened") : t("Closed"),
      undo: () => ipc.forgeSetOpen(item.block_id, !open),
    });
  }, t("Couldn't change its state."));
}

export function toggleDraft(item: ForgeItemView): Promise<void> {
  const draft = item.state !== "draft";
  return act(async () => {
    await ipc.forgeSetDraft(item.block_id, draft);
    pushUndo({
      label: draft ? t("Marked as draft") : t("Ready for review"),
      undo: () => ipc.forgeSetDraft(item.block_id, !draft),
    });
  }, t("Couldn't change its state."));
}

export const canRerunCi = (item: ForgeItemView): boolean =>
  isOpenPull(item) && item.ci === "failure";

export function rerunCi(id: string): Promise<void> {
  return act(async () => {
    const restarted = await ipc.forgeRerunCi(id);
    showToast(
      restarted > 0 ? t("Failed CI restarted") : t("No failed CI to re-run."),
      restarted > 0 ? "success" : "info",
    );
  }, t("Couldn't re-run the CI."));
}

export const canReview = (item: ForgeItemView): boolean =>
  isOpenPull(item) && item.involvement !== "authored";

/** The pull request whose "request changes" comment is being asked for. */
export const [changesAsked, setChangesAsked] = createSignal<string | null>(null);

export function approve(id: string): Promise<void> {
  return act(async () => {
    await ipc.forgeReviewVerdict(id, "approve", "");
    showToast(t("Approved"), "success");
  }, t("Couldn't approve."));
}

export function requestChanges(id: string, body: string): Promise<void> {
  return act(async () => {
    await ipc.forgeReviewVerdict(id, "request_changes", body);
    setChangesAsked(null);
    showToast(t("Changes requested"), "success");
  }, t("Couldn't request changes."));
}

export function merge(
  id: string,
  method: MergeMethodView,
  head: string,
  deleteBranch: boolean,
): Promise<void> {
  return act(async () => {
    const branchError = await ipc.forgeMerge(id, method, head, deleteBranch);
    setMergeAsked(null);
    if (branchError) {
      showToast(
        t("Merged, but the branch was not deleted: {error}", { error: t(branchError) }),
        "error",
      );
    } else {
      showToast(t("Merged"), "success");
    }
  }, t("Couldn't merge."));
}

/** The actions on the focused issue or pull request page, for the keys, palette and help. */
export function forgeCommands(): Command[] {
  const on = (test: (item: ForgeItemView) => boolean) => () => {
    const item = focusedForgeItem();
    return item !== undefined && test(item);
  };
  const run = (action: (item: ForgeItemView) => unknown) => () => {
    const item = focusedForgeItem();
    if (item) void action(item);
  };
  const group = "Pull requests & issues";
  return [
    {
      id: "forge.merge",
      title: "Merge the pull request",
      group,
      keys: ["shift+m"],
      when: on(isOpenPull),
      run: run((item) => setMergeAsked(item.block_id)),
    },
    {
      id: "forge.draft",
      title: "Mark as draft / ready for review",
      group,
      keys: ["shift+d"],
      when: on(isOpenPull),
      run: run(toggleDraft),
    },
    {
      id: "forge.rerun",
      title: "Re-run failed CI",
      group,
      keys: ["shift+b"],
      when: on(canRerunCi),
      run: run((item) => rerunCi(item.block_id)),
    },
    {
      id: "forge.close",
      title: "Close / reopen",
      group,
      keys: ["shift+x"],
      when: on((item) => isOpen(item) || canReopen(item)),
      run: run(toggleOpen),
    },
  ];
}
