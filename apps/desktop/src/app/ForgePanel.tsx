import {
  createEffect,
  createResource,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js";
import {
  commands,
  type ForgeItemView,
  type MergeMethodView,
  type MergeOptionsView,
} from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { SkeletonText, Spinner } from "../ui/Feedback";
import { KeyPill } from "../ui/KeyHints";
import { Shortcut } from "../ui/Shortcut";
import { dataVersion, ready } from "./blocks";
import { errorMessage } from "./errors";
import { ForgeDetails } from "./ForgeView";
import {
  canReopen,
  forgeBusy,
  hideForgePage,
  isOpen,
  isOpenPull,
  merge,
  mergeAsked,
  rerunCi,
  setMergeAsked,
  showForgePage,
  toggleDraft,
  toggleOpen,
} from "./forge-actions";
import { showToast } from "./state";

const METHOD_LABELS: Record<MergeMethodView, string> = {
  merge: "Merge",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
};
const CHECKING = "The forge is still checking whether it can merge.";
const RECHECK_AFTER_MS = 2000;
const MAX_RECHECKS = 5;
const button =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text disabled:opacity-60";

/** The live state of an issue or pull request on its page, and a comment box (GitHub). */
export function ForgePanel(props: { id: string }): JSX.Element {
  const [item] = createResource(
    () => ({ id: props.id, version: dataVersion() }),
    ({ id }) => commands.forgeItem(id),
  );
  const [accounts] = createResource(() => commands.forgeAccounts());
  const gitlab = () => {
    const known = ready(item);
    return ready(accounts)?.find((entry) => entry.id === known?.account_id)?.kind === "gitlab";
  };
  createEffect(
    on(
      () => ready(item),
      (known) => {
        if (known) showForgePage(known);
      },
    ),
  );
  onCleanup(() => hideForgePage(props.id));
  // A string key: a new object on every item read would fetch the options twice per change.
  const [options, { refetch: recheck }] = createResource(
    () => {
      const known = ready(item);
      return known && isOpenPull(known) ? `${known.block_id}:${dataVersion()}` : false;
    },
    () => commands.forgeMergeOptions(props.id),
  );
  // GitHub works out mergeability in the background: ask again a few times while it does.
  let rechecks = 0;
  createEffect(() => {
    if (options.loading) return;
    if (!ready(options)?.checking) {
      rechecks = 0;
      return;
    }
    if (rechecks >= MAX_RECHECKS) return;
    const timer = setTimeout(() => {
      rechecks += 1;
      void recheck();
    }, RECHECK_AFTER_MS);
    onCleanup(() => clearTimeout(timer));
  });
  /** Why the merge is not possible now, if it is not. */
  const mergeBlocked = (): string | null => {
    if (options.error)
      return errorMessage(options.error, t("Couldn't check whether it can merge."));
    const known = ready(options);
    if (!known) return null;
    if (known.blocked) return t(known.blocked);
    return known.checking ? t(CHECKING) : null;
  };
  const mergeWarning = (): string | null => {
    const warning = ready(options)?.warning;
    return warning ? t(warning) : null;
  };
  const [comment, setComment] = createSignal("");
  const [sending, setSending] = createSignal(false);

  const send = async () => {
    if (!comment().trim() || sending()) return;
    setSending(true);
    try {
      await commands.commentOnForgeItem(props.id, comment());
      setComment("");
      showToast(t("Comment posted"), "success");
    } catch (failure) {
      console.error("comment failed", failure);
      showToast(errorMessage(failure, t("Couldn't post the comment.")), "error");
    } finally {
      setSending(false);
    }
  };

  return (
    <Show
      when={ready(item)}
      fallback={
        <Show
          when={item.state !== "pending"}
          fallback={<SkeletonText label={t("Pull request")} lines={3} />}
        >
          <p class="rounded-lg border border-dashed border-border p-4 text-muted">
            {t(
              "Connect the GitHub / GitLab account for this repo to see its status on this device.",
            )}
          </p>
        </Show>
      }
    >
      {(known) => (
        <section
          aria-label={t("Status")}
          class="flex flex-col gap-3 rounded-lg border border-border"
        >
          <ForgeDetails
            item={known()}
            gitlab={gitlab()}
            actions={
              <ItemActions
                item={known()}
                mergeReady={ready(options) !== undefined && mergeBlocked() === null}
                mergeBlocked={mergeBlocked()}
                mergeWarning={mergeWarning()}
                onRecheck={() => {
                  rechecks = 0;
                  void recheck();
                }}
              />
            }
          />
          <Dialog
            open={mergeAsked() === props.id}
            onOpenChange={(open) => !open && setMergeAsked(null)}
            title={t("Merge the pull request")}
            class="max-w-md p-5"
          >
            <Show
              when={ready(options)}
              fallback={
                <Show
                  when={mergeBlocked()}
                  fallback={<SkeletonText label={t("Merge the pull request")} lines={3} />}
                >
                  {(reason) => <p class="text-sm text-danger">{reason()}</p>}
                </Show>
              }
            >
              {(choices) => (
                <MergeForm
                  options={choices()}
                  blocked={mergeBlocked()}
                  warning={mergeWarning()}
                  busy={forgeBusy()}
                  onMerge={(method, deleteBranch) =>
                    void merge(props.id, method, choices().head, deleteBranch)
                  }
                  onCancel={() => setMergeAsked(null)}
                />
              )}
            </Show>
          </Dialog>
          <Show when={!gitlab()}>
            <div class="flex flex-col gap-2 border-t border-border p-4">
              <textarea
                aria-label={t("Comment")}
                placeholder={t("Comment on GitHub…")}
                rows={3}
                value={comment()}
                onInput={(event) => setComment(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void send();
                  }
                }}
                class="resize-y rounded-md border border-border bg-bg p-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none"
              />
              <div class="flex justify-end">
                <button
                  type="button"
                  disabled={sending() || !comment().trim()}
                  onClick={() => void send()}
                  class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
                >
                  {sending() ? (
                    <>
                      <Spinner /> {t("Posting…")}
                    </>
                  ) : (
                    t("Comment")
                  )}
                </button>
              </div>
            </div>
          </Show>
        </section>
      )}
    </Show>
  );
}

