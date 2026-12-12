import {
  createEffect,
  createResource,
  createSignal,
  For,
  type JSX,
  on,
  type Resource,
  Show,
} from "solid-js";
import { type CommitView, commands, type DiffView } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { field } from "../ui/inputs";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { loadState, ready } from "./blocks";
import { errorMessage } from "./errors";
import { GitBlame } from "./GitBlame";
import { GitDiff } from "./GitDiff";
import { GraphCell } from "./GitGraph";
import { commitActions, gitPlace, gitVersion, showActions } from "./git";
import { focusPaneIfIdle } from "./state";
import { relativeTime } from "./time-groups";

const HISTORY_LABEL = "History";

const COMMIT_FILES_WIDTH = { initial: 256, min: 160, max: 480 };

function countLines(file: DiffView, kind: "added" | "removed"): number {
  return file.hunks.reduce(
    (sum, hunk) => sum + hunk.lines.filter((line) => line.kind === kind).length,
    0,
  );
}

function DiffFileRow(props: { file: DiffView }): JSX.Element {
  const slash = () => props.file.path.lastIndexOf("/") + 1;
  return (
    <div class="flex w-full min-w-0 items-center gap-2 text-row" title={props.file.path}>
      <span class="min-w-0 truncate">
        <span class="text-muted">{props.file.path.slice(0, slash())}</span>
        <span class="font-medium">{props.file.path.slice(slash())}</span>
      </span>
      <span class="ml-auto flex shrink-0 gap-1.5 font-mono text-mono">
        <span class="text-diff-added">+{countLines(props.file, "added")}</span>
        <span class="text-danger">−{countLines(props.file, "removed")}</span>
      </span>
    </div>
  );
}

