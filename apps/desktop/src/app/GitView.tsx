import ArrowDown from "lucide-solid/icons/arrow-down";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Inbox from "lucide-solid/icons/inbox";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import Plus from "lucide-solid/icons/plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import X from "lucide-solid/icons/x";
import { createEffect, createResource, For, type JSX, Match, on, Show, Switch } from "solid-js";
import { commands, type RemoteAction, type RepoEntry } from "../bindings";
import { t } from "../i18n";
import { formatBinding } from "../keymap/keymap";
import { Spinner } from "../ui/Feedback";
import { ready } from "./blocks";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { ForgeView } from "./ForgeView";
import { GitChanges } from "./GitChanges";
import { GitDialogs } from "./GitDialogs";
import { GitHistory } from "./GitHistory";
import { GIT_SIDEBAR_LABEL } from "./GitSidebar";
import { GitStash } from "./GitStash";
import {
  gitBusy,
  gitPlace,
  gitRepo,
  gitVersion,
  runGit,
  runOperation,
  setGitAsk,
  setGitPlace,
  setGitRepo,
  shownPlace,
  showRepo,
} from "./git";
import { PullReview } from "./PullReview";
import { focusPaneIfIdle, setSidebarOpen, showToast, sidebarOpen } from "./state";

/** Keys of the Git client in Forges; listed in the help screen. */
export const GIT_KEYS = [
  { keys: ["[", "]"], title: "Previous / next repo" },
  { keys: ["1", "2"], title: "Changes / History" },
  { keys: ["b"], title: "Branches, tags and stashes (Enter: what to do)" },
  { keys: ["a"], title: "What to do with the selection" },
  { keys: ["space"], title: "Stage / unstage the file" },
  { keys: ["d"], title: "Discard the file's changes" },
  { keys: ["enter"], title: "Enter the diff (j/k to move, v selects, s stages, u unstages)" },
  { keys: ["c"], title: "Write the commit message (⌘↵ commits)" },
  { keys: ["m"], title: "Mark a commit, then pick another to compare" },
  { keys: ["mod+f"], title: "Search commits" },
  { keys: ["f", "p", "shift+p"], title: "Fetch / Pull / Push" },
];

const OPERATION: Record<string, string> = {
  merge: "Merge in progress",
  rebase: "Rebase in progress",
  cherry_pick: "Cherry-pick in progress",
  revert: "Revert in progress",
};

const iconButton =
  "flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text";

