import ChevronRight from "lucide-solid/icons/chevron-right";
import FilePlus from "lucide-solid/icons/file-plus";
import FileText from "lucide-solid/icons/file-text";
import Folder from "lucide-solid/icons/folder";
import FolderOpen from "lucide-solid/icons/folder-open";
import FolderPlus from "lucide-solid/icons/folder-plus";
import Settings from "lucide-solid/icons/settings";
import Sheet from "lucide-solid/icons/sheet";
import TableProperties from "lucide-solid/icons/table-properties";
import X from "lucide-solid/icons/x";
import { createMemo, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { commands, type Vault, type VaultTree } from "../bindings";
import { t } from "../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Dialog } from "../ui/Dialog";
import { iconButton, NO_TEXT_ASSIST } from "../ui/inputs";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { newBaseText } from "./base-file";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { buildTree, type TreeFolder } from "./notes-tree";
import { persistedSet } from "./persisted-set";
import { openInItsApp, type PlainKind } from "./plain-files";
import { activeRoute, openBlock, openFile, setSettingsOpen, setSettingsSection } from "./state";
import { removeVault, removeVaultMessage, removeVaultTitle, vaultLabel } from "./vault-removal";

/** Folders start folded; vaults start open. */
const [openFolders, toggleFolder] = persistedSet("orbit.notes.open-folders");
const [foldedVaults, toggleVault] = persistedSet("orbit.notes.folded-vaults");

const row =
  "flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md pr-2 text-left text-text hover:bg-hover";
const indent = (depth: number) => ({ "padding-left": `${8 + depth * 12}px` });
const hoverButton = `${iconButton} hidden size-5 shrink-0 group-hover:flex focus-visible:flex`;
const dropRing = "ring-1 ring-inset ring-accent";

/** A row being named: a rename, or a new note or folder inside the folder at `path`. */
interface Editing {
  vault: string;
  mode: "rename" | "note" | "folder";
  path: string;
}

/** A vault, folder or file, as the menu, the drag and the delete dialog see it. */
interface Entry {
  kind: "vault" | "folder" | "file";
  vault: string;
  path: string;
  name: string;
  id?: string;
}

interface Drag {
  entry: Entry;
  x: number;
  y: number;
}

/** What every row of the tree shares: naming, dragging and the actions behind its buttons. */
interface Tree {
  isEditing: (vault: string, mode: Editing["mode"], path: string) => boolean;
  startNew: (vault: string, mode: "note" | "folder", folder: string) => void;
  finishEditing: (name: string | null) => void;
  dropTarget: () => string | null;
  startPress: (event: PointerEvent, entry: Entry) => void;
  /** False right after a drag, so its pointer-up does not also open the row. */
  clickable: () => boolean;
}

const entryKey = (entry: Entry) => JSON.stringify(entry);
const dropKey = (vault: string, path: string) => JSON.stringify([vault, path]);
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const folderKey = (vault: string, path: string) => `${vault}/${path}`;

const PLAIN_ICONS: Record<PlainKind, typeof Sheet> = { base: TableProperties, csv: Sheet };

/**
 * The notes folder and every vault, as the folders they are on disk, with right-click and hover
 * actions to create, rename, move (drag a row onto a folder) and delete notes and folders.
 * `fallback` shows while no folder holds a doc (docs kept in the database only).
 */
export function NotesTree(props: { fallback: JSX.Element }): JSX.Element {
  const [trees] = createResource(dataVersion, () => commands.vaultTrees());
  const [notesRemoved] = createResource(dataVersion, () => commands.notesFolderRemoved());
  const hasFiles = () =>
    (ready(trees) ?? []).some((tree) => tree.files.length > 0 || tree.plain_files.length > 0);
  const notesFolderEmpty = () => {
    const loaded = ready(trees);
    if (loaded === undefined || ready(notesRemoved) !== false) return false;
    const notes = loaded.find((tree) => tree.vault.notes);
    return (
      !notes ||
      (notes.files.length === 0 && notes.folders.length === 0 && notes.plain_files.length === 0)
    );
  };
  const [toRemove, setToRemove] = createSignal<Vault | null>(null);
  const [toTrash, setToTrash] = createSignal<Entry | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [editing, setEditing] = createSignal<Editing | null>(null);
  const [drag, setDrag] = createSignal<Drag | null>(null);
  const [dropTarget, setDropTarget] = createSignal<string | null>(null);
  const [clickable, setClickable] = createSignal(true);

  const run = async (action: () => Promise<unknown>, failed: string) => {
    try {
      await action();
      setError(null);
    } catch (failure) {
      console.error(failed, failure);
      setError(errorMessage(failure, t(failed)));
    }
    notifyDataChanged();
  };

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
      await removeVault(vault);
      notifyDataChanged();
    } catch (failure) {
      console.error("remove_vault failed", failure);
      setError(t("Couldn't remove this vault."));
    }
  };

  const newBase = (vault: string, folder: string) =>
    run(async () => {
      const text = newBaseText(folder);
      openFile(
        vault,
        await commands.createPlainFile(vault, folder, t("Untitled base"), "base", text),
        false,
      );
    }, "Couldn't create the base.");
  const notesVault = () => {
    const all = ready(trees) ?? [];
    return (all.find((tree) => tree.vault.notes) ?? all[0])?.vault.id;
  };

  const startNew = (vault: string, mode: "note" | "folder", folder: string) => {
    if (foldedVaults().has(vault)) toggleVault(vault);
    if (folder && !openFolders().has(folderKey(vault, folder))) {
      toggleFolder(folderKey(vault, folder));
    }
    setEditing({ vault, mode, path: folder });
  };

  const finishEditing = (name: string | null) => {
    const current = editing();
    setEditing(null);
    const trimmed = name?.trim();
    if (!current || !trimmed) return;
    const { vault, mode, path } = current;
    if (mode === "rename") {
      void run(() => commands.renameNoteEntry(vault, path, trimmed), "Couldn't rename it.");
    } else if (mode === "folder") {
      void run(
        () => commands.createNoteFolder(vault, path, trimmed),
        "Couldn't create the folder.",
      );
    } else {
      void run(async () => {
        openBlock(await commands.createNoteInFolder(vault, path, trimmed), false);
      }, "Couldn't create the note.");
    }
  };

  /** The folder under the pointer `entry` may go into: same vault, not itself, not its own. */
  const dropAt = (entry: Entry, x: number, y: number): string | null => {
    const raw = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]")?.dataset.drop;
    if (!raw) return null;
    const [vault, path] = JSON.parse(raw) as [string, string];
    const inside = path === entry.path || path.startsWith(`${entry.path}/`);
    if (vault !== entry.vault || inside || path === parentOf(entry.path)) return null;
    return raw;
  };

  // Pointer drag, not HTML5 drag and drop: the window takes file drops natively.
  const startPress = (event: PointerEvent, entry: Entry) => {
    if (event.button !== 0 || editing()) return;
    const start = { x: event.clientX, y: event.clientY };
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture?.(event.pointerId);
    const move = (moved: PointerEvent) => {
      if (!drag() && Math.hypot(moved.clientX - start.x, moved.clientY - start.y) < 6) return;
      setDrag({ entry, x: moved.clientX, y: moved.clientY });
      setDropTarget(dropAt(entry, moved.clientX, moved.clientY));
    };
    const end = (finished: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
      const into = finished.type === "pointerup" ? dropTarget() : null;
      const dragged = drag() !== null;
      setDrag(null);
      setDropTarget(null);
      if (!dragged) return;
      setClickable(false);
      setTimeout(() => setClickable(true));
      if (into) {
        const [vault, path] = JSON.parse(into) as [string, string];
        void run(() => commands.moveNoteEntry(vault, entry.path, path), "Couldn't move it.");
      }
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };

  const tree: Tree = {
    isEditing: (vault, mode, path) => {
      const current = editing();
      return current?.vault === vault && current.mode === mode && current.path === path;
    },
    startNew,
    finishEditing,
    dropTarget,
    startPress,
    clickable,
  };

  const menuFor = (key: string): RowMenuItem[][] => {
    const entry = JSON.parse(key) as Entry;
    const id = entry.id;
    const opening: RowMenuItem[] = id
      ? [
          { label: t("Open"), run: () => openBlock(id, false) },
          { label: t("Open in a new pane"), run: () => openBlock(id, true) },
        ]
      : [];
    const creating: RowMenuItem[] =
      entry.kind === "file"
        ? []
        : [
            { label: t("New note"), run: () => startNew(entry.vault, "note", entry.path) },
            { label: t("New folder"), run: () => startNew(entry.vault, "folder", entry.path) },
            { label: t("New base here"), run: () => void newBase(entry.vault, entry.path) },
          ];
    const vault = ready(trees)?.find((candidate) => candidate.vault.id === entry.vault)?.vault;
    const changing: RowMenuItem[] =
      entry.kind !== "vault"
        ? [
            {
              label: t("Rename"),
              run: () => setEditing({ vault: entry.vault, mode: "rename", path: entry.path }),
            },
            { label: t("Delete"), danger: true, run: () => setToTrash(entry) },
          ]
        : vault
          ? [
              {
                label: vault.notes ? t("Remove notes folder") : t("Remove vault"),
                danger: true,
                run: () => setToRemove(vault),
              },
            ]
          : [];
    return [opening, creating, changing];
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
      <RowMenu itemsFor={menuFor}>
        <ul class="flex flex-col gap-px">
          <For each={ready(trees)}>
            {(vaultTree) => <VaultNode tree={vaultTree} actions={tree} onRemove={setToRemove} />}
          </For>
        </ul>
      </RowMenu>
      <Show when={!hasFiles()}>{props.fallback}</Show>
      <Show when={notesFolderEmpty()}>
        <button
          type="button"
          onClick={() => {
            setSettingsSection("data");
            setSettingsOpen(true);
          }}
          class={row}
          style={indent(0)}
        >
          <Settings size={14} class="shrink-0 text-muted" />
          <span class="truncate text-xs text-muted">
            {t("Choose the notes folder in Settings")}
          </span>
        </button>
      </Show>
      <button
        type="button"
        title={t("Add a folder (Obsidian vault…)")}
        onClick={() => void add()}
        class={row}
        style={indent(0)}
      >
        <FolderPlus size={14} class="shrink-0 text-muted" />
        <span class="truncate text-xs">{t("Add a folder")}</span>
      </button>
      <Show when={notesVault()}>
        {(vault) => (
          <button
            type="button"
            title={t("A table of the notes of a folder (right-click a folder to put it there)")}
            onClick={() => void newBase(vault(), "")}
            class={row}
            style={indent(0)}
          >
            <TableProperties size={14} class="shrink-0 text-muted" />
            <span class="truncate text-xs">{t("New base")}</span>
          </button>
        )}
      </Show>
      <Show when={error()}>
        <p role="alert" class="px-2 text-xs text-danger">
          {error()}
        </p>
      </Show>
      <Show when={drag()}>
        {(current) => (
          <div
            aria-hidden="true"
            class="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-key border border-accent bg-elev-2 px-2 py-1 text-row shadow-menu"
            style={{ left: `${current().x + 12}px`, top: `${current().y + 8}px` }}
          >
            <Show
              when={current().entry.kind === "file"}
              fallback={<Folder size={14} class="shrink-0" />}
            >
              <FileText size={14} class="shrink-0 text-muted" />
            </Show>
            {current().entry.name}
          </div>
        )}
      </Show>
      <ConfirmDialog
        open={toTrash() !== null}
        title={t("Delete {name}?", { name: toTrash()?.name ?? "" })}
        message={
          toTrash()?.kind === "folder"
            ? t(
                "The folder and its notes go to the .trash folder, where you can get them back for 30 days. Their docs are archived.",
              )
            : t(
                "The file goes to the .trash folder, where you can get it back for 30 days. Its doc is archived.",
              )
        }
        confirmLabel={t("Delete")}
        danger
        onCancel={() => setToTrash(null)}
        onConfirm={() => {
          const entry = toTrash();
          setToTrash(null);
          if (entry) {
            void run(() => commands.trashNoteEntry(entry.vault, entry.path), "Couldn't delete it.");
          }
        }}
      />
      <Dialog
        open={toRemove() !== null}
        onOpenChange={(open) => !open && setToRemove(null)}
        title={removeVaultTitle(toRemove())}
      >
        <p class="mb-4 text-muted">{removeVaultMessage(toRemove())}</p>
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

/** "New note" and "New folder" buttons, shown on a folder row's hover. */
function CreateButtons(props: { actions: Tree; vault: string; folder: string }): JSX.Element {
  return (
    <>
      <button
        type="button"
        title={t("New note")}
        aria-label={t("New note")}
        onClick={() => props.actions.startNew(props.vault, "note", props.folder)}
        class={hoverButton}
      >
        <FilePlus size={12} />
      </button>
      <button
        type="button"
        title={t("New folder")}
        aria-label={t("New folder")}
        onClick={() => props.actions.startNew(props.vault, "folder", props.folder)}
        class={hoverButton}
      >
        <FolderPlus size={12} />
      </button>
    </>
  );
}

/** A name field in place of a row: Enter or leaving it keeps the name, Escape cancels. */
function NameField(props: {
  initial: string;
  label: string;
  depth: number;
  icon: JSX.Element;
  onDone: (name: string | null) => void;
}): JSX.Element {
  let done = false;
  const finish = (name: string | null) => {
    if (done) return;
    done = true;
    props.onDone(name);
  };
  return (
    <div class={`${row} hover:bg-transparent`} style={indent(props.depth)}>
      {props.icon}
      <input
        ref={(input) =>
          // After the context menu closes, or it takes the focus back.
          setTimeout(() => {
            input.focus();
            input.select();
          })
        }
        {...NO_TEXT_ASSIST}
        aria-label={props.label}
        value={props.initial}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") finish(event.currentTarget.value);
          if (event.key === "Escape") finish(null);
        }}
        onBlur={(event) => finish(event.currentTarget.value)}
        class="h-6 min-w-0 flex-1 rounded-key border border-accent bg-elev-2 px-1.5 text-text outline-none"
      />
    </div>
  );
}