/** The item page's actions; the same keys work from anywhere on the page (see `forgeCommands`). */
function ItemActions(props: {
  item: ForgeItemView;
  mergeReady: boolean;
  mergeBlocked: string | null;
  mergeWarning: string | null;
  onRecheck: () => void;
}): JSX.Element {
  return (
    <Show when={isOpen(props.item) || canReopen(props.item)}>
      <div class="flex w-full flex-col gap-1.5">
        <div class="flex flex-wrap gap-2">
          <Show when={isOpenPull(props.item)}>
            <button
              type="button"
              disabled={!props.mergeReady || forgeBusy()}
              onClick={() => setMergeAsked(props.item.block_id)}
              class="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2 text-xs text-accent-contrast disabled:opacity-60"
            >
              {t("Merge")} <Shortcut keys="shift+m" />
            </button>
            <button
              type="button"
              disabled={forgeBusy()}
              onClick={() => void toggleDraft(props.item)}
              class={button}
            >
              {props.item.state === "draft" ? t("Ready for review") : t("Mark as draft")}{" "}
              <Shortcut keys="shift+d" />
            </button>
            <Show when={props.item.ci === "failure"}>
              <button
                type="button"
                disabled={forgeBusy()}
                onClick={() => void rerunCi(props.item)}
                class={button}
              >
                {t("Re-run failed CI")} <Shortcut keys="shift+b" />
              </button>
            </Show>
          </Show>
          <button
            type="button"
            disabled={forgeBusy()}
            onClick={() => void toggleOpen(props.item)}
            class={button}
          >
            {isOpen(props.item) ? t("Close") : t("Reopen")} <Shortcut keys="shift+x" />
          </button>
        </div>
        <Show when={isOpenPull(props.item) && props.mergeBlocked}>
          {(reason) => (
            <p class="flex items-center gap-2 text-xs text-muted">
              <span>{t("Can't merge: {reason}", { reason: reason() })}</span>
              <button type="button" onClick={() => props.onRecheck()} class="hover:text-text">
                {t("Check again")}
              </button>
            </p>
          )}
        </Show>
        <Show when={isOpenPull(props.item) && props.mergeWarning}>
          {(warning) => <p class="text-xs text-muted">{warning()}</p>}
        </Show>
      </div>
    </Show>
  );
}

function MergeForm(props: {
  options: MergeOptionsView;
  blocked: string | null;
  warning: string | null;
  busy: boolean;
  onMerge: (method: MergeMethodView, deleteBranch: boolean) => void;
  onCancel: () => void;
}): JSX.Element {
  const [method, setMethod] = createSignal<MergeMethodView>(props.options.methods[0] ?? "merge");
  const [deleteBranch, setDeleteBranch] = createSignal(props.options.delete_branch ?? false);
  const submit = () => {
    if (!props.blocked && !props.busy) props.onMerge(method(), deleteBranch());
  };
  return (
    <form
      class="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        // Radios and checkboxes do not submit on Enter by themselves.
        if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
          event.preventDefault();
          submit();
        }
      }}
    >
      <fieldset class="flex flex-col gap-1.5 text-sm">
        <legend class="sr-only">{t("Merge method")}</legend>
        <For each={props.options.methods}>
          {(choice, index) => (
            <label class="flex items-center gap-2">
              <input
                type="radio"
                name="merge-method"
                value={choice}
                checked={method() === choice}
                data-autofocus={index() === 0 ? "" : undefined}
                onChange={() => setMethod(choice)}
              />
              {t(METHOD_LABELS[choice])}
            </label>
          )}
        </For>
      </fieldset>
      <Show when={props.options.delete_branch !== null}>
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={deleteBranch()}
            onChange={(event) => setDeleteBranch(event.currentTarget.checked)}
          />
          {t("Delete the branch after merging")}
        </label>
      </Show>
      <Show when={props.blocked}>
        {(reason) => (
          <p class="text-sm text-danger">{t("Can't merge: {reason}", { reason: reason() })}</p>
        )}
      </Show>
      <Show when={props.warning}>
        {(warning) => <p class="text-sm text-muted">{warning()}</p>}
      </Show>
      <div class="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => props.onCancel()}
          class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
        >
          {t("Cancel")}
        </button>
        <button
          type="submit"
          disabled={props.busy || props.blocked !== null}
          class="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-sm text-accent-contrast disabled:opacity-60"
        >
          <Show when={props.busy}>
            <Spinner size={12} />
          </Show>
          {t("Merge")} <KeyPill keys={["enter"]} />
        </button>
      </div>
    </form>
  );
}
