import Plus from "lucide-solid/icons/plus";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Show,
} from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { closeOnEscape, DetailPane } from "../ui/DetailPane";
import { smallButton } from "../ui/inputs";
import { KeyHints } from "../ui/KeyHints";
import { List } from "../ui/List";
import { reportSelection } from "./agents";
import { type Block, dataVersion, displayTitle, KIND_META, loadState, ready } from "./blocks";
import type { ModuleId } from "./layout";
import { personName } from "./mail";
import { moduleMeta } from "./modules";
import { focusPaneIfIdle, setCreateKind } from "./state";
import { RowIcon } from "./tasks";
import { relativeTime, timeGroup } from "./time-groups";

const LIST_LIMIT = 10_000;

interface ModuleViewProps {
  module: ModuleId;
  paneIndex: number;
  focused: boolean;
  onOpen: (block: Block, inNewPane: boolean) => void;
}

export function ModuleView(props: ModuleViewProps): JSX.Element {
  const meta = () => moduleMeta(props.module);
  const [blocks, { refetch: refetchBlocks }] = createResource(
    () => ({ kind: meta().kind, version: dataVersion(), mail: props.module === "mail" }),
    async ({ kind, mail }) => (mail ? [] : commands.listBlocks(kind, LIST_LIMIT)),
  );
  const items = () => ready(blocks) ?? [];
  // Track the selection by id so it stays on the same block when the list reloads.
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const selected = createMemo(() => {
    const index = items().findIndex((block) => block.id === selectedId());
    return index === -1 ? 0 : index;
  });
  const selectedBlock = () => items()[selected()];
  const [shown, setShown] = createSignal(false);
  reportSelection(
    () => props.focused,
    () => {
      const block = selectedBlock();
      return block ? { id: block.id, title: displayTitle(block), kind: block.kind } : null;
    },
  );

  createEffect(() => {
    if (blocks.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc bubbles up from the list and the pane
    <div
      data-detail-root
      class="flex h-full min-h-0"
      onKeyDown={(event) => closeOnEscape(event, shown(), () => setShown(false))}
    >
      <section
        aria-label={meta().label}
        class="flex min-w-72 flex-1 flex-col"
        classList={{ "border-r border-border": shown() }}
      >
        <List
          items={items()}
          {...loadState(blocks, refetchBlocks)}
          label={meta().label}
          selectedIndex={selected()}
          onSelect={(index) => setSelectedId(items()[index]?.id ?? null)}
          onRowClick={() => setShown(true)}
          onOpen={(index, inNewPane) => {
            const block = items()[index];
            if (!block) return;
            if (inNewPane || shown()) props.onOpen(block, inNewPane);
            else setShown(true);
          }}
          sectionOf={(block) => timeGroup(new Date(block.updated_at))}
          empty={
            <Show when={blocks.state === "ready"}>
              <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                <p>{meta().emptyHint}</p>
                <Show when={meta().creates}>
                  {(kind) => (
                    <button
                      type="button"
                      title={`${t("New")} (c)`}
                      onClick={() => setCreateKind(kind())}
                      class={smallButton}
                    >
                      <Plus size={12} /> {t("New")}
                    </button>
                  )}
                </Show>
              </div>
            </Show>
          }
          renderRow={(block) => (
            <div class="flex w-full min-w-0 items-center gap-2.5">
              <RowIcon id={block.id} kind={block.kind} />
              <span class="truncate">{displayTitle(block)}</span>
              <span class="ml-auto shrink-0 text-xs text-muted">
                {relativeTime(new Date(block.updated_at))}
              </span>
            </div>
          )}
        />
      </section>
      <Show when={shown() && selectedBlock()}>
        {(block) => (
          <DetailPane
            widthKey="detail-module"
            label={t("Preview")}
            title={t(KIND_META[block().kind].label)}
            onClose={() => setShown(false)}
          >
            <BlockPreview
              block={block()}
              onOpen={(inNewPane) => props.onOpen(block(), inNewPane)}
            />
          </DetailPane>
        )}
      </Show>
    </div>
  );
}

const PREVIEW_LINES = 15;

/** The first lines of Markdown or mail text as plain lines: no markup, no blank lines. */
export function previewLines(text: string, max = PREVIEW_LINES): string[] {
  return text
    .split("\n")
    .filter((line) => !/^\s*(`{3}|~{3}|-{3,}\s*$|\*{3,}\s*$)/.test(line))
    .map((line) =>
      line
        .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+)/, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/(\*\*|__|`)/g, "")
        .trim(),
    )
    .filter((line) => line !== "")
    .slice(0, max)
    .map((line) => (line.length > 200 ? `${line.slice(0, 200)}…` : line));
}

interface PreviewPart {
  label?: string;
  lines: string[];
}

async function loadPreview(block: Block): Promise<PreviewPart[]> {
  if (block.kind === "doc" || block.kind === "task") {
    return [{ lines: previewLines((await commands.getDoc(block.id)).markdown) }];
  }
  if (block.kind === "mail_thread") {
    const last = (await commands.mailThread(block.id)).at(-1);
    if (!last) return [];
    return [
      { label: last.outgoing ? t("Me") : personName(last.from), lines: previewLines(last.body, 8) },
    ];
  }
  if (block.kind === "code_session") {
    const items = (await commands.codeSession(block.id)).items;
    const asked = items.map((item) => item.type).lastIndexOf("user");
    const prompt = items[asked];
    const answer = items
      .slice(asked + 1)
      .filter((item) => item.type === "text")
      .at(-1);
    return [
      ...(prompt?.type === "user"
        ? [{ label: t("You"), lines: previewLines(prompt.text, 4) }]
        : []),
      ...(answer?.type === "text"
        ? [{ label: t("Agent"), lines: previewLines(answer.text, 10) }]
        : []),
    ];
  }
  if (block.kind === "agent_chat") {
    const entries = (await commands.agentChat(block.id)).entries;
    const asked = entries.map((entry) => entry.role).lastIndexOf("user");
    if (asked === -1) return [];
    const answer = entries
      .slice(asked + 1)
      .filter((entry) => entry.role === "assistant")
      .at(-1);
    return [
      { label: t("You"), lines: previewLines(entries[asked]?.text ?? "", 4) },
      ...(answer ? [{ label: t("Agent"), lines: previewLines(answer.text, 10) }] : []),
    ];
  }
  return [];
}

/** With `onOpen`, Open buttons; without (Home), the shortcuts only. */
export function BlockPreview(props: {
  block: Block;
  onOpen?: (inNewPane: boolean) => void;
}): JSX.Element {
  const [content] = createResource(
    () => ({ block: props.block, version: dataVersion() }),
    ({ block }) => loadPreview(block),
  );
  return (
    <div class="group/hints relative flex min-h-0 w-full flex-col gap-4 p-8">
      <h2 class="text-xl font-semibold tracking-tight">{displayTitle(props.block)}</h2>
      <p class="text-xs text-muted">
        {t("Edited {time}", { time: relativeTime(new Date(props.block.updated_at)) })}
      </p>
      <div class="flex min-h-0 flex-col gap-3 overflow-hidden">
        <For each={ready(content)}>
          {(part) => (
            <section class="flex flex-col gap-1.5">
              <Show when={part.label}>
                <h3 class="text-xs font-medium text-muted">{part.label}</h3>
              </Show>
              <For each={part.lines}>{(line) => <p class="leading-relaxed">{line}</p>}</For>
            </section>
          )}
        </For>
      </div>
      <Show
        when={props.onOpen}
        fallback={
          <KeyHints
            hints={[
              { keys: ["enter"], label: t("Open") },
              { keys: ["shift+enter"], label: t("In a new split") },
            ]}
          />
        }
      >
        {(open) => (
          <p class="flex items-center gap-2">
            <button
              type="button"
              title={`${t("Open")} (↵)`}
              onClick={() => open()(false)}
              class={smallButton}
            >
              {t("Open")}
            </button>
            <button
              type="button"
              title={`${t("In a new split")} (⇧↵)`}
              onClick={() => open()(true)}
              class={smallButton}
            >
              {t("In a new split")}
            </button>
          </p>
        )}
      </Show>
    </div>
  );
}