function VaultNode(props: {
  tree: VaultTree;
  actions: Tree;
  onRemove: (vault: Vault) => void;
}): JSX.Element {
  const root = createMemo(() =>
    buildTree(props.tree.files, props.tree.folders, props.tree.plain_files),
  );
  const open = () => !foldedVaults().has(props.tree.vault.id);
  const vault = () => props.tree.vault.id;
  const drop = () => dropKey(vault(), "");
  return (
    <li>
      <div
        class="group flex items-center rounded-md"
        classList={{ [dropRing]: props.actions.dropTarget() === drop() }}
        data-drop={drop()}
        data-row-key={entryKey({
          kind: "vault",
          vault: vault(),
          path: "",
          name: props.tree.vault.name,
        })}
      >
        <button
          type="button"
          aria-expanded={open()}
          title={props.tree.vault.path}
          onClick={() => toggleVault(vault())}
          class={row}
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
          <span class="truncate">{vaultLabel(props.tree.vault)}</span>
        </button>
        <CreateButtons actions={props.actions} vault={vault()} folder="" />
        <button
          type="button"
          aria-label={t("Remove vault {name}", { name: vaultLabel(props.tree.vault) })}
          onClick={() => props.onRemove(props.tree.vault)}
          class={hoverButton}
        >
          <X size={12} />
        </button>
      </div>
      <Show when={open()}>
        <FolderContents folder={root()} vault={vault()} depth={0} actions={props.actions} />
      </Show>
    </li>
  );
}

