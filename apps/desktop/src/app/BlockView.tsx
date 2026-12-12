import { createEffect, createResource, createSignal, type JSX, lazy, Show } from "solid-js";
import { type Block_Serialize, type BlockKind, commands } from "../bindings";
import { t } from "../i18n";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { openAgent } from "./agents";
import { dataVersion, displayTitle, KIND_META, notifyDataChanged, ready } from "./blocks";
import { DocActions } from "./DocActions";
import { errorMessage } from "./errors";
import { ForgePanel } from "./ForgePanel";
import { back, dropCurrentRoute, withTab } from "./layout";
import { MailThread } from "./MailThread";
import { References } from "./References";
import { focusPaneIfIdle, updateLayout } from "./state";
import { TaskFields } from "./TaskFields";
import { TagPicker } from "./tags";
import { relativeTime } from "./time-groups";

interface BlockViewProps {
  id: string;
  paneIndex: number;
  focused: boolean;
}

const hasBody = (kind: string) => kind === "doc" || kind === "task";
const inAgentPanel = (kind: string | undefined) => kind === "agent_chat" || kind === "code_session";

// The editor and Loro's WebAssembly are big: load them on the first opened doc, not at startup.
const DocEditor = lazy(() =>
  import("./DocEditor").then((module) => ({ default: module.DocEditor })),
);

/** Where a block lives, as the pill above its title says it: "Docs / Notes", "Tasks". */
function locationLabel(kind: BlockKind, vaultName: string | undefined): string {
  if (kind === "task") return t("Tasks");
  if (kind !== "doc") return KIND_META[kind].label;
  return vaultName ? `${t("Docs")} / ${vaultName}` : t("Docs");
}

/** Words a reader sees: link targets and Markdown marks are not words. */
export function wordCount(markdown: string): number {
  return markdown
    .replace(/\]\([^)]*\)/g, "]")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

