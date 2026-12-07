import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import X from "lucide-solid/icons/x";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type Vault } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";

/** Mounted Markdown folders, in the Docs sidebar. */
export function VaultList(): JSX.Element {
  const [vaults] = createResource(dataVersion, () => commands.listVaults());
  const [toRemove, setToRemove] = createSignal<Vault | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const add = async (path: string | null = null) => {
    try {
      if (await commands.addVault(path)) notifyDataChanged();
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

  let zone: HTMLElement | undefined;
  return (
    <section
      ref={(element) => {
        zone = element;
        dropZone(element, (paths) => {
          for (const path of paths) void add(path);
        });
      }}
      class="flex flex-col gap-0.5 rounded-md"
      classList={{ "ring-2 ring-accent": dropHover() !== null && dropHover() === zone }}
    >
      <h3 class="flex items-center justify-between px-2 pb-1 text-xs font-medium text-muted">
        {t("Markdown vaults")}
        <button
          type="button"
          aria-label={t("Add a vault")}
          title={t("Add a vault (Obsidian folder…)")}
          onClick={() => void add()}
          class="flex size-5 items-center justify-center rounded hover:bg-elev-2 hover:text-text"
        >
          <FolderPlus size={13} />
        </button>
      </h3>
      <Show
        when={(ready(vaults) ?? []).length > 0}
        fallback={
          <p class="px-2 text-xs text-muted">
            {t("Add an Obsidian folder to edit your notes here.")}
          </p>
        }
      >
        <ul>
          <For each={ready(vaults)}>
            {(vault) => (
              <li class="group flex h-7 items-center gap-2 rounded-md px-2 text-muted hover:bg-elev-2">
                <FolderOpen size={14} class="shrink-0" />
                <span class="flex-1 truncate" title={vault.path}>
                  {vault.name}
                </span>
                <button
                  type="button"
                  aria-label={t("Remove vault {name}", { name: vault.name })}
                  onClick={() => setToRemove(vault)}
                  class="hidden size-5 items-center justify-center rounded hover:text-text group-hover:flex focus-visible:flex"
                >
                  <X size={12} />
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={error()}>
        <p role="alert" class="px-2 text-xs text-danger">
          {error()}
        </p>
      </Show>
      <Dialog
        open={toRemove() !== null}
        onOpenChange={(open) => !open && setToRemove(null)}
        title={t("Remove this vault?")}
      >
        <p class="mb-4 text-muted">
          {t("Its notes leave Orbit. The files stay on your disk, untouched.")}
        </p>
        <div class="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setToRemove(null)}
            class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            autofocus
            onClick={() => {
              const vault = toRemove();
              if (vault) void remove(vault);
            }}
            class="h-8 rounded-md bg-danger px-3 text-accent-contrast"
          >
            {t("Remove")}
          </button>
        </div>
      </Dialog>
    </section>
  );
}
