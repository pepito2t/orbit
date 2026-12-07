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
import { commands, type DiffView, type FileView, type RemoteAction } from "../bindings";
import { t } from "../i18n";
import { SkeletonText, Spinner } from "../ui/Feedback";
import { List } from "../ui/List";
import { Shortcut } from "../ui/Shortcut";
import { loadState, ready } from "./blocks";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { GitDiff } from "./GitDiff";
import { GraphCell } from "./GitGraph";
import { focusPaneIfIdle, showToast } from "./state";
import { relativeTime } from "./time-groups";

/** Keys of the Repositories module; listed in the help screen. */
export const GIT_KEYS = [
  { keys: ["1", "2"], title: "Changes / History" },
  { keys: ["space"], title: "Stage / unstage the file" },
  { keys: ["enter"], title: "Enter the diff (j/k to move, v selects, s stages, u unstages)" },
  { keys: ["c"], title: "Write the commit message (⌘↵ commits)" },
  { keys: ["f", "p", "shift+p"], title: "Fetch / Pull / Push" },
];

const REPO_KEY = "orbit.git.repo";
const chip =
  "flex h-6 items-center gap-1.5 rounded-full border border-border px-2 text-xs text-muted hover:text-text aria-pressed:border-accent aria-pressed:text-text";

interface Row {
  file: FileView;
  staged: boolean;
  section: string;
}

const LETTER: Record<string, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  type_changed: "T",
};

