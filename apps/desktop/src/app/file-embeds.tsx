import {
  type Component,
  createMemo,
  createResource,
  createRoot,
  createSignal,
  type JSX,
  onCleanup,
  Show,
} from "solid-js";
import { render } from "solid-js/web";
import { commands, type VaultTree } from "../bindings";
import { registerEmbed } from "../editor/embeds";
import { t } from "../i18n";
import { SheetFile } from "../sheet/SheetFile";
import { EmptyState } from "../ui/Feedback";
import { BaseView } from "./BaseView";
import { dataVersion, ready } from "./blocks";
import type { FileViewProps } from "./FileView";
import { type PlainKind, plainKindOf } from "./plain-files";

export interface ResolvedFile {
  vault: string;
  path: string;
}

const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * Obsidian's link resolution for `![[target]]` in the note `docId`: a file of the note's vault
 * whose path is `target` or ends with `/target`, the note's own folder first, then the shortest.
 */
export function resolveEmbed(
  trees: readonly VaultTree[],
  docId: string | null,
  target: string,
): ResolvedFile | null {
  if (!docId) return null;
  const tree = trees.find((candidate) => candidate.files.some((file) => file.id === docId));
  const note = tree?.files.find((file) => file.id === docId);
  if (!tree || !note) return null;
  const wanted = target.replace(/^\.?\//, "").toLowerCase();
  const sameFolder = [folderOf(note.path), wanted].filter(Boolean).join("/").toLowerCase();
  const matches = tree.plain_files.filter((path) => {
    const lower = path.toLowerCase();
    return lower === wanted || lower.endsWith(`/${wanted}`);
  });
  const best =
    matches.find((path) => path.toLowerCase() === sameFolder) ??
    [...matches].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  return best ? { vault: tree.vault.id, path: best } : null;
}

const VIEWS: Partial<
  Record<PlainKind, Component<FileViewProps & { embedded?: boolean; view?: string }>>
> = {
  base: BaseView,
  csv: SheetFile,
};

// One vault listing for every embed on screen, read only while at least one is mounted.
const [mountedEmbeds, setMountedEmbeds] = createSignal(0);
const [trees] = createRoot(() =>
  createResource(
    () => (mountedEmbeds() > 0 ? dataVersion() + 1 : false),
    () => commands.vaultTrees(),
  ),
);

function FileEmbed(props: { docId: string | null; target: string; view?: string }): JSX.Element {
  setMountedEmbeds((count) => count + 1);
  onCleanup(() => setMountedEmbeds((count) => count - 1));
  const resolved = createMemo(() => {
    const current = ready(trees);
    if (!current) return undefined;
    const file = resolveEmbed(current, props.docId, props.target);
    return file ? `${file.vault}\n${file.path}` : null;
  });
  return (
    <Show when={resolved() !== undefined}>
      <Show
        when={resolved()}
        keyed
        fallback={<EmptyState title={t("File not found")} message={props.target} />}
      >
        {(key) => {
          const [vault = "", path = ""] = key.split("\n");
          const View = VIEWS[plainKindOf(path) ?? "base"] ?? BaseView;
          return (
            <View
              vault={vault}
              path={path}
              view={props.view}
              paneIndex={-1}
              focused={false}
              embedded
            />
          );
        }}
      </Show>
    </Show>
  );
}

/** `View` of `![[x.base#View|alias]]`. */
const embedView = (raw: string) => raw.split("|")[0]?.split("#")[1]?.trim() || undefined;

/** Draws `![[x.base]]` and `![[x.csv]]` in notes as the file's own view. */
export function registerFileEmbeds(): () => void {
  return registerEmbed({
    matches: (target) => {
      const kind = plainKindOf(target);
      return kind !== null && kind in VIEWS;
    },
    mount: ({ target, raw, docId, dom }) => {
      dom.classList.add("orbit-file-embed");
      return render(() => <FileEmbed docId={docId} target={target} view={embedView(raw)} />, dom);
    },
  });
}