function FolderContents(props: {
  folder: TreeFolder;
  vault: string;
  depth: number;
  actions: Tree;
}): JSX.Element {
  const activeDoc = () => {
    const route = activeRoute();
    return route?.type === "block" ? route.id : null;
  };
  const creating = (mode: "note" | "folder") =>
    props.actions.isEditing(props.vault, mode, props.folder.path);
  const folderIcon = () => <Folder size={14} class="ml-[18px] shrink-0" />;
  const fileIcon = () => <FileText size={14} class="shrink-0 text-muted" />;
  const activeFile = () => {
    const route = activeRoute();
    return route?.type === "file" && route.vault === props.vault ? route.path : null;
  };
  return (
    <ul class="flex flex-col gap-px">
      <Show when={creating("folder")}>
        <li>
          <NameField
            initial=""
            label={t("New folder")}
            depth={props.depth}
            icon={folderIcon()}
            onDone={props.actions.finishEditing}
          />
        </li>
      </Show>
      <For each={props.folder.folders}>
        {(folder) => {
          const key = () => folderKey(props.vault, folder.path);
          const open = () => openFolders().has(key());
          const drop = () => dropKey(props.vault, folder.path);
          const entry = (): Entry => ({
            kind: "folder",
            vault: props.vault,
            path: folder.path,
            name: folder.name,
          });
          return (
            <li>
              <Show
                when={!props.actions.isEditing(props.vault, "rename", folder.path)}
                fallback={
                  <NameField
                    initial={folder.name}
                    label={t("Rename")}
                    depth={props.depth}
                    icon={folderIcon()}
                    onDone={props.actions.finishEditing}
                  />
                }
              >
                <div
                  class="group flex items-center rounded-md"
                  classList={{ [dropRing]: props.actions.dropTarget() === drop() }}
                  data-drop={drop()}
                  data-row-key={entryKey(entry())}
                >
                  <button
                    type="button"
                    aria-expanded={open()}
                    onPointerDown={(event) => props.actions.startPress(event, entry())}
                    onClick={() => props.actions.clickable() && toggleFolder(key())}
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
                  <CreateButtons actions={props.actions} vault={props.vault} folder={folder.path} />
                </div>
              </Show>
              <Show when={open()}>
                <FolderContents
                  folder={folder}
                  vault={props.vault}
                  depth={props.depth + 1}
                  actions={props.actions}
                />
              </Show>
            </li>
          );
        }}
      </For>
      <Show when={creating("note")}>
        <li>
          <NameField
            initial=""
            label={t("New note")}
            depth={props.depth}
            icon={fileIcon()}
            onDone={props.actions.finishEditing}
          />
        </li>
      </Show>
      <For each={props.folder.files}>
        {(file) => {
          const entry = (): Entry => ({
            kind: "file",
            vault: props.vault,
            path: file.path,
            name: file.name,
            id: file.id,
          });
          return (
            <li>
              <Show
                when={!props.actions.isEditing(props.vault, "rename", file.path)}
                fallback={
                  <NameField
                    initial={file.name}
                    label={t("Rename")}
                    depth={props.depth}
                    icon={fileIcon()}
                    onDone={props.actions.finishEditing}
                  />
                }
              >
                <button
                  type="button"
                  data-row-key={entryKey(entry())}
                  aria-current={activeDoc() === file.id ? "page" : undefined}
                  onPointerDown={(event) => props.actions.startPress(event, entry())}
                  onClick={(event) =>
                    props.actions.clickable() && openBlock(file.id, event.metaKey || event.ctrlKey)
                  }
                  class={`${row} aria-[current=page]:bg-selected`}
                  style={indent(props.depth)}
                >
                  <FileText size={14} class="shrink-0 text-muted" />
                  <span class="truncate">{file.name}</span>
                </button>
              </Show>
            </li>
          );
        }}
      </For>
      <For each={props.folder.plain}>
        {(file) => (
          <li>
            <button
              type="button"
              aria-current={activeFile() === file.path ? "page" : undefined}
              onClick={(event) =>
                file.kind === "csv"
                  ? void openInItsApp(props.vault, file.path)
                  : openFile(props.vault, file.path, event.metaKey || event.ctrlKey)
              }
              class={`${row} aria-[current=page]:bg-selected`}
              style={indent(props.depth)}
            >
              <Dynamic component={PLAIN_ICONS[file.kind]} size={14} class="shrink-0 text-muted" />
              <span class="truncate">{file.name}</span>
            </button>
          </li>
        )}
      </For>
    </ul>
  );
}
