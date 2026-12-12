import ChevronRight from "lucide-solid/icons/chevron-right";
import FileText from "lucide-solid/icons/file-text";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import X from "lucide-solid/icons/x";
import { createMemo, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type Vault, type VaultTree } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { buildTree, type TreeFolder } from "./notes-tree";
import { persistedSet } from "./persisted-set";
import { activeRoute, openBlock } from "./state";

/** Folders start folded; vaults start open. */
const [openFolders, toggleFolder] = persistedSet("orbit.notes.open-folders");
const [foldedVaults, toggleVault] = persistedSet("orbit.notes.folded-vaults");

const row =
  "flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md pr-2 text-left text-muted hover:bg-hover hover:text-text";
const indent = (depth: number) => ({ "padding-left": `${8 + depth * 12}px` });

/**
 * The notes folder and every vault, as the folders they are on disk. `fallback` shows while no
 * folder holds a doc (docs kept in the database only).
 */
export function NotesTree(props: { fallback: JSX.Element }): JSX.Element {
  const [trees] = createResource(dataVersion, () => commands.vaultTrees());
  const hasFiles = () => (ready(trees) ?? []).some((tree) => tree.files.length > 0);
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
      <ul class="flex flex-col gap-px">
        <For each={ready(trees)}>{(tree) => <VaultNode tree={tree} onRemove={setToRemove} />}</For>
      </ul>
      <Show when={!hasFiles()}>{props.fallback}</Show>
      <button
        type="button"
        title={t("Add a folder (Obsidian vault…)")}
        onClick={() => void add()}
        class={row}
        style={indent(0)}
      >
        <FolderPlus size={14} class="shrink-0" />
        <span class="truncate text-xs">{t("Add a folder")}</span>
      </button>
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

function VaultNode(props: { tree: VaultTree; onRemove: (vault: Vault) => void }): JSX.Element {
  const root = createMemo(() => buildTree(props.tree.files));
  const open = () => !foldedVaults().has(props.tree.vault.id);
  return (
    <li>
      <div class="group flex items-center">
        <button
          type="button"
          aria-expanded={open()}
          title={props.tree.vault.path}
          onClick={() => toggleVault(props.tree.vault.id)}
          class={`${row} font-medium`}
          style={indent(0)}
        >
          <ChevronRight
            size={12}
            class="shrink-0 transition-transform"
            classList={{ "rotate-90": open() }}
          />
          <Show when={open()} fallback={<Folder size={14} class="shrink-0" />}>
            <FolderOpen size={14} class="shrink-0" />
          </Show>
          <span class="truncate">{props.tree.vault.name}</span>
        </button>
        <Show when={!props.tree.vault.notes}>
          <button
            type="button"
            aria-label={t("Remove vault {name}", { name: props.tree.vault.name })}
            onClick={() => props.onRemove(props.tree.vault)}
            class="hidden size-5 shrink-0 items-center justify-center rounded text-muted hover:text-text group-hover:flex focus-visible:flex"
          >
            <X size={12} />
          </button>
        </Show>
      </div>
      <Show when={open()}>
        <FolderContents folder={root()} vaultId={props.tree.vault.id} depth={1} />
      </Show>
    </li>
  );
}

function FolderContents(props: {
  folder: TreeFolder;
  vaultId: string;
  depth: number;
}): JSX.Element {
  const activeDoc = () => {
    const route = activeRoute();
    return route?.type === "block" ? route.id : null;
  };
  return (
    <ul class="flex flex-col gap-px">
      <For each={props.folder.folders}>
        {(folder) => {
          const key = () => `${props.vaultId}/${folder.path}`;
          const open = () => openFolders().has(key());
          return (
            <li>
              <button
                type="button"
                aria-expanded={open()}
                onClick={() => toggleFolder(key())}
                class={row}
                style={indent(props.depth)}
              >
                <ChevronRight
                  size={12}
                  class="shrink-0 transition-transform"
                  classList={{ "rotate-90": open() }}
                />
                <Folder size={14} class="shrink-0" />
                <span class="truncate">{folder.name}</span>
              </button>
              <Show when={open()}>
                <FolderContents folder={folder} vaultId={props.vaultId} depth={props.depth + 1} />
              </Show>
            </li>
          );
        }}
      </For>
      <For each={props.folder.files}>
        {(file) => (
          <li>
            <button
              type="button"
              aria-current={activeDoc() === file.id ? "page" : undefined}
              onClick={(event) => openBlock(file.id, event.metaKey || event.ctrlKey)}
              class={`${row} aria-[current=page]:bg-selected aria-[current=page]:text-text`}
              style={indent(props.depth)}
            >
              <span class="w-3 shrink-0" />
              <FileText size={14} class="shrink-0" />
              <span class="truncate">{file.name}</span>
            </button>
          </li>
        )}
      </For>
    </ul>
  );
}
