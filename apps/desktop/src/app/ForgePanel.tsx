import { createResource, createSignal, type JSX, Show } from "solid-js";
import { commands } from "../bindings";
import { SkeletonText, Spinner } from "../ui/Feedback";
import { dataVersion, ready } from "./blocks";
import { errorMessage } from "./errors";
import { ForgeDetails } from "./ForgeView";
import { showToast } from "./state";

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
  const [comment, setComment] = createSignal("");
  const [sending, setSending] = createSignal(false);

  const send = async () => {
    if (!comment().trim() || sending()) return;
    setSending(true);
    try {
      await commands.commentOnForgeItem(props.id, comment());
      setComment("");
      showToast("Commentaire publié", "success");
    } catch (failure) {
      console.error("comment failed", failure);
      showToast(errorMessage(failure, "Commentaire non publié."), "error");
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
          fallback={<SkeletonText label="Demande de fusion" lines={3} />}
        >
          <p class="rounded-lg border border-dashed border-border p-4 text-muted">
            Connecte le compte GitHub / GitLab de ce dépôt pour voir son état sur cet appareil.
          </p>
        </Show>
      }
    >
      {(known) => (
        <section aria-label="État" class="flex flex-col gap-3 rounded-lg border border-border">
          <ForgeDetails item={known()} gitlab={gitlab()} />
          <Show when={!gitlab()}>
            <div class="flex flex-col gap-2 border-t border-border p-4">
              <textarea
                aria-label="Commentaire"
                placeholder="Commenter sur GitHub…"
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
                      <Spinner /> Publication…
                    </>
                  ) : (
                    "Commenter"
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
