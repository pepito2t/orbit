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
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { List } from "../ui/List";
import { loadState, ready } from "./blocks";
import { errorMessage } from "./errors";
import { GitBlame } from "./GitBlame";
import { GitDiff } from "./GitDiff";
import { GraphCell } from "./GitGraph";
import { commitActions, gitPlace, gitVersion, showActions } from "./git";
import { focusPaneIfIdle } from "./state";
import { relativeTime } from "./time-groups";

const HISTORY_LABEL = "History";

/** Every file of a commit, a comparison or a stash, one diff under the other. */
export function DiffFiles(props: { files: Resource<DiffView[]>; label: string }): JSX.Element {
  return (
    <>
      <Show when={props.files.state === "pending"}>
        <div class="p-3">
          <SkeletonText label={props.label} lines={8} />
        </div>
      </Show>
      <Show when={props.files.error}>
        <ErrorState message={errorMessage(props.files.error, t("Couldn't load."))} />
      </Show>
      <For each={ready(props.files)}>
        {(file) => (
          <div class="border-b border-border">
            <h3 class="bg-elev-2 px-3 py-1 text-xs font-medium">{file.path}</h3>
            <GitDiff diff={file} staged label={t("Diff of {path}", { path: file.path })} />
          </div>
        )}
      </For>
    </>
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
    <div class="group/hints relative flex min-h-0 flex-1" onKeyDown={onKeyDown}>
      <section class="flex min-w-0 flex-1 flex-col border-r border-border">
        <form
          class="border-b border-border px-3 py-1.5"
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
            class="h-7 w-full rounded-md border border-border bg-bg px-2 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none"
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
                  <span class="shrink-0 rounded bg-accent px-1 text-[0.625rem] text-accent-contrast">
                    {t("marked")}
                  </span>
                </Show>
                <span class="truncate">{commit.subject}</span>
                <For each={commit.refs.slice(0, 2)}>
                  {(ref) => (
                    <span class="shrink-0 rounded border border-border px-1 text-[0.625rem] text-muted">
                      {ref.replace("HEAD -> ", "")}
                    </span>
                  )}
                </For>
                <span class="ml-auto shrink-0 text-xs text-muted">
                  {commit.author} · {relativeTime(new Date((commit.at ?? 0) * 1000))}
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
                  <p class="flex items-center gap-2 border-b border-border bg-elev-2 px-3 py-1 text-xs">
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
              <div class="min-h-0 flex-1 overflow-auto">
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
