import { computePosition, flip, offset, shift } from "@floating-ui/dom";
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import Baseline from "lucide-solid/icons/baseline";
import BetweenHorizontalEnd from "lucide-solid/icons/between-horizontal-end";
import BetweenHorizontalStart from "lucide-solid/icons/between-horizontal-start";
import BetweenVerticalEnd from "lucide-solid/icons/between-vertical-end";
import BetweenVerticalStart from "lucide-solid/icons/between-vertical-start";
import ChevronDown from "lucide-solid/icons/chevron-down";
import Image from "lucide-solid/icons/image";
import PanelTop from "lucide-solid/icons/panel-top";
import Plus from "lucide-solid/icons/plus";
import Table2 from "lucide-solid/icons/table-2";
import AlignCenter from "lucide-solid/icons/text-align-center";
import AlignRight from "lucide-solid/icons/text-align-end";
import AlignLeft from "lucide-solid/icons/text-align-start";
import Trash2 from "lucide-solid/icons/trash";
import { createEffect, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { Dynamic, Portal } from "solid-js/web";
import { t } from "../i18n";
import { platformLabel } from "../keymap/keymap";
import { iconButton, menuContent, menuItem } from "../ui/inputs";
import {
  BLOCK_ACTIONS,
  type EditorAction,
  type Icon,
  INSERT_ACTIONS,
  MARK_ACTIONS,
  TEXT_STYLES,
} from "./actions";
import { CODE_LANGUAGES } from "./extensions";
import { colorValue, TEXT_COLORS } from "./marks";

/** Re-reads the editor's state on every transaction (active marks, the block under the cursor). */
function useEditorState(editor: Editor) {
  const [version, setVersion] = createSignal(0);
  const bump = () => setVersion((n) => n + 1);
  editor.on("transaction", bump);
  onCleanup(() => editor.off("transaction", bump));
  return <T,>(read: (editor: Editor) => T): T => {
    version();
    return read(editor);
  };
}

const toolButton = `${iconButton} size-7 aria-pressed:bg-selected aria-pressed:text-text`;
const Divider = () => <span aria-hidden="true" class="mx-1 h-4 w-px shrink-0 bg-border" />;

const tooltip = (action: EditorAction) =>
  action.shortcut ? `${t(action.label)} (${platformLabel(action.shortcut)})` : t(action.label);

function ActionButton(props: {
  action: EditorAction;
  editor: Editor;
  read: ReturnType<typeof useEditorState>;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={t(props.action.label)}
      title={tooltip(props.action)}
      aria-pressed={props.action.active ? props.read(props.action.active) : undefined}
      // Keeps the editor's selection: a toolbar click must not blur it first.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => props.action.run(props.editor)}
      class={toolButton}
    >
      <Dynamic component={props.action.icon} size={15} />
    </button>
  );
}

function ColorMenu(props: { editor: Editor }): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        aria-label={t("Text colour")}
        title={t("Text colour")}
        onMouseDown={(event: MouseEvent) => event.preventDefault()}
        class={`${toolButton} aria-expanded:bg-hover`}
      >
        <Baseline size={15} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContent}>
          <DropdownMenu.Item
            class={menuItem}
            onSelect={() => props.editor.chain().focus().unsetTextColor().run()}
          >
            <span class="size-3.5 rounded-full border border-border-strong" />
            {t("Default colour")}
          </DropdownMenu.Item>
          <For each={TEXT_COLORS}>
            {(name) => (
              <DropdownMenu.Item
                class={menuItem}
                onSelect={() => props.editor.chain().focus().setTextColor(colorValue(name)).run()}
              >
                <span class="size-3.5 rounded-full" style={{ background: colorValue(name) }} />
                <span style={{ color: colorValue(name) }}>{t(colorLabel(name))}</span>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

const colorLabel = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

function TextStyleMenu(props: {
  editor: Editor;
  read: ReturnType<typeof useEditorState>;
}): JSX.Element {
  const current = () =>
    props.read((editor) => TEXT_STYLES.find((style) => style.active?.(editor))) ?? TEXT_STYLES[0];
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        aria-label={t("Text style")}
        title={t("Text style")}
        onMouseDown={(event: MouseEvent) => event.preventDefault()}
        class="inline-flex h-7 w-28 shrink-0 items-center gap-1.5 rounded-key px-2 text-row text-text hover:bg-hover aria-expanded:bg-hover"
      >
        <span class="flex-1 truncate text-left">{t(current()?.label ?? "Text")}</span>
        <ChevronDown size={13} class="text-muted" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContent}>
          <For each={TEXT_STYLES}>
            {(style) => (
              <DropdownMenu.Item class={menuItem} onSelect={() => style.run(props.editor)}>
                <Dynamic component={style.icon} size={14} class="text-muted" />
                <span class="flex-1">{t(style.label)}</span>
                <span class="font-mono text-meta text-muted">
                  {style.shortcut && platformLabel(style.shortcut)}
                </span>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

interface TableItem {
  label: string;
  icon: Icon;
  run: (editor: Editor) => boolean;
}

const chain = (editor: Editor) => editor.chain().focus();
const align = (value: "left" | "center" | "right") => (editor: Editor) =>
  chain(editor).setCellAttribute("align", value).run();

const TABLE_GROUPS: TableItem[][] = [
  [
    {
      label: "Add row above",
      icon: BetweenHorizontalStart,
      run: (e) => chain(e).addRowBefore().run(),
    },
    {
      label: "Add row below",
      icon: BetweenHorizontalEnd,
      run: (e) => chain(e).addRowAfter().run(),
    },
    { label: "Delete row", icon: Trash2, run: (e) => chain(e).deleteRow().run() },
  ],
  [
    {
      label: "Add column left",
      icon: BetweenVerticalStart,
      run: (e) => chain(e).addColumnBefore().run(),
    },
    {
      label: "Add column right",
      icon: BetweenVerticalEnd,
      run: (e) => chain(e).addColumnAfter().run(),
    },
    { label: "Delete column", icon: Trash2, run: (e) => chain(e).deleteColumn().run() },
  ],
  [
    { label: "Align left", icon: AlignLeft, run: align("left") },
    { label: "Align centre", icon: AlignCenter, run: align("center") },
    { label: "Align right", icon: AlignRight, run: align("right") },
  ],
  [
    { label: "Header row", icon: PanelTop, run: (e) => chain(e).toggleHeaderRow().run() },
    { label: "Delete table", icon: Trash2, run: (e) => chain(e).deleteTable().run() },
  ],
];

function TableMenu(props: { editor: Editor }): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        aria-label={t("Table")}
        title={t("Table")}
        onMouseDown={(event: MouseEvent) => event.preventDefault()}
        class="inline-flex h-7 shrink-0 items-center gap-1 rounded-key px-2 text-row text-text hover:bg-hover aria-expanded:bg-hover"
      >
        <Table2 size={15} class="text-muted" />
        {t("Table")}
        <ChevronDown size={13} class="text-muted" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContent}>
          <For each={TABLE_GROUPS}>
            {(group, index) => (
              <>
                <Show when={index() > 0}>
                  <DropdownMenu.Separator class="my-1 border-border" />
                </Show>
                <For each={group}>
                  {(item) => (
                    <DropdownMenu.Item class={menuItem} onSelect={() => item.run(props.editor)}>
                      <Dynamic component={item.icon} size={14} class="text-muted" />
                      {t(item.label)}
                    </DropdownMenu.Item>
                  )}
                </For>
              </>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

function CodeLanguageMenu(props: {
  editor: Editor;
  read: ReturnType<typeof useEditorState>;
}): JSX.Element {
  const language = () =>
    props.read((editor) => editor.getAttributes("codeBlock").language as string | null);
  const set = (value: string | null) =>
    props.editor.chain().focus().updateAttributes("codeBlock", { language: value }).run();
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        aria-label={t("Code language")}
        title={t("Code language")}
        onMouseDown={(event: MouseEvent) => event.preventDefault()}
        class="inline-flex h-7 shrink-0 items-center gap-1 rounded-key px-2 font-mono text-meta text-text hover:bg-hover aria-expanded:bg-hover"
      >
        {language() ?? t("Plain text")}
        <ChevronDown size={13} class="text-muted" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={`${menuContent} max-h-80 overflow-y-auto`}>
          <DropdownMenu.Item class={menuItem} onSelect={() => set(null)}>
            {t("Plain text")}
          </DropdownMenu.Item>
          <For each={CODE_LANGUAGES}>
            {(name) => (
              <DropdownMenu.Item class={`${menuItem} font-mono`} onSelect={() => set(name)}>
                {name}
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

function InsertMenu(props: { editor: Editor; onImage?: () => void }): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        aria-label={t("Insert")}
        title={t("Insert")}
        onMouseDown={(event: MouseEvent) => event.preventDefault()}
        class="inline-flex h-7 shrink-0 items-center gap-1 rounded-key px-2 text-row text-text hover:bg-hover aria-expanded:bg-hover"
      >
        <Plus size={15} class="text-muted" />
        {t("Insert")}
        <ChevronDown size={13} class="text-muted" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContent}>
          <For each={INSERT_ACTIONS}>
            {(action) => (
              <DropdownMenu.Item class={menuItem} onSelect={() => action.run(props.editor)}>
                <Dynamic component={action.icon} size={14} class="text-muted" />
                {t(action.label)}
              </DropdownMenu.Item>
            )}
          </For>
          <Show when={props.onImage}>
            {(onImage) => (
              <DropdownMenu.Item class={menuItem} onSelect={() => onImage()()}>
                <Image size={14} class="text-muted" />
                {t("Image…")}
              </DropdownMenu.Item>
            )}
          </Show>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

/** Every formatting action as a button, above the doc. */
export function EditorToolbar(props: { editor: Editor; onImage?: () => void }): JSX.Element {
  const read = useEditorState(props.editor);
  const group = (actions: EditorAction[]) => (
    <For each={actions}>
      {(action) => <ActionButton action={action} editor={props.editor} read={read} />}
    </For>
  );
  return (
    <div
      role="toolbar"
      aria-label={t("Formatting")}
      class="sticky top-0 z-10 -mx-1 flex flex-wrap items-center gap-0.5 border-b border-border bg-bg px-1 py-1"
    >
      <TextStyleMenu editor={props.editor} read={read} />
      <Divider />
      {group(MARK_ACTIONS)}
      <ColorMenu editor={props.editor} />
      <Divider />
      {group(BLOCK_ACTIONS)}
      <Divider />
      <InsertMenu editor={props.editor} onImage={props.onImage} />
      <Show when={read((editor) => editor.isActive("codeBlock"))}>
        <Divider />
        <CodeLanguageMenu editor={props.editor} read={read} />
      </Show>
      <Show when={read((editor) => editor.isActive("table"))}>
        <Divider />
        <TableMenu editor={props.editor} />
      </Show>
    </div>
  );
}

/** The inline formats, floating over a text selection. */
export function SelectionBubble(props: { editor: Editor }): JSX.Element {
  const read = useEditorState(props.editor);
  const [focused, setFocused] = createSignal(props.editor.isFocused);
  const onFocus = () => setFocused(true);
  const onBlur = ({ event }: { event: FocusEvent }) => {
    const next = event.relatedTarget;
    // Focus moving to the bubble or its colour menu keeps it open.
    const inside =
      next instanceof Element && (bubble()?.contains(next) || next.closest('[role="menu"]'));
    if (!inside) setFocused(false);
  };
  props.editor.on("focus", onFocus);
  props.editor.on("blur", onBlur);
  onCleanup(() => {
    props.editor.off("focus", onFocus);
    props.editor.off("blur", onBlur);
  });
  const [bubble, setBubble] = createSignal<HTMLDivElement>();

  const visible = () =>
    focused() &&
    read((editor) => {
      const { selection } = editor.state;
      return (
        editor.isEditable &&
        !selection.empty &&
        selection instanceof TextSelection &&
        !editor.isActive("codeBlock")
      );
    });

  const place = (element: HTMLDivElement) => {
    const { from, to } = props.editor.state.selection;
    const start = props.editor.view.coordsAtPos(from);
    const end = props.editor.view.coordsAtPos(to);
    const rect = new DOMRect(
      Math.min(start.left, end.left),
      start.top,
      Math.abs(end.right - start.left) || 1,
      end.bottom - start.top,
    );
    // The doc's sticky toolbar counts as the top edge: the bubble flips below rather than cover it.
    const toolbar = props.editor.view.dom
      .closest("[data-doc-editor]")
      ?.querySelector('[role="toolbar"]')
      ?.getBoundingClientRect();
    const top = Math.max(8, (toolbar?.bottom ?? 0) + 4);
    computePosition({ getBoundingClientRect: () => rect }, element, {
      placement: "top",
      middleware: [
        offset(8),
        flip({ padding: { top } }),
        shift({ padding: { top, left: 8, right: 8 } }),
      ],
    })
      .then(({ x, y }) => {
        element.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      })
      .catch((error: unknown) => console.warn("bubble placement failed", error));
  };

  createEffect(() => {
    const element = bubble();
    if (element && visible()) place(element);
  });

  return (
    <Show when={visible()}>
      <Portal>
        <div
          ref={setBubble}
          role="toolbar"
          aria-label={t("Selection formatting")}
          class="fixed top-0 left-0 z-50 flex items-center gap-0.5 rounded-tile border border-border bg-elev-2 p-0.5 shadow-menu"
        >
          <For each={MARK_ACTIONS}>
            {(action) => <ActionButton action={action} editor={props.editor} read={read} />}
          </For>
          <ColorMenu editor={props.editor} />
        </div>
      </Portal>
    </Show>
  );
}
