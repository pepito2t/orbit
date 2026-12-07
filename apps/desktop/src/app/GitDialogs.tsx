import { createEffect, createSignal, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { List } from "../ui/List";
import { gitActions, gitAsk, setGitActions, setGitAsk } from "./git";

/** The Repos module's two dialogs: what can be done with the selection, and its confirmations. */
export function GitDialogs(): JSX.Element {
  const [index, setIndex] = createSignal(0);
  const [name, setName] = createSignal("");
  const [message, setMessage] = createSignal("");
  createEffect(() => {
    gitActions();
    setIndex(0);
  });
  createEffect(() => {
    setName(gitAsk()?.name?.initial ?? "");
    setMessage("");
  });

  const runAction = (at: number) => {
    const action = gitActions()?.actions[at];
    setGitActions(null);
    // After the menu closes, so a follow-up question opens over the pane, not over the menu.
    if (action) queueMicrotask(action.run);
  };
  const confirm = () => {
    const ask = gitAsk();
    if (!ask || !canConfirm()) return;
    // Read before closing: closing resets the fields.
    const typed = [name().trim(), message()] as const;
    setGitAsk(null);
    ask.run(...typed);
  };
  const canConfirm = () => {
    const field = gitAsk()?.name;
    return !field || field.optional || name().trim() !== "";
  };

  return (
    <>
      <Dialog
        open={gitActions() !== null}
        onOpenChange={(open) => !open && setGitActions(null)}
        title={gitActions()?.title ?? ""}
        class="max-w-md p-2"
      >
        <div class="h-72">
          <List
            items={gitActions()?.actions ?? []}
            label={t("Actions")}
            selectedIndex={index()}
            onSelect={setIndex}
            onOpen={runAction}
            renderRow={(action, at) => (
              // biome-ignore lint/a11y: the listbox owns keys; a click acts like Enter
              <div
                class="w-full truncate"
                classList={{ "text-danger": action.danger }}
                onClick={() => runAction(at)}
              >
                {action.label}
              </div>
            )}
          />
        </div>
      </Dialog>
      <Dialog
        open={gitAsk() !== null}
        onOpenChange={(open) => !open && setGitAsk(null)}
        title={gitAsk()?.title ?? ""}
      >
        <form
          class="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            confirm();
          }}
        >
          <Show when={gitAsk()?.body}>{(body) => <p class="text-muted">{body()}</p>}</Show>
          <Show when={gitAsk()?.name}>
            {(field) => (
              <input
                autofocus
                aria-label={field().label}
                placeholder={field().label}
                value={name()}
                onInput={(event) => setName(event.currentTarget.value)}
                class="h-8 rounded-md border border-border bg-bg px-2 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none"
              />
            )}
          </Show>
          <Show when={gitAsk()?.message}>
            <textarea
              aria-label={t("Message (optional)")}
              placeholder={t("Message (optional)")}
              rows={3}
              value={message()}
              onInput={(event) => setMessage(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  confirm();
                }
              }}
              class="resize-y rounded-md border border-border bg-bg p-2 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none"
            />
          </Show>
          <div class="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setGitAsk(null)}
              class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
            >
              {t("Cancel")}
            </button>
            <button
              type="submit"
              autofocus={!gitAsk()?.name}
              disabled={!canConfirm()}
              class="h-8 rounded-md px-3 text-accent-contrast disabled:opacity-60"
              classList={{ "bg-danger": gitAsk()?.danger, "bg-accent": !gitAsk()?.danger }}
            >
              {gitAsk()?.confirm}
            </button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
