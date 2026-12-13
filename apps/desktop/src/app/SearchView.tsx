import CalendarDays from "lucide-solid/icons/calendar-days";
import MessageCircle from "lucide-solid/icons/message-circle";
import Send from "lucide-solid/icons/send";
import {
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  Show,
  Switch,
} from "solid-js";
import {
  type BlockKind,
  commands,
  type SearchResult,
  type SearchSource,
  type SearchTarget,
} from "../bindings";
import { t } from "../i18n";
import { NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { dataVersion, displayTitle, KIND_META, loadState, ready } from "./blocks";
import { eventDay, pickDay } from "./calendar";
import { back, navigate } from "./layout";
import { openBlock, showError, updateLayout } from "./state";
import { RowIcon } from "./tasks";
import { openTelegramChat } from "./telegram";
import { openWhatsAppChat } from "./whatsapp";

const RESULT_LIMIT = 50;
// Mail is indexed per thread.
const KIND_FILTERS: BlockKind[] = [
  "doc",
  "task",
  "mail_thread",
  "issue",
  "pull_request",
  "person",
  "agent_chat",
];
const SOURCE_FILTERS: { source: SearchSource; label: () => string }[] = [
  { source: "event", label: () => t("Event") },
  { source: "whatsapp", label: () => "WhatsApp" },
  { source: "telegram", label: () => "Telegram" },
];

const chip =
  "h-6 rounded-full border border-border px-2 text-xs text-muted hover:text-text aria-pressed:border-accent aria-pressed:text-text";

interface SearchViewProps {
  paneIndex: number;
}

async function openEvent(id: string): Promise<void> {
  try {
    const event = await commands.calendarEvent(id);
    if (event) pickDay(eventDay(event));
    updateLayout((current) => navigate(current, { type: "module", module: "calendar" }));
  } catch (failure) {
    showError(failure, t("Couldn't open the event."));
  }
}

/** Shows what a result is about: its block, its event's day or its chat. */
function openResult(target: SearchTarget, inNewPane: boolean, paneIndex: number): void {
  if (target.type === "block") openBlock(target.id, inNewPane, paneIndex);
  else if (target.type === "event") void openEvent(target.id);
  else if (target.type === "whatsapp") openWhatsAppChat(target.chat);
  else if (target.chat !== null) openTelegramChat(target.chat);
}

function ResultIcon(props: { target: SearchTarget; size?: number }): JSX.Element {
  const icon = "shrink-0 text-muted";
  return (
    <Switch>
      <Match when={props.target.type === "block" ? props.target : undefined}>
        {(block) => <RowIcon id={block().id} kind={block().kind} size={props.size} />}
      </Match>
      <Match when={props.target.type === "event"}>
        <CalendarDays size={props.size ?? 15} class={icon} aria-hidden="true" />
      </Match>
      <Match when={props.target.type === "whatsapp"}>
        <MessageCircle size={props.size ?? 15} class={icon} aria-hidden="true" />
      </Match>
      <Match when={props.target.type === "telegram"}>
        <Send size={props.size ?? 15} class={icon} aria-hidden="true" />
      </Match>
    </Switch>
  );
}

function targetLabel(target: SearchTarget): string {
  if (target.type === "block") return KIND_META[target.kind].label;
  return SOURCE_FILTERS.find((filter) => filter.source === target.type)?.label() ?? "";
}

/** Snippet with its matches marked, built from text nodes (never from HTML). */
const resultTitle = (result: SearchResult): string =>
  displayTitle({
    title: result.title,
    kind: result.target.type === "block" ? result.target.kind : undefined,
  });

export function Highlighted(props: { result: SearchResult }): JSX.Element {
  const parts = () => {
    const pieces: { text: string; match: boolean }[] = [];
    let at = 0;
    for (const { start, end } of props.result.highlights) {
      if (start > at) pieces.push({ text: props.result.snippet.slice(at, start), match: false });
      pieces.push({ text: props.result.snippet.slice(start, end), match: true });
      at = end;
    }
    pieces.push({ text: props.result.snippet.slice(at), match: false });
    return pieces.filter((piece) => piece.text);
  };
  return (
    <For each={parts()}>
      {(piece) =>
        piece.match ? (
          <mark class="rounded-sm bg-accent/25 px-0.5 text-text">{piece.text}</mark>
        ) : (
          piece.text
        )
      }
    </For>
  );
}

export function SearchView(props: SearchViewProps): JSX.Element {
  let input: HTMLInputElement | undefined;
  let results: HTMLDivElement | undefined;
  const [query, setQuery] = createSignal("");
  const [kinds, setKinds] = createSignal<BlockKind[]>([]);
  const [sources, setSources] = createSignal<SearchSource[]>([]);
  const [tags, setTags] = createSignal<string[]>([]);
  const [allTags, setAllTags] = createSignal(false);
  const [selected, setSelected] = createSignal(0);
  const [preview, setPreview] = createSignal(false);

  const [found, { refetch: refetchFound }] = createResource(
    () => ({
      text: query(),
      kinds: kinds(),
      sources: sources(),
      tags: tags(),
      all: allTags(),
      version: dataVersion(),
    }),
    ({ text, kinds, sources, tags, all }) =>
      text.trim()
        ? commands.search(text, { kinds, sources, tags, all_tags: all }, RESULT_LIMIT)
        : Promise.resolve([]),
  );
  const [allTagNames] = createResource(dataVersion, async () =>
    (await commands.listTags()).map((tag) => tag.name),
  );
  const items = () => ready(found) ?? [];
  const current = createMemo(() => items()[Math.min(selected(), items().length - 1)]);

  const toggle = <T,>(list: T[], value: T) =>
    list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];

  const onResultsKey = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === "l") {
      event.preventDefault();
      setPreview(true);
    } else if (event.key === "h") {
      event.preventDefault();
      setPreview(false);
    } else if (event.key === "/") {
      event.preventDefault();
      input?.focus();
      input?.select();
    }
  };

  return (
    <div class="flex h-full min-h-0 flex-col">
      <div class="flex flex-col gap-2 border-b border-border p-3">
        <input
          {...NO_TEXT_ASSIST}
          ref={input}
          data-autofocus
          aria-label={t("Search")}
          placeholder={t("Search docs, mail, messages, events… “quotes” for an exact phrase")}
          value={query()}
          onInput={(event) => {
            setQuery(event.currentTarget.value);
            setSelected(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && items().length > 0) {
              event.preventDefault();
              results?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
            } else if (event.key === "Enter") {
              const first = current();
              if (first) openResult(first.target, event.shiftKey, props.paneIndex);
            } else if (event.key === "Escape") {
              // Always a way out of the field: results, then clear, then back where you were.
              event.preventDefault();
              if (items().length > 0) {
                results?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
              } else if (query()) {
                setQuery("");
              } else {
                updateLayout(back);
              }
            }
          }}
          class="h-9 rounded-md border border-border bg-elev-1 px-3 text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <div class="flex flex-wrap items-center gap-1.5">
          <For each={KIND_FILTERS}>
            {(kind) => (
              <button
                type="button"
                aria-pressed={kinds().includes(kind)}
                onClick={() => setKinds(toggle(kinds(), kind))}
                class={chip}
              >
                {KIND_META[kind].label}
              </button>
            )}
          </For>
          <For each={SOURCE_FILTERS}>
            {(filter) => (
              <button
                type="button"
                aria-pressed={sources().includes(filter.source)}
                onClick={() => setSources(toggle(sources(), filter.source))}
                class={chip}
              >
                {filter.label()}
              </button>
            )}
          </For>
          <Show when={(ready(allTagNames) ?? []).length > 0}>
            <span class="mx-1 h-4 w-px bg-border" />
            <For each={ready(allTagNames)}>
              {(name) => (
                <button
                  type="button"
                  aria-pressed={tags().includes(name)}
                  onClick={() => setTags(toggle(tags(), name))}
                  class={chip}
                >
                  #{name}
                </button>
              )}
            </For>
            <Show when={tags().length > 1}>
              <button
                type="button"
                onClick={() => setAllTags(!allTags())}
                class="h-6 rounded-full px-2 text-xs text-accent"
                title={t("Switch between “any tag” and “all tags”")}
              >
                {allTags() ? t("All of these tags") : t("Any of these tags")}
              </button>
            </Show>
          </Show>
        </div>
      </div>

      <Show when={found.error}>
        <p role="alert" class="p-4 text-danger">
          {t("Search failed.")}
        </p>
      </Show>
      <div class="flex min-h-0 flex-1">
        <section
          ref={results}
          aria-label={t("Results")}
          onKeyDown={onResultsKey}
          class="min-w-0 flex-1"
        >
          <List
            items={items()}
            {...loadState(found, refetchFound)}
            label={t("Search results")}
            rowHeight={56}
            selectedIndex={Math.min(selected(), Math.max(0, items().length - 1))}
            onSelect={setSelected}
            onRowClick={() => setPreview(true)}
            onOpen={(index, inNewPane) => {
              const result = items()[index];
              if (result) openResult(result.target, inNewPane, props.paneIndex);
            }}
            empty={
              <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                <Show
                  when={query().trim()}
                  fallback={<p>{t("Type to search your whole workspace.")}</p>}
                >
                  <Show when={found.state === "ready"}>
                    <p>{t("No results.")}</p>
                  </Show>
                </Show>
              </div>
            }
            renderRow={(result) => (
              <div class="flex w-full min-w-0 flex-col gap-0.5 py-1">
                <span class="flex items-center gap-2">
                  <ResultIcon target={result.target} />
                  <span class="truncate">{resultTitle(result)}</span>
                </span>
                <span class="truncate pl-6 text-xs text-muted">
                  <Highlighted result={result} />
                </span>
              </div>
            )}
          />
        </section>
        <Show when={preview() && current()}>
          {(result) => (
            <SearchPreview
              result={result()}
              onOpen={() => openResult(result().target, false, props.paneIndex)}
              onClose={() => setPreview(false)}
            />
          )}
        </Show>
      </div>
    </div>
  );
}

