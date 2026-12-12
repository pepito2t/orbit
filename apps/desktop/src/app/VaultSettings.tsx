import Check from "lucide-solid/icons/check";
import FileText from "lucide-solid/icons/file-text";
import Folder from "lucide-solid/icons/folder";
import X from "lucide-solid/icons/x";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type Vault } from "../bindings";
import { t } from "../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { copyText } from "../ui/clipboard";
import { iconButton, secondaryButton } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";

const notes = (count: number) =>
  count === 1 ? t("{count} note", { count }) : t("{count} notes", { count });

/** Settings › Apps › Markdown vaults: the folders Orbit reads in place, and adding one. */
export function VaultSettings(): JSX.Element {
  const [trees] = createResource(dataVersion, () => commands.vaultTrees());
  const [toRemove, setToRemove] = createSignal<Vault | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [copied, setCopied] = createSignal(false);
  const all = () => ready(trees) ?? [];
  const main = () => all().find((tree) => tree.vault.notes) ?? all()[0];
  const total = () => all().reduce((sum, tree) => sum + tree.files.length, 0);

  const add = async () => {
    try {
      if (await commands.addVault(null)) notifyDataChanged();
      setError(null);
    } catch (failure) {
      console.error("add_vault failed", failure);
      setError(errorMessage(failure, t("Couldn't add this folder.")));
    }
  };

  const remove = async (vault: Vault) => {
    setToRemove(null);
    try {
      await commands.removeVault(vault.id);
      notifyDataChanged();
    } catch (failure) {
      console.error("remove_vault failed", failure);
      setError(t("Couldn't remove this vault."));
    }
  };

  return (
    <section class="flex flex-1 flex-col gap-3">
      <p class="text-row text-muted">
        {t(
          "Notes stay plain .md files. Folders are read in place: nothing is copied, edits in any editor show up in Orbit.",
        )}
      </p>
      <Show when={main()}>
        {(tree) => (
          <div class="flex h-9.5 items-center gap-2.5 rounded-tile border border-border bg-elev-2 px-3">
            <Folder size={14} aria-hidden="true" class="shrink-0 text-muted" />
            <span class="min-w-0 flex-1 truncate font-mono text-mono text-text">
              {tree().vault.path}
            </span>
            <button
              type="button"
              class="shrink-0 text-meta font-medium text-accent hover:underline"
              onClick={() => void copyText(tree().vault.path).then(setCopied)}
            >
              {copied() ? t("Copied") : t("Copy")}
            </button>
          </div>
        )}
      </Show>
      <div class="flex items-center gap-4">
        <button type="button" class={secondaryButton} onClick={() => void add()}>
          {t("Choose folder…")}
        </button>
        <GuideLauncher id="vaults" />
      </div>
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
      <Show
        when={all().length > 0}
        fallback={
          <p class="text-meta text-muted">{t("Add an Obsidian folder to edit your notes here.")}</p>
        }
      >
        <ul class="flex flex-col">
          <For each={all()}>
            {(tree) => (
              <li
                class="group relative flex h-8 items-center gap-2.5 text-row"
                title={tree.vault.path}
              >
                <FileText size={14} aria-hidden="true" class="shrink-0 text-kind-doc" />
                <span class="min-w-0 flex-1 truncate font-mono text-mono text-text">
                  {tree.vault.name}
                </span>
                <span class="text-meta text-muted">{notes(tree.files.length)}</span>
                <Check size={13} aria-hidden="true" class="shrink-0 text-success" />
                <Show when={!tree.vault.notes}>
                  <button
                    type="button"
                    aria-label={t("Remove vault {name}", { name: tree.vault.name })}
                    onClick={() => setToRemove(tree.vault)}
                    class={`${iconButton} absolute right-0 size-6 bg-elev-2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100`}
                  >
                    <X size={12} />
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <footer class="mt-auto flex items-center border-t border-border pt-4">
        <span class="text-meta text-muted">
          {t("{notes} in {folders}", {
            notes: notes(total()),
            folders:
              all().length === 1
                ? t("{count} folder", { count: 1 })
                : t("{count} folders", { count: all().length }),
          })}
        </span>
      </footer>
      <ConfirmDialog
        open={toRemove() !== null}
        title={t("Remove this vault?")}
        message={t("Its notes leave Orbit. The files stay on your disk, untouched.")}
        confirmLabel={t("Remove")}
        danger
        onConfirm={() => {
          const vault = toRemove();
          if (vault) void remove(vault);
        }}
        onCancel={() => setToRemove(null)}
      />
    </section>
  );
}
