import { createSignal, For, type JSX, Show } from "solid-js";
import { type BlockKind, commands } from "../bindings";
import { Dialog } from "../ui/Dialog";
import { Shortcut } from "../ui/Shortcut";
import { BlockIcon, KIND_META, notifyDataChanged } from "./blocks";
import { navigate } from "./layout";
import { createKind, setCreateKind, updateLayout } from "./state";

const CREATABLE: BlockKind[] = ["doc", "task"];

export function CreateDialog(): JSX.Element {
  const [title, setTitle] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);
  const kind = () => createKind() ?? "doc";

  const close = () => {
    setCreateKind(null);
    setTitle("");
    setError(null);
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (saving()) return;
    setSaving(true);
    try {
      const block = await commands.createBlock(kind(), title());
      notifyDataChanged();
      close();
      updateLayout((current) => navigate(current, { type: "block", id: block.id }));
    } catch (failure) {
      console.error("create_block failed", failure);
      setError("La création a échoué. Réessaie.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={createKind() !== null}
      onOpenChange={(open) => !open && close()}
      title={`Nouveau ${KIND_META[kind()].label.toLowerCase()}`}
    >
      <form onSubmit={submit} class="flex flex-col gap-3">
        <fieldset class="flex gap-1">
          <legend class="sr-only">Type</legend>
          <For each={CREATABLE}>
            {(option) => (
              <button
                type="button"
                aria-pressed={kind() === option}
                onClick={() => setCreateKind(option)}
                class="flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-muted aria-pressed:border-accent aria-pressed:text-text"
              >
                <BlockIcon kind={option} size={14} />
                {KIND_META[option].label}
              </button>
            )}
          </For>
        </fieldset>
        <input
          autofocus
          aria-label="Titre"
          placeholder="Titre"
          value={title()}
          onInput={(event) => setTitle(event.currentTarget.value)}
          class="h-9 rounded-md border border-border bg-bg px-3 text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <Show when={error()}>
          <p role="alert" class="text-xs text-danger">
            {error()}
          </p>
        </Show>
        <div class="flex items-center justify-end gap-3 text-xs text-muted">
          <span class="flex items-center gap-1.5">
            <Shortcut keys="enter" /> Créer
          </span>
          <button type="submit" class="sr-only" disabled={saving()}>
            Créer
          </button>
        </div>
      </form>
    </Dialog>
  );
}