/** The Forges module: the forge inbox and the Git client, one tab per repo. */
export function GitView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const [repos, { refetch: refetchRepos }] = createResource(() => commands.gitRepos());
  const active = () => {
    const known = ready(repos) ?? [];
    return known.find((entry) => entry.path === gitRepo())?.path ?? known[0]?.path ?? null;
  };
  createEffect(() => {
    if (repos.state === "ready") setGitRepo(active());
  });

  const [status, { refetch: refetchStatus }] = createResource(
    () => (active() ? { repo: active() as string, version: gitVersion() } : false),
    ({ repo }) => commands.gitStatus(repo),
  );
  const conflicts = () => (ready(status)?.files ?? []).filter((file) => file.conflicted).length;
  const inboxPlace = () => {
    const place = shownPlace();
    return place.kind === "inbox" ? place : false;
  };
  const reviewPlace = () => {
    const place = shownPlace();
    return place.kind === "review" ? place : false;
  };
  const repoShown = (path: string) => path === active() && !inboxPlace() && !reviewPlace();
  const noRepo = () => repos.state === "ready" && (ready(repos) ?? []).length === 0;

  // Keys only reach the module from inside it: after a switch, the focus goes back in.
  createEffect(
    on([gitPlace, active, () => status.state, () => props.focused], () => {
      if (props.focused) queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }),
  );

  const remote = (action: RemoteAction, label: string) => {
    const path = active();
    if (path)
      void runGit(label, () => commands.gitRemote(path, action), t("{label} done", { label }));
  };
  const addRepo = async (path: string | null = null) => {
    try {
      const added = await commands.addGitRepo(path);
      if (added) {
        await refetchRepos();
        setGitRepo(added.path);
      }
    } catch (failure) {
      showToast(errorMessage(failure, t("This folder isn't a Git repo.")), "error");
    }
  };
  const closeRepo = async (entry: RepoEntry) => {
    try {
      await commands.removeGitRepo(entry.path);
      await refetchRepos();
      showToast(t("{name} closed: the folder stays on your disk.", { name: entry.name }));
    } catch (failure) {
      showToast(errorMessage(failure, t("Couldn't close the repo.")), "error");
    }
  };
  const cycleRepo = (step: number) => {
    const known = ready(repos) ?? [];
    const at = known.findIndex((entry) => entry.path === active());
    const next = known[(at + step + known.length) % known.length];
    if (next) showRepo(next.path);
  };
  const focusSidebar = () => {
    setSidebarOpen(true);
    queueMicrotask(() =>
      document.querySelector<HTMLElement>(`[aria-label="${t(GIT_SIDEBAR_LABEL)}"]`)?.focus(),
    );
  };
  const abort = (path: string) =>
    setGitAsk({
      title: t("Abort?"),
      body: t("Everything goes back to how it was before; conflicts already resolved are lost."),
      confirm: t("Abort"),
      danger: true,
      run: () => runOperation(path, t("Abort"), { kind: "abort" }),
    });

  let zone: HTMLElement | undefined;
  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    // The dialogs are portalled, but their keys still bubble here through Solid's tree.
    if (target.closest('textarea, input, [role="dialog"]')) return;
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const always: Record<string, () => void> = {
      "1": () => setGitPlace({ kind: "changes" }),
      "2": () => setGitPlace({ kind: "history" }),
      b: focusSidebar,
    };
    // In the inbox, `[` and `]` switch accounts (handled by the inbox itself).
    const inRepo: Record<string, () => void> = {
      "[": () => cycleRepo(-1),
      "]": () => cycleRepo(1),
      f: () => remote("fetch", t("Fetch")),
      p: () => remote("pull", t("Pull")),
      P: () => remote("push", t("Push")),
    };
    if (reviewPlace()) return;
    const keys = inboxPlace() ? always : { ...always, ...inRepo };
    const handler = keys[event.key];
    if (!handler) return;
    event.preventDefault();
    handler();
  };

  return (
    <section
      ref={(element) => {
        zone = element;
        dropZone(element, (paths) => {
          for (const path of paths) void addRepo(path);
        });
      }}
      aria-label={t("Forges")}
      class="relative flex h-full min-h-0 flex-col"
      classList={{ "ring-2 ring-inset ring-accent": dropHover() !== null && dropHover() === zone }}
      onKeyDown={onKeyDown}
    >
      <div class="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2">
        <Show when={!sidebarOpen()}>
          <button
            type="button"
            aria-label={t("Show the sidebar")}
            title={`${t("Show the sidebar")} (${formatBinding("mod+b")[0]?.join("")})`}
            onClick={focusSidebar}
            class={iconButton}
          >
            <PanelLeftOpen size={13} />
          </button>
        </Show>
        <div role="tablist" aria-label={t("Repos")} class="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            role="tab"
            aria-selected={inboxPlace() !== false || reviewPlace() !== false}
            onClick={() => setGitPlace({ kind: "inbox" })}
            class="flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-xs"
            classList={{
              "border-accent text-text": inboxPlace() !== false || reviewPlace() !== false,
              "border-border text-muted hover:text-text":
                inboxPlace() === false && reviewPlace() === false,
            }}
          >
            <Inbox size={12} /> {t("Inbox")}
          </button>
          <For each={ready(repos)}>
            {(entry) => (
              <span
                class="flex h-6 items-center rounded-full border text-xs"
                classList={{
                  "border-accent text-text": repoShown(entry.path),
                  "border-border text-muted hover:text-text": !repoShown(entry.path),
                }}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={repoShown(entry.path)}
                  title={entry.path}
                  onClick={() => showRepo(entry.path)}
                  class="h-full pr-1 pl-2.5"
                >
                  {entry.name}
                </button>
                <button
                  type="button"
                  aria-label={t("Close {name}", { name: entry.name })}
                  title={t("Close: Orbit forgets the repo, the folder stays")}
                  onClick={() => void closeRepo(entry)}
                  class="mr-1 flex size-4 items-center justify-center rounded-full hover:bg-elev-2"
                >
                  <X size={10} />
                </button>
              </span>
            )}
          </For>
        </div>
        <button
          type="button"
          aria-label={t("Add a repo")}
          title={t("Add a repo")}
          onClick={() => void addRepo()}
          class={iconButton}
        >
          <Plus size={13} />
        </button>
        <Show when={!inboxPlace() && !reviewPlace() && ready(status)}>
          {(current) => (
            <span class="ml-auto flex items-center gap-2 text-xs text-muted">
              <Show when={gitBusy()}>
                {(label) => (
                  <span class="flex items-center gap-1">
                    <Spinner size={12} /> {label()}…
                  </span>
                )}
              </Show>
              <span class="font-medium text-text">{current().branch ?? t("Detached HEAD")}</span>
              <Show when={current().upstream}>
                ↑{current().ahead} ↓{current().behind}
              </Show>
              <button
                type="button"
                aria-label={t("Fetch")}
                title={`${t("Fetch")} (f)`}
                onClick={() => remote("fetch", t("Fetch"))}
                class={iconButton}
              >
                <RefreshCw size={13} />
              </button>
              <button
                type="button"
                aria-label={t("Pull")}
                title={`${t("Pull")} (p)`}
                onClick={() => remote("pull", t("Pull"))}
                class={iconButton}
              >
                <ArrowDown size={13} />
              </button>
              <button
                type="button"
                aria-label={t("Push")}
                title={`${t("Push")} (⇧P)`}
                onClick={() => remote("push", t("Push"))}
                class={iconButton}
              >
                <ArrowUp size={13} />
              </button>
            </span>
          )}
        </Show>
      </div>
      <Show when={inboxPlace()}>
        {(place) => (
          <div class="min-h-0 flex-1">
            <ForgeView
              paneIndex={props.paneIndex}
              focused={props.focused}
              filter={place()}
              onAddRepo={noRepo() ? () => void addRepo() : undefined}
            />
          </div>
        )}
      </Show>
      <Show when={reviewPlace()} keyed>
        {(place) => (
          <div class="min-h-0 flex-1">
            <PullReview id={place.id} onLeave={() => setGitPlace({ kind: "inbox" })} />
          </div>
        )}
      </Show>
      <Show when={!inboxPlace() && !reviewPlace() && active()} keyed>
        {(path) => (
          <>
            <Show when={ready(status)?.operation}>
              {(operation) => (
                <div
                  role="alert"
                  class="flex flex-wrap items-center gap-2 border-b border-border bg-elev-2 px-3 py-1.5 text-xs"
                >
                  <span class="font-medium">{t(OPERATION[operation()] ?? operation())}</span>
                  <span class="text-muted">
                    {conflicts() > 0
                      ? t("Conflicted files: {count}. Fix them, stage them, then continue.", {
                          count: conflicts(),
                        })
                      : t("No conflicts left: continue.")}
                  </span>
                  <span class="ml-auto flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => abort(path)}
                      class="h-6 rounded-md border border-border px-2 text-muted hover:text-text"
                    >
                      {t("Abort")}
                    </button>
                    <button
                      type="button"
                      disabled={conflicts() > 0}
                      onClick={() => runOperation(path, t("Continue"), { kind: "continue" })}
                      class="h-6 rounded-md bg-accent px-2 text-accent-contrast disabled:opacity-60"
                    >
                      {t("Continue")}
                    </button>
                  </span>
                </div>
              )}
            </Show>
            <Switch>
              <Match when={gitPlace().kind === "changes"}>
                <GitChanges path={path} status={status} onRetry={() => void refetchStatus()} />
              </Match>
              <Match when={gitPlace().kind === "history"}>
                <GitHistory
                  path={path}
                  branch={ready(status)?.branch ?? null}
                  paneIndex={props.paneIndex}
                />
              </Match>
              <Match when={stashPlace()} keyed>
                {(place) => (
                  <GitStash
                    path={path}
                    index={place.index}
                    commit={place.commit}
                    message={place.message}
                  />
                )}
              </Match>
            </Switch>
          </>
        )}
      </Show>
      <Show when={props.focused}>
        <GitDialogs />
      </Show>
    </section>
  );
}

const stashPlace = () => {
  const place = gitPlace();
  return place.kind === "stash" ? place : false;
};