export function BlockView(props: BlockViewProps): JSX.Element {
  const [summary] = createResource(
    () => ({ id: props.id, version: dataVersion() }),
    async ({ id }) => (await commands.blockSummaries([id]))[0] ?? null,
  );
  const [doc] = createResource(
    () => {
      const block = ready(summary)?.block;
      return block && hasBody(block.kind) ? { id: block.id, version: dataVersion() } : false;
    },
    ({ id }) => commands.getDoc(id),
  );

  // A doc shown in a pane becomes one of its tabs.
  createEffect(() => {
    const block = ready(summary)?.block;
    if (block?.kind === "doc" && block.id === props.id)
      updateLayout((layout) => withTab(layout, props.paneIndex, block.id));
  });

  // Opening a block marks it read for the Home feed, and so does each change seen while open.
  let markedRead: string | null = null;
  createEffect(() => {
    const block = summary.state === "ready" ? ready(summary)?.block : undefined;
    const seen = block ? `${block.id}@${block.updated_at}` : null;
    if (seen && markedRead !== seen) {
      markedRead = seen;
      commands
        .markRead(props.id)
        .catch((error: unknown) => console.warn("mark_read failed", error));
    }
  });

  // Chats and coding sessions live in the agent panel: a route to one (link, search, saved
  // layout) opens it there and leaves the pane where it was.
  createEffect(() => {
    const block = ready(summary)?.block;
    if (!block || !inAgentPanel(block.kind)) return;
    openAgent(block.kind === "agent_chat" ? { chat: block.id } : { session: block.id });
    updateLayout((current) => dropCurrentRoute(current, props.paneIndex));
  });

  createEffect(() => {
    if (summary.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  return (
    <div class="h-full overflow-y-auto">
      <Show when={summary.error}>
        <ErrorState
          message={errorMessage(summary.error, t("Couldn't load this block."))}
          onRetry={notifyDataChanged}
        />
      </Show>
      <Show when={summary.state === "pending"}>
        <div class="mx-auto w-full max-w-3xl px-8 py-10">
          <SkeletonText label={t("Block")} lines={7} />
        </div>
      </Show>
      <Show when={summary.state === "ready" && ready(summary) === null}>
        <div class="flex h-full flex-col items-center justify-center gap-2 text-muted">
          <p tabIndex={-1} data-autofocus class="outline-none">
            {t("This block no longer exists.")}
          </p>
          <button
            type="button"
            title={t("Go back")}
            onClick={() => updateLayout(back)}
            class={smallButton}
          >
            {t("Go back")}
          </button>
        </div>
      </Show>
      <Show when={!inAgentPanel(ready(summary)?.block.kind) && ready(summary)}>
        {(current) => (
          <article class="mx-auto flex max-w-3xl flex-col gap-4 px-8 py-10">
            <div class="flex items-center justify-between gap-3">
              <span
                class="flex h-6 items-center self-start rounded-full border border-border bg-elev-2 px-2.5 text-meta text-muted"
                title={ready(doc)?.vault?.rel_path}
              >
                {locationLabel(current().block.kind, ready(doc)?.vault?.vault_name)}
              </span>
              <Show when={current().block.kind === "doc"}>
                <DocActions
                  id={current().block.id}
                  title={displayTitle(current().block)}
                  favorite={current().favorite}
                  markdown={ready(doc)?.markdown}
                />
              </Show>
            </div>
            <Title block={current().block} renamable={!current().in_vault} />
            <Show when={current().block.kind !== "mail_thread"}>
              <div class="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted">
                <span
                  title={t("Created {time}", {
                    time: relativeTime(new Date(current().block.created_at)),
                  })}
                >
                  {t("Edited {time}", { time: relativeTime(new Date(current().block.updated_at)) })}
                </span>
                <Show when={ready(doc)?.markdown}>
                  {(markdown) => (
                    <>
                      <span aria-hidden="true">•</span>
                      <span>{t("{count} words", { count: wordCount(markdown()) })}</span>
                    </>
                  )}
                </Show>
                <Show when={current().block.kind !== "task"}>
                  <span class="ml-auto">
                    <TagPicker blockId={current().block.id} selected={current().tags} />
                  </span>
                </Show>
              </div>
              <Show when={current().block.kind === "task"}>
                <TaskFields summary={current()} />
              </Show>
            </Show>
            <Show
              when={hasBody(current().block.kind)}
              fallback={
                <Show
                  when={current().block.kind !== "issue" && current().block.kind !== "pull_request"}
                  fallback={<ForgePanel id={current().block.id} />}
                >
                  <Show
                    when={current().block.kind === "mail_thread"}
                    fallback={
                      <div class="rounded-card border border-dashed border-border p-6 text-muted">
                        {t("This kind of block is coming in a later phase.")}
                      </div>
                    }
                  >
                    <MailThread
                      id={current().block.id}
                      archived={current().block.archived_at !== null}
                    />
                  </Show>
                </Show>
              }
            >
              <Show when={doc.error}>
                <p role="alert" class="text-danger">
                  {t("Couldn't open the content.")}
                </p>
              </Show>
              <Show when={doc.state === "pending"}>
                <SkeletonText label={t("Content")} />
              </Show>
              <Show when={ready(doc)}>
                {(payload) => (
                  // Markdown without a CRDT gets one (here or from the renderer): remount on it,
                  // so two builds of the same text are never merged into each other.
                  <Show when={payload().snapshot ? "crdt" : "markdown"} keyed>
                    {(_kind: string) => (
                      <DocEditor
                        blockId={current().block.id}
                        payload={payload()}
                        placeholder={
                          current().block.kind === "task"
                            ? t("Description… type @ to mention, / to insert")
                            : undefined
                        }
                      />
                    )}
                  </Show>
                )}
              </Show>
            </Show>
            <References
              blockId={current().block.id}
              hideEmpty={current().block.kind === "mail_thread"}
            />
          </article>
        )}
      </Show>
    </div>
  );
}

/** The page title; `Enter` turns it into a field, `Enter` saves, `Esc` cancels. */
function Title(props: { block: Block_Serialize; renamable: boolean }): JSX.Element {
  const [editing, setEditing] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  let heading: HTMLHeadingElement | undefined;

  const commit = async (value: string) => {
    setEditing(false);
    // An empty title is almost always a slip: keep the current one.
    if (value.trim() && value.trim() !== props.block.title) {
      try {
        await commands.renameBlock(props.block.id, value);
        setError(null);
        notifyDataChanged();
      } catch (failure) {
        console.error("rename_block failed", failure);
        setError(errorMessage(failure, t("Couldn't rename.")));
      }
    }
    queueMicrotask(() => heading?.focus());
  };

  return (
    <div>
      <Show
        when={editing()}
        fallback={
          <h1
            ref={heading}
            tabIndex={-1}
            data-autofocus
            title={props.renamable ? t("Rename") : undefined}
            onKeyDown={(event) => {
              if (event.key === "Enter" && props.renamable) {
                event.preventDefault();
                setEditing(true);
              } else if (event.key === "ArrowDown") {
                const editor = heading
                  ?.closest("article")
                  ?.querySelector<HTMLElement>(".orbit-editor");
                if (editor) {
                  event.preventDefault();
                  editor.focus();
                }
              }
            }}
            onDblClick={() => props.renamable && setEditing(true)}
            class="rounded-key text-[2rem] leading-tight font-semibold tracking-tight outline-none focus-visible:outline-[1.5px] focus-visible:outline-accent"
          >
            {displayTitle(props.block)}
          </h1>
        }
      >
        <input
          {...NO_TEXT_ASSIST}
          aria-label={t("Title")}
          value={props.block.title}
          ref={(input) =>
            queueMicrotask(() => {
              // select() alone does not move focus everywhere; without focus, typed letters
              // would reach the global shortcuts instead of the field.
              input.focus();
              input.select();
            })
          }
          onKeyDown={(event) => {
            if (event.key === "Enter") void commit(event.currentTarget.value);
            if (event.key === "Escape") {
              event.preventDefault();
              setEditing(false);
              queueMicrotask(() => heading?.focus());
            }
          }}
          onBlur={(event) => editing() && void commit(event.currentTarget.value)}
          class="w-full rounded-key border border-accent bg-transparent px-1 text-[2rem] leading-tight font-semibold tracking-tight text-text outline-none"
        />
      </Show>
      <Show when={error()}>
        <p role="alert" class="mt-1 text-meta text-danger">
          {error()}
        </p>
      </Show>
    </div>
  );
}
