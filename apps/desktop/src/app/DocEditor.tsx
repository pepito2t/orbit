import { Editor, Extension } from "@tiptap/core";
import { LoroDoc } from "loro-crdt";
import { createEffect, createSignal, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { commands, type DocPayload_Serialize, type MentionInput } from "../bindings";
import { editorExtensions, roundTripsExactly } from "../editor/extensions";
import { SlashCommands } from "../editor/slash";
import { notifyDataChanged } from "./blocks";
import { mentionSuggestion, renderPill } from "./mention-suggestion";
import { focusPaneElement } from "./state";

const SAVE_DELAY_MS = 600;
const CONTEXT_MAX = 200;

type SaveState = "saved" | "saving" | "error" | "reloaded";

interface DocEditorProps {
  blockId: string;
  payload: DocPayload_Serialize;
  placeholder?: string;
}

/** Each mention with the text of the paragraph it sits in, for the References panel. */
export function collectMentions(editor: Editor): MentionInput[] {
  const found = new Map<string, MentionInput>();
  editor.state.doc.descendants((node, _pos, parent) => {
    const id = node.type.name === "mention" ? (node.attrs.id as string | null) : null;
    if (id && !found.has(id)) {
      // Mentions are atoms with no text of their own: render them by their label.
      const text = parent
        ? parent.textBetween(0, parent.content.size, " ", (leaf) => String(leaf.attrs.label ?? ""))
        : "";
      const context = text.trim().slice(0, CONTEXT_MAX);
      found.set(id, { target: id, context });
    }
  });
  return [...found.values()];
}

/** Esc leaves the editor for the page title, so the keyboard shortcuts work again. */
const EscapeToTitle = Extension.create({
  name: "escapeToTitle",
  addKeyboardShortcuts() {
    return {
      Escape: () => {
        this.editor.commands.blur();
        focusPaneElement();
        return true;
      },
    };
  },
});

export function DocEditor(props: DocEditorProps): JSX.Element {
  let element: HTMLDivElement | undefined;
  let editor: Editor | null = null;
  let loroDoc: LoroDoc | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastSaved = props.payload.markdown;
  let lastTargets = "";
  /**
   * Version this editor's text comes from (vault file time, or the Orbit doc's save time).
   * Sent back on save, so a newer version written elsewhere (Obsidian, Claude) is never
   * overwritten.
   */
  let version: number | null = null;
  const [saveState, setSaveState] = createSignal<SaveState>("saved");
  const [readOnly, setReadOnly] = createSignal(false);

  /** Shows a vault note; locks it if saving would not give back exactly the same file. */
  const showVaultText = (markdown: string, modifiedMs: number | null) => {
    if (!editor) return;
    editor.commands.setContent(markdown, { contentType: "markdown", emitUpdate: false });
    const rewritten = editor.getMarkdown();
    const lossless = roundTripsExactly(markdown, rewritten);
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
      clearTimeout(timer);
      timer = setTimeout(() => void save(), SAVE_DELAY_MS);
    } else {
      lastSaved = payload.markdown;
    }
    return true;
  };

  const reloadFromDisk = async () => {
    const payload = await commands.getDoc(props.blockId);
    if (!(await absorb(payload))) showPayload(payload);
  };

  const save = async () => {
    clearTimeout(timer);
    timer = undefined;
    if (!editor) return;
    const markdown = editor.getMarkdown();
    // Opening a doc replays its content into the editor; that alone is not an edit.
    if (markdown === lastSaved || readOnly()) return;
    const mentions = collectMentions(editor);
    const snapshot = loroDoc ? Array.from(loroDoc.export({ mode: "snapshot" })) : null;
    setSaveState("saving");
    try {
      const written = await commands.saveDoc(props.blockId, snapshot, markdown, mentions, version);
      if (written !== null) version = written;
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
        await reloadFromDisk();
        return;
      }
      console.error("save_doc failed", error);
      setSaveState("error");
    }
  };

  onMount(() => {
    if (!element) return;
    const vault = props.payload.vault;
    if (!vault) {
      loroDoc = new LoroDoc();
      if (props.payload.snapshot) loroDoc.import(new Uint8Array(props.payload.snapshot));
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
        extra: [SlashCommands, EscapeToTitle],
      }),
      editorProps: { attributes: { class: "orbit-editor", "aria-label": "Contenu" } },
    });
    version = props.payload.version;
    if (vault) {
      showVaultText(props.payload.markdown, vault.modified_ms);
    } else if (!props.payload.snapshot) {
      // Imported Markdown starts from text; the Loro doc then records it.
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
      timer = setTimeout(() => void save(), SAVE_DELAY_MS);
    }
    editor.on("update", () => {
      clearTimeout(timer);
      timer = setTimeout(() => void save(), SAVE_DELAY_MS);
    });
  });

  // Text changed elsewhere (Obsidian, Claude): take it, unless there are unsaved edits here,
  // in which case the next save is refused as a conflict and reloads it then.
  createEffect(
    on(
      () => props.payload,
      (payload) => {
        const incoming = payload.vault ? payload.vault.modified_ms : payload.version;
        if (!editor || incoming === version) return;
        // Orbit docs merge: nothing typed here is lost, unsaved or not.
        if (!payload.vault && payload.snapshot && loroDoc) {
          void absorb(payload);
          return;
        }
        // Real unsaved edits here win for now; their save will be refused and reload this text.
        if (editor.getMarkdown() !== lastSaved) return;
        clearTimeout(timer);
        timer = undefined;
        showPayload(payload);
      },
      { defer: true },
    ),
  );

  onCleanup(() => {
    if (timer !== undefined) void save();
    editor?.destroy();
  });

  return (
    <div class="flex flex-col gap-1">
      <Show when={readOnly()}>
        <p
          role="note"
          class="rounded-md border border-border bg-elev-1 px-3 py-2 text-xs text-muted"
        >
          Lecture seule : cette note utilise une syntaxe (frontmatter, callout, embed, notes de bas
          de page, maths…) qu'Orbit ne sait pas encore réécrire à l'identique. Modifie-la dans
          Obsidian ; Orbit suit les changements.
        </p>
      </Show>
      <div ref={element} class="min-h-40" />
      <p aria-live="polite" class="h-4 text-right text-xs text-muted">
        <Show when={saveState() === "saving"}>Enregistrement…</Show>
        <Show when={saveState() === "error"}>
          <span class="text-danger">
            Échec de l'enregistrement : tes modifications restent ici.
          </span>
        </Show>
        <Show when={saveState() === "reloaded"}>Mis à jour depuis le fichier.</Show>
      </p>
    </div>
  );
}