/** A commit, comparison or stash: its files in a column, and only the picked file's diff beside it. */
export function DiffFiles(props: { files: Resource<DiffView[]>; label: string }): JSX.Element {
  const [width, setWidth] = createColumnWidth("commit-files", COMMIT_FILES_WIDTH);
  const [index, setIndex] = createSignal(0);
  const files = () => ready(props.files) ?? [];
  createEffect(on(files, () => setIndex(0)));
  const current = () => files()[Math.min(index(), files().length - 1)];
  const totals = () => ({
    added: files().reduce((sum, file) => sum + countLines(file, "added"), 0),
    removed: files().reduce((sum, file) => sum + countLines(file, "removed"), 0),
  });
  return (
    <div class="@container flex h-full min-h-0 flex-col">
      <Show when={props.files.state === "pending"}>
        <div class="p-3">
          <SkeletonText label={props.label} lines={8} />
        </div>
      </Show>
      <Show when={props.files.error}>
        <ErrorState message={errorMessage(props.files.error, t("Couldn't load."))} />
      </Show>
      <Show when={current()}>
        {(file) => (
          <div class="flex min-h-0 flex-1 flex-col @[640px]:flex-row">
            <Show when={files().length > 1}>
              <section
                style={{ "--files-width": `${width()}px` }}
                class="relative flex max-h-[30%] min-h-24 shrink-0 flex-col border-b border-border @[640px]:max-h-none @[640px]:w-(--files-width) @[640px]:border-r @[640px]:border-b-0"
              >
                <div class="hidden @[640px]:contents">
                  <ResizeHandle width={width()} onChange={setWidth} {...COMMIT_FILES_WIDTH} />
                </div>
                <div class="flex h-8 shrink-0 items-center border-b border-border px-2 text-meta text-muted">
                  {t("{count} files", { count: files().length })} · +{totals().added} −
                  {totals().removed}
                </div>
                <div class="min-h-0 flex-1">
                  <List
                    items={files()}
                    label={t("Files in the commit")}
                    rowHeight={28}
                    selectedIndex={index()}
                    onSelect={setIndex}
                    renderRow={(entry) => <DiffFileRow file={entry} />}
                  />
                </div>
              </section>
            </Show>
            <div class="min-h-0 min-w-0 flex-1 overflow-auto">
              <GitDiff diff={file()} staged label={t("Diff of {path}", { path: file().path })} />
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}

/** The commits of every branch, searchable; one commit's diff, or two commits compared. */
export function GitHistory(props: {
  path: string;
  branch: string | null;
  paneIndex: number;
}): JSX.Element {
  const [log, { refetch }] = createResource(
    () => ({ repo: props.path, version: gitVersion() }),
    ({ repo }) => commands.gitLog(repo),
  );
  const [draft, setDraft] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [found, { refetch: refetchFound }] = createResource(
    () => (query() ? { repo: props.path, query: query(), version: gitVersion() } : false),
    ({ repo, query }) => commands.gitSearch(repo, query),
  );
  const searching = () => query() !== "";
  const items = (): CommitView[] => (searching() ? ready(found) : ready(log)) ?? [];
  const [index, setIndex] = createSignal(0);
  const selected = () => items()[Math.min(index(), Math.max(0, items().length - 1))];
  const [marked, setMarked] = createSignal<CommitView | null>(null);
  const [blame, setBlame] = createSignal<string | null>(null);

  createEffect(() => {
    if (log.state === "ready") queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
  });

  // A branch or tag picked in the sidebar: its commit, once the history is there.
  createEffect(
    on([gitPlace, () => ready(log) !== undefined], ([place]) => {
      if (place.kind !== "history" || !place.commit || searching()) return;
      const at = (ready(log) ?? []).findIndex((commit) => commit.id === place.commit);
      if (at >= 0) setIndex(at);
    }),
  );

  const comparing = () => {
    const from = marked();
    const to = selected();
    return from && to && from.id !== to.id ? { from, to } : null;
  };
  const [diff] = createResource(
    () => {
      const commit = selected();
      return commit && !comparing() ? { repo: props.path, id: commit.id } : false;
    },
    ({ repo, id }) => commands.gitCommitDiff(repo, id),
  );
  const [comparison] = createResource(
    () => {
      const pair = comparing();
      return pair ? { repo: props.path, from: pair.from.id, to: pair.to.id } : false;
    },
    ({ repo, from, to }) => commands.gitCompare(repo, from, to),
  );
  const graphWidth = () => Math.max(1, ...(ready(log) ?? []).map((commit) => commit.width));

  const focusList = () =>
    document.querySelector<HTMLElement>(`[aria-label="${t(HISTORY_LABEL)}"]`)?.focus();
  const toggleMark = () => {
    const commit = selected();
    setMarked(marked()?.id === commit?.id ? null : (commit ?? null));
  };
  const actions = () => {
    const commit = selected();
    if (!commit) return;
    // A right-click on another commit asks before its diff is in: no stale files to blame.
    const files = diff.loading ? [] : (ready(diff) ?? []).map((file) => file.path);
    showActions(commit.subject, [
      {
        label:
          marked()?.id === commit.id
            ? t("Stop comparing")
            : t("Mark to compare with another commit"),
        run: toggleMark,
      },
      ...commitActions(props.path, commit, props.branch, files, (file) => setBlame(file)),
    ]);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "f") {
      event.preventDefault();
      document.querySelector<HTMLInputElement>("#git-search")?.focus();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.target as HTMLElement).getAttribute("role") !== "listbox") return;
    if (event.key === "a") actions();
    else if (event.key === "m") toggleMark();
    else return;
    event.preventDefault();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keys bubble up from the list and the diff inside
    <div class="relative flex min-h-0 flex-1" onKeyDown={onKeyDown}>
      <section class="flex min-w-0 flex-1 flex-col border-r border-border">
        <form
          class="border-b border-border px-3 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(draft().trim());
            setIndex(0);
            focusList();
          }}
        >
          <input
            id="git-search"
            type="search"
            aria-label={t("Search commits")}
            placeholder={t("Search commits: message, author or id")}
            value={draft()}
            onInput={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.stopPropagation();
              setDraft("");
              setQuery("");
              focusList();
            }}
            class={`${field} w-full`}
          />
        </form>
        <div class="min-h-0 flex-1">
          <List
            items={items()}
            {...(searching() ? loadState(found, refetchFound) : loadState(log, refetch))}
            label={t(HISTORY_LABEL)}
            selectedIndex={index()}
            onSelect={setIndex}
            onOpen={actions}
            followSelection
            empty={
              <p tabIndex={-1} data-autofocus class="p-4 text-sm text-muted outline-none">
                {searching() ? t("No commit matches.") : t("No commits yet.")}
              </p>
            }
            onRowMenu={actions}
            renderRow={(commit) => (
              <div class="flex w-full min-w-0 items-center gap-2">
                <Show when={!searching()}>
                  <GraphCell commit={commit} width={graphWidth()} />
                </Show>
                <Show when={marked()?.id === commit.id}>
                  <span class="shrink-0 rounded-full bg-accent px-2 text-meta text-accent-contrast">
                    {t("marked")}
                  </span>
                </Show>
                <span class="min-w-32 flex-1 truncate text-text">{commit.subject}</span>
                <For each={commit.refs.slice(0, 2)}>
                  {(ref) => (
                    <span class="max-w-40 min-w-0 shrink truncate rounded-full bg-accent-soft px-2 font-mono text-mono text-accent">
                      {ref.replace("HEAD -> ", "")}
                    </span>
                  )}
                </For>
                <span class="flex w-26 shrink-0 items-center gap-1.5 text-meta text-muted">
                  <Avatar name={commit.author} size={18} />
                  <span class="truncate">{commit.author}</span>
                </span>
                <span class="w-14 shrink-0 font-mono text-mono text-muted">{commit.short}</span>
                <span class="w-24 shrink-0 truncate text-right font-mono text-mono text-muted">
                  {relativeTime(new Date((commit.at ?? 0) * 1000))}
                </span>
              </div>
            )}
          />
        </div>
      </section>
      <section class="flex min-w-0 flex-1 flex-col">
        <Show
          when={blame()}
          keyed
          fallback={
            <>
              <Show when={comparing()}>
                {(pair) => (
                  <p class="flex items-center gap-2 border-b border-border bg-hover px-3 py-1 text-xs">
                    {t("Comparing {from} → {to}", { from: pair().from.short, to: pair().to.short })}
                    <button
                      type="button"
                      onClick={() => setMarked(null)}
                      class="ml-auto text-muted hover:text-text"
                    >
                      {t("Stop comparing")}
                    </button>
                  </p>
                )}
              </Show>
              <div class="min-h-0 flex-1">
                <Show
                  when={comparing()}
                  fallback={<DiffFiles files={diff} label={t("Commit diff")} />}
                >
                  <DiffFiles files={comparison} label={t("Comparison")} />
                </Show>
              </div>
            </>
          }
        >
          {(file) => (
            <GitBlame
              path={props.path}
              file={file}
              commit={selected()?.id}
              onLeave={() => {
                setBlame(null);
                focusList();
              }}
            />
          )}
        </Show>
      </section>
    </div>
  );
}