const PREVIEW_WIDTH = { initial: 480, min: 288, max: 800 };

function SearchPreview(props: {
  result: SearchResult;
  onOpen: () => void;
  onClose: () => void;
}): JSX.Element {
  const [width, setWidth] = createColumnWidth("search-preview", PREVIEW_WIDTH);
  const [doc] = createResource(
    () => props.result.target,
    async (target) =>
      target.type === "block" && (target.kind === "doc" || target.kind === "task")
        ? (await commands.getDoc(target.id)).markdown
        : props.result.snippet,
  );
  return (
    <div style={{ width: `${width()}px` }} class="relative flex min-w-72 border-l border-border">
      <ResizeHandle side="right" width={width()} onChange={setWidth} {...PREVIEW_WIDTH} />
      <aside aria-label={t("Preview")} class="flex w-full flex-col gap-3 overflow-y-auto p-6">
        <div class="flex items-center gap-2 text-xs text-muted">
          <ResultIcon target={props.result.target} size={14} />
          {targetLabel(props.result.target)}
        </div>
        <h2 class="text-lg font-semibold">{resultTitle(props.result)}</h2>
        <p class="text-sm whitespace-pre-wrap text-muted">
          {(ready(doc) ?? "").slice(0, 4000) || t("No content.")}
        </p>
        <p class="mt-auto flex items-center gap-2">
          <button
            type="button"
            title={t("Open")}
            onClick={() => props.onOpen()}
            class={smallButton}
          >
            {t("Open")}
          </button>
          <button
            type="button"
            title={t("Close")}
            onClick={() => props.onClose()}
            class={smallButton}
          >
            {t("Close")}
          </button>
        </p>
      </aside>
    </div>
  );
}
