import { createSignal, For, type JSX, Show } from "solid-js";
import { type BlockKind, commands } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { Shortcut } from "../ui/Shortcut";
import { BlockIcon, KIND_META, notifyDataChanged } from "./blocks";
import { createKind, openBlock, setCreateKind } from "./state";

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
      openBlock(block.id, false);
    } catch (failure) {
      console.error("create_block failed", failure);
      setError(t("Couldn't create it. Try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={createKind() !== null}
      onOpenChange={(open) => !open && close()}
      title={kind() === "task" ? t("New task") : t("New doc")}
    >
      <form onSubmit={submit} class="flex flex-col gap-3">
        <fieldset class="flex gap-1">
          <legend class="sr-only">{t("Type")}</legend>
          <For each={CREATABLE}>
            {(option) => (
              <button
                type="button"
                aria-pressed={kind() === option}
                onClick={() => setCreateKind(option)}
                class="flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-muted aria-pressed:border-accent aria-pressed:text-text"
              >
                <BlockIcon kind={option} size={14} />
                {t(KIND_META[option].label)}
              </button>
            )}
          </For>
        </fieldset>
        <input
          {...NO_TEXT_ASSIST}
          autofocus
          aria-label={t("Title")}
          placeholder={t("Title")}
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
            <Shortcut keys="enter" /> {t("Create")}
          </span>
          <button type="submit" class="sr-only" disabled={saving()}>
            {t("Create")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
