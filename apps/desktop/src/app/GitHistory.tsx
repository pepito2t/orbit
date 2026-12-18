import X from "lucide-solid/icons/x";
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
import { type CommitView, commands, type DiffView, type StatusView } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { field, iconButton } from "../ui/inputs";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { loadState, ready } from "./blocks";
import { errorMessage } from "./errors";
import { GitBlame } from "./GitBlame";
import { GitDiff } from "./GitDiff";
import { GraphCell } from "./GitGraph";
import { PaneHeader, RepoMenu, SidebarButton } from "./GitHeader";
import { commitActions, gitPlace, gitVersion, showActions } from "./git";
import { focusPaneIfIdle } from "./state";
import { shortTime } from "./time-groups";

const HISTORY_LABEL = "History";

const COMMIT_FILES_WIDTH = { initial: 256, min: 160, max: 480 };

/** A branch, tag or merge on a commit's row; beside an open commit the subject takes the room. */
const pill =
  "hidden h-4.5 items-center truncate rounded-full px-1.5 text-[0.625rem] leading-4.5 @[640px]:block";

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

/** The commits of every branch, searchable; a commit opened (double-click, Enter) shows its diff
 * beside the list, or two commits compared. */
export function GitHistory(props: {
  path: string;
  branch: string | null;
  status?: StatusView;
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
  const [opened, setOpened] = createSignal(false);
  const [searchOpen, setSearchOpen] = createSignal(false);
  const closeSearch = () => {
    setDraft("");
    setQuery("");
    setSearchOpen(false);
  };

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
  const openSearch = () => {
    setSearchOpen(true);
    queueMicrotask(() => document.querySelector<HTMLInputElement>("#git-search")?.focus());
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
      { label: t("Search commits…"), run: openSearch },
    ]);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "f") {
      event.preventDefault();
      openSearch();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.target as HTMLElement).getAttribute("role") !== "listbox") return;
    if (event.key === "a") actions();
    else if (event.key === "m") toggleMark();
    else if (event.key === "Escape" && opened()) setOpened(false);
    else return;
    event.preventDefault();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keys bubble up from the list and the diff inside
    <div class="relative flex min-h-0 flex-1" onKeyDown={onKeyDown}>
      <section
        class="@container flex min-w-0 flex-1 flex-col overflow-hidden"
        classList={{ "border-r border-border": opened() || comparing() !== null || !!blame() }}
      >
        <PaneHeader>
          <SidebarButton />
          <h2 class="shrink-0 text-body font-semibold text-text">{t("History")}</h2>
          <Show when={props.branch}>
            {(branch) => (
              <span class="flex h-6 shrink-0 items-center rounded-full bg-hover px-2.5 text-meta text-muted">
                {branch()}
              </span>
            )}
          </Show>
          <span class="ml-auto shrink-0 font-mono text-mono text-muted">
            <Show when={!searching() && ready(log)}>
              {(commits) => t("{count} commits", { count: commits().length })}
            </Show>
          </span>
          {/* Opened from a commit's right-click menu or ⌘F: the header keeps only the count. */}
          <Show when={searchOpen()}>
            <button
              type="button"
              aria-label={t("Close the search")}
              title={t("Close the search")}
              onClick={closeSearch}
              class={`${iconButton} size-6`}
            >
              <X size={13} />
            </button>
          </Show>
          <RepoMenu path={props.path} status={props.status} />
        </PaneHeader>
        <Show when={searchOpen()}>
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
                closeSearch();
                focusList();
              }}
              class={`${field} w-full`}
            />
          </form>
        </Show>
        {/* Full bleed: the selected row spans the pane, as in the mockup. */}
        <div class="-mx-2 min-h-0 flex-1">
          <List
            items={items()}
            {...(searching() ? loadState(found, refetchFound) : loadState(log, refetch))}
            label={t(HISTORY_LABEL)}
            rowHeight={38}
            selectedIndex={index()}
            onSelect={setIndex}
            onOpen={() => setOpened(true)}
            followSelection
            empty={
              <p tabIndex={-1} data-autofocus class="p-4 text-sm text-muted outline-none">
                {searching() ? t("No commit matches.") : t("No commits yet.")}
              </p>
            }
            onRowMenu={actions}
            renderRow={(commit) => (
              <div class="flex h-full w-full min-w-0 items-center gap-3">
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
                    <span
                      title={ref.replace("HEAD -> ", "")}
                      class={`${pill} max-w-48 min-w-0 shrink`}
                      classList={{
                        "bg-info-soft text-kind-mail": !ref.startsWith("tag: "),
                        "bg-hover text-muted": ref.startsWith("tag: "),
                      }}
                    >
                      {ref.replace("HEAD -> ", "")}
                    </span>
                  )}
                </For>
                <Show when={commit.parents.length > 1}>
                  <span class={`${pill} shrink-0 bg-hover text-muted`}>{t("merge")}</span>
                </Show>
                <span
                  title={commit.author}
                  class="flex shrink-0 items-center gap-1.5 text-meta text-muted @[640px]:w-24"
                >
                  <Avatar name={commit.author} size={20} />
                  <span class="hidden truncate text-row text-muted @[640px]:inline">
                    {commit.author.split(" ")[0]}
                  </span>
                </span>
                <span class="hidden w-14 shrink-0 font-mono text-mono text-muted @[640px]:inline">
                  {commit.short}
                </span>
                <span class="w-16 shrink-0 truncate text-right font-mono text-mono text-muted @[640px]:w-20">
                  {shortTime(new Date((commit.at ?? 0) * 1000))}
                </span>
              </div>
            )}
          />
        </div>
      </section>
      <Show when={opened() || comparing() !== null || blame()}>
        <section aria-label={t("Commit diff")} class="flex min-w-0 flex-1 flex-col">
          <Show when={!comparing() && !blame()}>
            <p class="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3.5 text-row">
              <span class="min-w-0 truncate font-medium text-text">{selected()?.subject}</span>
              <button
                type="button"
                aria-label={t("Close the diff")}
                title={t("Close the diff")}
                onClick={() => setOpened(false)}
                class={`${iconButton} ml-auto size-6`}
              >
                <X size={13} />
              </button>
            </p>
          </Show>
          <Show
            when={blame()}
            keyed
            fallback={
              <>
                <Show when={comparing()}>
                  {(pair) => (
                    <p class="flex items-center gap-2 border-b border-border bg-hover px-3 py-1 text-xs">
                      {t("Comparing {from} → {to}", {
                        from: pair().from.short,
                        to: pair().to.short,
                      })}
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
      </Show>
    </div>
  );
}
