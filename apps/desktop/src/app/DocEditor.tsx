import { Editor, Extension } from "@tiptap/core";
import { LoroDoc, type VersionVector } from "loro-crdt";
import {
  createEffect,
  createMemo,
  createSignal,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { commands, type DocFile, type DocPayload_Serialize } from "../bindings";
import { editLink } from "../editor/actions";
import {
  editorExtensions,
  roundTripsExactly,
  splitFrontMatter,
  withLineEnding,
} from "../editor/extensions";
import { ATTACHMENT_PREFIX, insertFiles } from "../editor/image";
import { LivePreview } from "../editor/live-preview";
import { collectMentions } from "../editor/mention";
import { isLossy } from "../editor/render";
import { SlashCommands } from "../editor/slash";
import { EditorToolbar, SelectionBubble } from "../editor/Toolbar";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";
import { notifyDataChanged } from "./blocks";
import { type DropPoint, dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { mentionSuggestion, renderPill } from "./mention-suggestion";
import { pendingSaves } from "./pending-saves";
import { fileTitle } from "./plain-files";
import { docToWrite, focusPaneElement, setDocToWrite, showError, showToast } from "./state";

const SAVE_DELAY_MS = 600;
const MAX_FILE_BYTES = 50 * 1024 * 1024;

type SaveState = "saved" | "saving" | "error" | "reloaded";

interface DocEditorProps {
  blockId: string;
  payload: DocPayload_Serialize;
  title?: string;
  placeholder?: string;
  /** This editor just gave the doc its first CRDT: showing it again must not replace the editor. */
  onFirstSnapshot?: () => void;
}

/** Esc leaves the editor for the page title, so the keyboard shortcuts work again; ⌘K edits a link. */
const DocShortcuts = Extension.create({
  name: "docShortcuts",
  addKeyboardShortcuts() {
    return {
      Escape: () => {
        this.editor.commands.blur();
        focusPaneElement();
        return true;
      },
      "Mod-k": () => {
        editLink(this.editor);
        return true;
      },
    };
  },
});

export function DocEditor(props: DocEditorProps): JSX.Element {
  let element: HTMLDivElement | undefined;
  let editor: Editor | null = null;
  const [mounted, setMounted] = createSignal<Editor | null>(null);
  /** A vault note's front matter, kept as read: the editor only shows the body. */
  let frontMatter = "";
  let loroDoc: LoroDoc | null = null;
  /**
   * Loro version the stored snapshot already holds: saves send only the edits since. `null`
   * sends a full snapshot (no stored one yet, or it was replaced from elsewhere).
   */
  let savedLoroVersion: VersionVector | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let lastSaved = props.payload.markdown;
  let lastTargets = "";
  /**
   * Version this editor's text comes from (vault file time, or the Orbit doc's save time).
   * Sent back on save, so a newer version written elsewhere (Obsidian, Claude) is never
   * overwritten.
   */
  let version: number | null = null;
  /** Line ending of the vault file, written back as read (Windows notes keep CRLF). */
  let lineEnding = "\n";
  /** The blank text a vault note ends with, which the editor drops; `null` for Orbit docs. */
  let fileEnd: string | null = null;
  const [saveState, setSaveState] = createSignal<SaveState>("saved");
  const [readOnly, setReadOnly] = createSignal(false);
  /** Text written elsewhere while this editor holds unsaved edits: the user picks one. */
  const [conflict, setConflict] = createSignal<DocPayload_Serialize | null>(null);
  /** The doc's file was edited elsewhere with text Orbit would lose: it is not merged. */
  const lossyFileEdit = createMemo(() => {
    const edit = props.payload.file_edit;
    return edit !== null && isLossy(edit);
  });
  const keepOrbitVersion = async () => {
    try {
      await commands.keepOrbitVersion(props.blockId);
      notifyDataChanged();
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't write the file.")), "error");
    }
  };

  const versionOf = (payload: DocPayload_Serialize) =>
    payload.vault ? payload.vault.modified_ms : payload.version;

  /** Shows a vault note; locks it if saving would not give back exactly the same file. */
  const showVaultText = (markdown: string, modifiedMs: number | null) => {
    if (!editor) return;
    const [front, body] = splitFrontMatter(markdown);
    frontMatter = front;
    editor.commands.setContent(body, { contentType: "markdown", emitUpdate: false });
    const rewritten = editor.getMarkdown();
    const lossless = roundTripsExactly(body, rewritten);
    lineEnding = markdown.includes("\r\n") ? "\r\n" : "\n";
    fileEnd = body.slice(body.trimEnd().length);
    editor.setEditable(lossless, false);
    setReadOnly(!lossless);
    lastSaved = rewritten;
    version = modifiedMs;
  };

  /** Shows text an Orbit doc received from elsewhere (Claude through MCP). */
  const showOrbitText = (markdown: string, newVersion: number | null) => {
    if (!editor) return;
    editor.commands.setContent(markdown, { contentType: "markdown", emitUpdate: false });
    lastSaved = editor.getMarkdown();
    version = newVersion;
  };

  const showPayload = (payload: DocPayload_Serialize) => {
    if (payload.vault) showVaultText(payload.markdown, payload.vault.modified_ms);
    else showOrbitText(payload.markdown, payload.version);
    setSaveState("reloaded");
  };

  /**
   * A newer version of an Orbit doc (another device, through sync): merged into the open
   * CRDT, so text typed here and not yet saved stays. Returns false when it cannot be
   * merged (no snapshot: Markdown written by Claude), and the caller reloads instead.
   */
  const absorb = async (payload: DocPayload_Serialize): Promise<boolean> => {
    if (!editor || !loroDoc || payload.vault || !payload.snapshot) return false;
    loroDoc.import(new Uint8Array(payload.snapshot));
    version = payload.version;
    // Let the Loro binding redraw before reading the merged text.
    await Promise.resolve();
    setSaveState("reloaded");
    // The stored Markdown lags after a merge: save the merged text.
    if (editor.getMarkdown() !== payload.markdown) {
      lastSaved = payload.markdown;
      scheduleSave();
    } else {
      lastSaved = payload.markdown;
    }
    return true;
  };

  /**
   * Text written elsewhere (Obsidian, Claude, another device). Never drops text typed here and
   * not saved yet: it is merged, kept when only the version moved, or left for the user to pick.
   */
  const receive = async (payload: DocPayload_Serialize, retrySave: boolean) => {
    savedLoroVersion = null;
    if (!editor || (await absorb(payload))) return;
    if (editor.getMarkdown() === lastSaved) {
      clearTimeout(timer);
      timer = undefined;
      showPayload(payload);
      return;
    }
    if (roundTripsExactly(payload.markdown, frontMatter + lastSaved)) {
      // Same text, newer version (the file was touched): the edits here still apply on top.
      version = versionOf(payload);
      if (retrySave) await save(false);
      return;
    }
    setConflict(payload);
    pendingSaves.add(flushSave);
  };

  const keepMine = () => {
    const other = conflict();
    if (!other) return;
    version = versionOf(other);
    lastSaved = other.markdown;
    setConflict(null);
    void save(false);
  };

  const takeTheirs = () => {
    const other = conflict();
    if (!other) return;
    setConflict(null);
    clearTimeout(timer);
    timer = undefined;
    showPayload(other);
  };

  /** During a conflict nothing can be saved over the other version: the edits go to a new note. */
  const copyConflictingEdits = (): Promise<void> | undefined => {
    const markdown = editor?.getMarkdown();
    if (!conflict() || markdown === undefined || markdown === lastSaved) return undefined;
    lastSaved = markdown;
    return keepAsCopy(frontMatter + markdown);
  };
  const flushSave = () => {
    pendingSaves.delete(flushSave);
    return copyConflictingEdits() ?? save();
  };
  const scheduleSave = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_DELAY_MS);
    pendingSaves.add(flushSave);
  };

  // The note changed elsewhere and this editor is gone: theirs stays, ours goes to a new note.
  const keepAsCopy = async (text: string, deleted = false) => {
    const vault = props.payload.vault;
    const title = t("{title} (my edits)", {
      title: vault ? fileTitle(vault.rel_path) : (props.title ?? t("Untitled")),
    });
    try {
      const copy = await commands.createBlock("doc", title);
      await commands.saveDoc(copy.id, null, text, [], null);
      notifyDataChanged();
      const message = deleted
        ? t("This note was deleted elsewhere; your edits are in {title}.", { title })
        : t("This note changed elsewhere; your edits are in {title}.", { title });
      showToast(message, "error");
    } catch (failure) {
      showError(failure, t("Couldn't save your edits."));
    }
  };

  let deletedElsewhere = false;
  const save = async (retryOnConflict = true) => {
    clearTimeout(timer);
    timer = undefined;
    pendingSaves.delete(flushSave);
    if (!editor || conflict() || deletedElsewhere) return;
    const markdown = editor.getMarkdown();
    // Opening a doc replays its content into the editor; that alone is not an edit.
    if (markdown === lastSaved || readOnly()) return;
    const mentions = collectMentions(editor);
    const from = savedLoroVersion;
    const changes = loroDoc
      ? Array.from(
          from ? loroDoc.export({ mode: "update", from }) : loroDoc.export({ mode: "snapshot" }),
        )
      : null;
    const sentLoroVersion = loroDoc?.oplogVersion() ?? null;
    setSaveState("saving");
    try {
      const written = await commands.saveDoc(
        props.blockId,
        changes,
        withLineEnding(
          frontMatter + (fileEnd === null ? markdown : markdown.trimEnd() + fileEnd),
          lineEnding,
        ),
        mentions,
        version,
      );
      if (written !== null) version = written;
      if (changes && !from) props.onFirstSnapshot?.();
      // Unless a version from elsewhere replaced the stored snapshot while this save ran.
      if (savedLoroVersion === from) savedLoroVersion = sentLoroVersion;
      lastSaved = markdown;
      setSaveState("saved");
      const targets = mentions
        .map((mention) => mention.target)
        .sort()
        .join(",");
      if (targets !== lastTargets) {
        lastTargets = targets;
        notifyDataChanged();
      }
    } catch (error) {
      if ((error as { kind?: string }).kind === "Conflict") {
        if (disposed) {
          await keepAsCopy(frontMatter + markdown);
          return;
        }
        try {
          await receive(await commands.getDoc(props.blockId), retryOnConflict);
        } catch (reloadError) {
          console.error("get_doc failed after a conflict", reloadError);
          setSaveState("error");
        }
        return;
      }
      if ((error as { kind?: string }).kind === "NotFound") {
        // One copy only: locked first, so nothing typed afterwards is left out of it.
        deletedElsewhere = true;
        editor?.setEditable(false, false);
        const latest = editor?.getMarkdown() ?? markdown;
        lastSaved = latest;
        await keepAsCopy(frontMatter + latest, true);
        setSaveState("saved");
        return;
      }
      console.error("save_doc failed", error);
      savedLoroVersion = null;
      setSaveState("error");
      if (!disposed) pendingSaves.add(flushSave);
    }
  };

  /** Each file's data URL, asked once per open doc. */
  const fileUrls = new Map<string, Promise<string>>();
  const resolveFile = (link: string) => {
    let url = fileUrls.get(link);
    if (!url) {
      url = commands.docFileData(props.blockId, link);
      fileUrls.set(link, url);
    }
    return url;
  };

  const dropFiles = async (paths: string[], point: DropPoint) => {
    if (!editor) return;
    if (readOnly()) {
      showToast(t("This note is read-only in Orbit: add the file in Obsidian."));
      return;
    }
    let at = editor.state.selection.to;
    try {
      at = editor.view.posAtCoords({ left: point.x, top: point.y })?.pos ?? at;
    } catch {
      // No layout to measure (the drop lands at the cursor instead).
    }
    await addFiles(
      paths.map((path) => commands.attachDocFile(props.blockId, path)),
      at,
    );
  };

  /** Inserts the files once stored next to the doc; failures are reported, the others kept. */
  const addFiles = async (stored: Promise<DocFile>[], at: number) => {
    const results = await Promise.allSettled(stored);
    const files = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    if (editor && files.length > 0) {
      insertFiles(editor, files, Math.min(at, editor.state.doc.content.size));
    }
    const failed = results.find((result) => result.status === "rejected");
    if (failed)
      showToast(errorMessage(failed.reason, t("Couldn't add the file to the doc.")), "error");
  };

  /** Pasted or picked files (no path on disk): their bytes are stored next to the doc. */
  const addBlobs = (all: File[]) => {
    // Sent as a number array: refuse what Rust would refuse anyway before serializing it.
    const blobs = all.filter((blob) => blob.size <= MAX_FILE_BYTES);
    if (blobs.length < all.length) showToast(t("Files in a doc are limited to 50 MB."), "error");
    if (!editor || blobs.length === 0) return;
    const at = editor.state.selection.to;
    void addFiles(
      blobs.map(async (blob) =>
        commands.pasteDocFile(
          props.blockId,
          blob.name || `Pasted image.${blob.type.split("/")[1] ?? "png"}`,
          Array.from(new Uint8Array(await blob.arrayBuffer())),
        ),
      ),
      at,
    );
  };

  let imageInput: HTMLInputElement | undefined;

  onMount(() => {
    if (!element) return;
    const vault = props.payload.vault;
    if (!vault) {
      loroDoc = new LoroDoc();
      const history = props.payload.snapshot ?? props.payload.base_snapshot;
      if (history) loroDoc.import(new Uint8Array(history));
      if (props.payload.snapshot) savedLoroVersion = loroDoc.oplogVersion();
    }
    editor = new Editor({
      element,
      extensions: editorExtensions({
        loroDoc,
        wikiTargets: new Map(
          (vault?.wikilinks ?? []).map((link) => [link.name.toLowerCase(), link.block_id]),
        ),
        renderPill,
        mentionSuggestion: mentionSuggestion({ inVault: vault !== null, selfId: props.blockId }),
        placeholder: props.placeholder,
        resolveFile,
        extra: [SlashCommands, DocShortcuts, LivePreview],
      }),
      editorProps: {
        attributes: { class: "orbit-editor", "aria-label": t("Content") },
        handlePaste: (_view, event) => {
          const files = Array.from(event.clipboardData?.files ?? []);
          if (files.length === 0 || readOnly()) return false;
          event.preventDefault();
          addBlobs(files);
          return true;
        },
        handleDOMEvents: {
          click: (_view, event) => {
            const link = (event.target as HTMLElement | null)?.closest?.("a");
            const href = link?.getAttribute("href");
            if (!href?.startsWith(ATTACHMENT_PREFIX)) return false;
            event.preventDefault();
            commands
              .revealDocFile(props.blockId, href)
              .catch((failure: unknown) =>
                showToast(errorMessage(failure, t("This file isn't on this device.")), "error"),
              );
            return true;
          },
        },
      },
    });
    version = props.payload.version;
    if (vault) {
      showVaultText(props.payload.markdown, vault.modified_ms);
    } else if (!props.payload.snapshot) {
      // Markdown without a current snapshot (imported, or written by Claude) is recorded as an
      // edit on top of the previous history if any, so other devices merge it without duplicates.
      editor.commands.setContent(props.payload.markdown, {
        contentType: "markdown",
        emitUpdate: false,
      });
    }
    lastTargets = collectMentions(editor)
      .map((mention) => mention.target)
      .sort()
      .join(",");
    if (!vault && !props.payload.snapshot && props.payload.markdown) {
      // Imported Markdown has no Loro history yet: save once to create it.
      lastSaved = "";
      scheduleSave();
    }
    setMounted(editor);
    editor.on("update", scheduleSave);
    if (docToWrite() === props.blockId) {
      setDocToWrite(null);
      editor.commands.focus("end");
    }
  });

  createEffect(
    on(
      () => props.payload,
      (payload) => {
        if (!editor || versionOf(payload) === version) return;
        void receive(payload, false);
      },
      { defer: true },
    ),
  );

  onCleanup(() => {
    disposed = true;
    pendingSaves.delete(flushSave);
    // A save still running is left alone: a second one would conflict with it.
    if (!copyConflictingEdits() && (timer !== undefined || saveState() === "error")) void save();
    editor?.destroy();
  });

  return (
    <div data-doc-editor class="flex flex-col gap-1">
      <Show when={readOnly()}>
        <p
          role="note"
          class="rounded-tile border border-border bg-elev-1 px-3 py-2 text-meta text-muted"
        >
          {t(
            "Read-only: this note uses syntax (raw HTML, `*` bullets, multi-line footnotes…) that Orbit can't rewrite faithfully yet. Edit it in Obsidian; Orbit follows the changes.",
          )}
        </p>
      </Show>
      <Show when={lossyFileEdit()}>
        <div
          role="alert"
          class="flex flex-wrap items-center gap-2 rounded-tile border border-border bg-elev-1 px-3 py-2 text-meta"
        >
          <span class="flex-1 text-text">
            {t(
              "This doc's file was edited outside Orbit with text Orbit can't show (HTML, comments…). Finish editing it there, or replace the file with this version.",
            )}
          </span>
          <button type="button" class={smallButton} onClick={() => void keepOrbitVersion()}>
            {t("Replace the file")}
          </button>
        </div>
      </Show>
      <Show when={conflict()}>
        {(other) => (
          <div
            role="alert"
            class="flex flex-wrap items-center gap-2 rounded-tile border border-border bg-elev-1 px-3 py-2 text-meta"
          >
            <span class="flex-1 text-text">
              {other().vault
                ? t(
                    "The file changed elsewhere while you were typing. Your version isn't saved yet.",
                  )
                : t(
                    "This doc changed elsewhere while you were typing. Your version isn't saved yet.",
                  )}
            </span>
            <button type="button" class={smallButton} onClick={keepMine}>
              {t("Keep my version")}
            </button>
            <button type="button" class={smallButton} onClick={takeTheirs}>
              {other().vault ? t("Take the file's version") : t("Take the other version")}
            </button>
          </div>
        )}
      </Show>
      <Show when={!readOnly() && mounted()}>
        {(current) => (
          <>
            <EditorToolbar editor={current()} onImage={() => imageInput?.click()} />
            <SelectionBubble editor={current()} />
          </>
        )}
      </Show>
      <input
        ref={imageInput}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          addBlobs(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      <div
        ref={(node) => {
          element = node;
          dropZone(node, (paths, point) => void dropFiles(paths, point));
        }}
        class="min-h-40 rounded-md"
        classList={{ "ring-2 ring-accent": dropHover() !== null && dropHover() === element }}
      />
      <p aria-live="polite" class="h-4 text-right text-meta text-muted">
        <Show when={saveState() === "saving"}>{t("Saving…")}</Show>
        <Show when={saveState() === "error"}>
          <span class="text-danger">{t("Couldn't save: your changes stay here.")}</span>
        </Show>
        <Show when={saveState() === "reloaded"}>{t("Updated from the file.")}</Show>
      </p>
    </div>
  );
}