export function GitView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const [version, setVersion] = createSignal(0);
  const refresh = () => setVersion(version() + 1);
  const [repos, { refetch: refetchRepos }] = createResource(() => commands.gitRepos());
  const [repo, setRepoState] = createSignal<string | null>(localStorage.getItem(REPO_KEY));
  const setRepo = (path: string) => {
    setRepoState(path);
    localStorage.setItem(REPO_KEY, path);
  };
  const active = () => {
    const known = ready(repos) ?? [];
    return known.find((entry) => entry.path === repo())?.path ?? known[0]?.path ?? null;
  };
  const [tab, setTab] = createSignal<"changes" | "history">("changes");

  const [status, { refetch: refetchStatus }] = createResource(
    () => (active() ? { repo: active() as string, version: version() } : false),
    ({ repo }) => commands.gitStatus(repo),
  );
  const rows = createMemo<Row[]>(() => {
    const files = ready(status)?.files ?? [];
    return [
      ...files
        .filter((f) => f.conflicted)
        .map((file) => ({ file, staged: false, section: t("Conflicts") })),
      ...files
        .filter((f) => f.staged)
        .map((file) => ({ file, staged: true, section: t("Staged") })),
      ...files
        .filter((f) => f.unstaged || f.untracked)
        .map((file) => ({ file, staged: false, section: t("Unstaged") })),
    ];
  });
  const [selected, setSelected] = createSignal(0);
  const current = () => rows()[Math.min(selected(), Math.max(0, rows().length - 1))];
  const [diff] = createResource(
    () => {
      const row = current();
      const path = active();
      return row && path ? { path, row, version: version() } : false;
    },
    ({ path, row }): Promise<DiffView> =>
      commands.gitDiff(path, row.file.path, row.staged, row.file.untracked),
  );

  const [log, { refetch: refetchLog }] = createResource(
    () =>
      active() && tab() === "history" ? { repo: active() as string, version: version() } : false,
    ({ repo }) => commands.gitLog(repo),
  );
  const [commitIndex, setCommitIndex] = createSignal(0);
  const [commitDiff] = createResource(
    () => {
      const commit = ready(log)?.[commitIndex()];
      return commit && active() ? { repo: active() as string, id: commit.id } : false;
    },
    ({ repo, id }) => commands.gitCommitDiff(repo, id),
  );
  const graphWidth = () => Math.max(1, ...(ready(log) ?? []).map((c) => c.width));

  const [message, setMessage] = createSignal("");
  const [amend, setAmend] = createSignal(false);
  const [signOff, setSignOff] = createSignal(false);
  const [busy, setBusy] = createSignal<string | null>(null);

  createEffect(() => {
    if (status.state === "ready" && props.focused)
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
  });

  const run = async (label: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(label);
    try {
      await work();
      refresh();
      if (done) showToast(done, "success");
    } catch (failure) {
      console.error(`${label} failed`, failure);
      showToast(errorMessage(failure, t("{label} failed.", { label })), "error");
    } finally {
      setBusy(null);
    }
  };

  const toggleFile = (row: Row) => {
    const path = active();
    if (!path) return;
    void run(t("Stage"), () => commands.gitStage(path, [row.file.path], !row.staged));
  };
  const applyLines = (hunk: number, lines: number[], stage: boolean) => {
    const path = active();
    const row = current();
    const shown = ready(diff);
    const signature = shown?.hunks[hunk]?.signature;
    if (!path || !row || !signature) return;
    void run(t("Stage"), () =>
      commands.gitStageLines(path, {
        file: row.file.path,
        staged: !stage,
        untracked: row.file.untracked,
        hunk,
        hunk_signature: signature,
        lines,
      }),
    );
  };
  const commit = () => {
    const path = active();
    if (!path) return;
    void run(
      t("Commit"),
      async () => {
        await commands.gitCommit(path, message(), amend(), signOff());
        setMessage("");
        setAmend(false);
      },
      t("Commit created"),
    );
  };
  const remote = (action: RemoteAction, label: string) => {
    const path = active();
    if (path) void run(label, () => commands.gitRemote(path, action), t("{label} done", { label }));
  };
  const addRepo = async (path: string | null = null) => {
    try {
      const added = await commands.addGitRepo(path);
      if (added) {
        await refetchRepos();
        setRepo(added.path);
      }
    } catch (failure) {
      showToast(errorMessage(failure, t("This folder isn't a Git repo.")), "error");
    }
  };

  let zone: HTMLElement | undefined;
  const focusDiff = () => document.querySelector<HTMLElement>("[data-git-diff]")?.focus();
  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (target.closest("textarea, input")) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const inList = target.getAttribute("role") === "listbox";
    const row = current();
    if (event.key === "1") setTab("changes");
    else if (event.key === "2") setTab("history");
    else if (event.key === "c")
      document.querySelector<HTMLTextAreaElement>("#git-message")?.focus();
    else if (event.key === "f") remote("fetch", t("Fetch"));
    else if (event.key === "p") remote("pull", t("Pull"));
    else if (event.key === "P") remote("push", t("Push"));
    else if (inList && event.key === " " && row && tab() === "changes") toggleFile(row);
    else return;
    event.preventDefault();
  };

  return (
    <section
      ref={(element) => {
        zone = element;
        dropZone(element, (paths) => {
          for (const path of paths) void addRepo(path);
        });
      }}
      aria-label={t("Repos")}
      class="flex h-full min-h-0 flex-col"
      classList={{ "ring-2 ring-inset ring-accent": dropHover() !== null && dropHover() === zone }}
      onKeyDown={onKeyDown}
    >
      <div class="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2">
        <For each={ready(repos)}>
          {(entry) => (
            <button
              type="button"
              aria-pressed={entry.path === active()}
              title={entry.path}
              onClick={() => setRepo(entry.path)}
              class={chip}
            >
              {entry.name}
            </button>
          )}
        </For>
        <button
          type="button"
          aria-label={t("Add a repo")}
          title={t("Add a repo")}
          onClick={() => void addRepo()}
          class="flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
        >
          <Plus size={13} />
        </button>
        <Show when={ready(status)}>
          {(current) => (
            <span class="ml-auto flex items-center gap-2 text-xs text-muted">
              <span class="font-medium text-text">{current().branch ?? t("Detached HEAD")}</span>
              <Show when={current().upstream}>
                ↑{current().ahead} ↓{current().behind}
              </Show>
              <Show when={busy()}>
                {(label) => (
                  <span class="flex items-center gap-1">
                    <Spinner size={12} /> {label()}…
                  </span>
                )}
              </Show>
            </span>
          )}
        </Show>
      </div>
      <Show
        when={active()}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center gap-2 text-muted">
            <p>{t("Add a Git repo to manage it here.")}</p>
            <button
              type="button"
              onClick={() => void addRepo()}
              class="h-8 rounded-md border border-border px-3 hover:text-text"
            >
              {t("Add a repo")}
            </button>
          </div>
        }
      >
        <div
          role="toolbar"
          aria-label={t("Views")}
          class="flex gap-1.5 border-b border-border px-3 py-1.5"
        >
          <button
            type="button"
            aria-pressed={tab() === "changes"}
            onClick={() => setTab("changes")}
            class={chip}
          >
            {t("Changes")}
          </button>
          <button
            type="button"
            aria-pressed={tab() === "history"}
            onClick={() => setTab("history")}
            class={chip}
          >
            {t("History")}
          </button>
        </div>
        <Show
          when={tab() === "changes"}
          fallback={
            <div class="flex min-h-0 flex-1">
              <section class="flex min-w-0 flex-1 flex-col border-r border-border">
                <List
                  items={ready(log) ?? []}
                  {...loadState(log, refetchLog)}
                  label={t("History")}
                  selectedIndex={commitIndex()}
                  onSelect={setCommitIndex}
                  renderRow={(entry) => (
                    <div class="flex w-full min-w-0 items-center gap-2">
                      <GraphCell commit={entry} width={graphWidth()} />
                      <span class="truncate">{entry.subject}</span>
                      <For each={entry.refs.slice(0, 2)}>
                        {(ref) => (
                          <span class="shrink-0 rounded border border-border px-1 text-[10px] text-muted">
                            {ref.replace("HEAD -> ", "")}
                          </span>
                        )}
                      </For>
                      <span class="ml-auto shrink-0 text-xs text-muted">
                        {entry.author} · {relativeTime(new Date((entry.at ?? 0) * 1000))}
                      </span>
                    </div>
                  )}
                />
              </section>
              <section class="min-w-0 flex-1 overflow-auto">
                <Show when={commitDiff.state === "pending"}>
                  <div class="p-3">
                    <SkeletonText label={t("Commit diff")} lines={8} />
                  </div>
                </Show>
                <For each={ready(commitDiff)}>
                  {(file) => (
                    <div class="border-b border-border">
                      <h3 class="bg-elev-2 px-3 py-1 text-xs font-medium">{file.path}</h3>
                      <GitDiff
                        diff={file}
                        staged
                        label={t("Diff of {path}", { path: file.path })}
                      />
                    </div>
                  )}
                </For>
              </section>
            </div>
          }
        >
          <div class="flex min-h-0 flex-1">
            <section class="flex w-80 min-w-0 shrink-0 flex-col border-r border-border">
              <div class="min-h-0 flex-1">
                <List
                  items={rows()}
                  {...loadState(status, refetchStatus)}
                  label={t("Changed files")}
                  selectedIndex={selected()}
                  onSelect={setSelected}
                  onOpen={() => focusDiff()}
                  sectionOf={(row) => row.section}
                  empty={<p class="p-4 text-sm text-muted">{t("Nothing to commit.")}</p>}
                  renderRow={(row) => (
                    <div class="flex w-full min-w-0 items-center gap-2">
                      <span class="w-4 shrink-0 text-center font-mono text-xs text-muted">
                        {row.file.conflicted
                          ? "!"
                          : row.file.untracked
                            ? "?"
                            : (LETTER[(row.staged ? row.file.staged : row.file.unstaged) ?? ""] ??
                              "")}
                      </span>
                      <span class="truncate" title={row.file.path}>
                        {row.file.path}
                      </span>
                    </div>
                  )}
                />
              </div>
              <form
                class="flex flex-col gap-2 border-t border-border p-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  commit();
                }}
              >
                <textarea
                  id="git-message"
                  aria-label={t("Commit message")}
                  placeholder={t("Commit message")}
                  rows={3}
                  value={message()}
                  onInput={(event) => setMessage(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      commit();
                    }
                    if (event.key === "Escape")
                      document
                        .querySelector<HTMLElement>(`[aria-label="${t("Changed files")}"]`)
                        ?.focus();
                  }}
                  class="resize-y rounded-md border border-border bg-bg p-2 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none"
                />
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                  <label class="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={amend()}
                      onChange={(event) => setAmend(event.currentTarget.checked)}
                    />{" "}
                    {t("Amend last commit")}
                  </label>
                  <label class="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={signOff()}
                      onChange={(event) => setSignOff(event.currentTarget.checked)}
                    />{" "}
                    {t("Sign off (Signed-off-by)")}
                  </label>
                  <button
                    type="submit"
                    disabled={busy() !== null}
                    class="ml-auto h-7 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
                  >
                    {t("Commit")}
                  </button>
                </div>
              </form>
            </section>
            <section class="min-w-0 flex-1">
              <Show when={diff.state === "pending"}>
                <div class="p-3">
                  <SkeletonText label={t("Diff")} lines={8} />
                </div>
              </Show>
              <GitDiff
                diff={ready(diff) ?? null}
                staged={current()?.staged ?? false}
                onApply={applyLines}
                onLeave={() =>
                  document
                    .querySelector<HTMLElement>(`[aria-label="${t("Changed files")}"]`)
                    ?.focus()
                }
                label={t("Diff")}
              />
            </section>
          </div>
        </Show>
      </Show>
      <Show when={active()}>
        <p class="flex items-center gap-3 border-t border-border px-3 py-1.5 text-xs text-muted">
          <span class="flex items-center gap-1">
            <Shortcut keys="space" /> {t("stage")}
          </span>
          <span class="flex items-center gap-1">
            <Shortcut keys="enter" /> {t("diff")}
          </span>
          <span class="flex items-center gap-1">
            <Shortcut keys="c" /> {t("commit")}
          </span>
          <span class="flex items-center gap-1">
            <Shortcut keys="p" /> {t("pull")}
          </span>
          <span class="flex items-center gap-1">
            <Shortcut keys="shift+p" /> {t("push")}
          </span>
        </p>
      </Show>
    </section>
  );
}
