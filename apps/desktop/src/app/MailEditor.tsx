import { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import Link from "lucide-solid/icons/link";
import { createEffect, createSignal, For, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { ActionButton, useEditorState } from "../editor/ActionButton";
import { BLOCK_ACTIONS, type EditorAction, MARK_ACTIONS } from "../editor/actions";
import { mailEditorProps, mailExtensions } from "../editor/mail-editor";
import { t } from "../i18n";
import { NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { editableHtml } from "./mail-body";

/** The message as the editor holds it. */
export interface EditedBody {
  doc: Node;
  html: () => string;
  /** Differs from what the composer filled in. */
  changed: boolean;
}

const named = (actions: EditorAction[], ...labels: string[]) =>
  labels.flatMap((label) => actions.find((action) => action.label === label) ?? []);
const MARKS = named(MARK_ACTIONS, "Bold", "Italic", "Underline", "Inline code");
const BLOCKS = named(BLOCK_ACTIONS, "Bullet list", "Numbered list", "Quote");

/** `example.com` and `ana@x.ch` are completed; an address with a scheme is kept. */
export function linkAddress(typed: string): string {
  const address = typed.trim();
  if (!address || /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(address)) return address;
  return /^[^\s/@]+@[^\s/@]+$/.test(address) ? `mailto:${address}` : `https://${address}`;
}

function setLink(editor: Editor, address: string): void {
  const href = linkAddress(address);
  const chain = editor.chain().focus().extendMarkRange("link");
  if (!href) chain.unsetLink().run();
  else if (editor.state.selection.empty && !editor.isActive("link")) {
    const marks = [{ type: "link", attrs: { href } }];
    chain.insertContent({ type: "text", text: address.trim(), marks }).run();
  } else chain.setLink({ href }).run();
}

/** The message of a mail, with a small formatting bar under it. */
export function MailEditor(props: {
  /** Fills the editor; a new value replaces what it holds. */
  html: string;
  autofocus: boolean;
  /** Called with each change, and with null once the editor is gone. */
  onEdit: (body: EditedBody | null) => void;
  onError: (failure: unknown) => void;
}): JSX.Element {
  const [linking, setLinking] = createSignal(false);
  const element = document.createElement("div");
  element.className = "flex min-h-0 flex-1 flex-col";
  const editor: Editor = new Editor({
    element,
    extensions: mailExtensions(() => setLinking(true)),
    editorProps: {
      ...mailEditorProps(() => editor, props.onError),
      attributes: {
        role: "textbox",
        "aria-label": t("Message"),
        "aria-multiline": "true",
        class: "orbit-editor mail-editor min-h-full",
        ...(props.autofocus ? { "data-autofocus": "" } : {}),
      },
    },
    onUpdate: () => report(),
  });
  let opening = editor.state.doc;
  const report = () => {
    const { doc } = editor.state;
    props.onEdit({ doc, html: () => editor.getHTML(), changed: !doc.eq(opening) });
  };
  onCleanup(() => {
    editor.destroy();
    props.onEdit(null);
  });

  createEffect(
    on(
      () => props.html,
      (html) => {
        editor
          .chain()
          .setMeta("addToHistory", false)
          .setContent(editableHtml(html), {
            emitUpdate: false,
            parseOptions: { preserveWhitespace: false },
          })
          // Replies open with the cursor above the signature and the quote, not after them.
          .command(({ tr }) => {
            tr.setSelection(Selection.atStart(tr.doc));
            return true;
          })
          .run();
        opening = editor.state.doc;
        report();
      },
    ),
  );
  onMount(() => {
    if (props.autofocus) editor.commands.focus("start", { scrollIntoView: false });
  });

  const read = useEditorState(editor);

  const LinkField = () => {
    let field: HTMLInputElement | undefined;
    onMount(() => field?.focus());
    const apply = () => {
      setLinking(false);
      setLink(editor, field?.value ?? "");
    };
    return (
      <>
        <input
          {...NO_TEXT_ASSIST}
          ref={(input) => {
            field = input;
            input.addEventListener("keydown", (event) => {
              if (event.key !== "Enter" && event.key !== "Escape") return;
              // Neither sends the mail nor closes the composer: a native listener stops it first.
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "Enter") apply();
              else {
                setLinking(false);
                editor.commands.focus();
              }
            });
          }}
          aria-label={t("Link URL")}
          placeholder="https://"
          value={String(editor.getAttributes("link").href ?? "")}
          class="h-7 min-w-0 flex-1 bg-transparent px-1 text-text outline-none placeholder:text-muted"
        />
        <button type="button" onClick={apply} class={smallButton}>
          {t("Apply")}
        </button>
      </>
    );
  };

  return (
    <div class="mt-1 flex min-h-24 flex-1 flex-col rounded-card border border-border bg-elev-2 focus-within:border-accent">
      {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a click under the text goes to its end; the keyboard reaches the textbox itself */}
      <div
        class="min-h-0 flex-1 overflow-y-auto p-3"
        onClick={(event) => {
          if (event.target === event.currentTarget) editor.commands.focus("end");
        }}
      >
        {element}
      </div>
      <div
        role="toolbar"
        aria-label={t("Formatting")}
        class="flex h-9 shrink-0 items-center gap-0.5 px-1.5"
      >
        <Show when={!linking()} fallback={<LinkField />}>
          <For each={MARKS}>
            {(action) => <ActionButton action={action} editor={editor} read={read} />}
          </For>
          <ActionButton
            action={{
              label: "Link",
              icon: Link,
              shortcut: "⌘K",
              run: () => setLinking(true),
              active: (e) => e.isActive("link"),
            }}
            editor={editor}
            read={read}
          />
          <For each={BLOCKS}>
            {(action) => <ActionButton action={action} editor={editor} read={read} />}
          </For>
        </Show>
      </div>
    </div>
  );
}
