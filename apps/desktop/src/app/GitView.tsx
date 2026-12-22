import {
  createEffect,
  createResource,
  createSignal,
  type JSX,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import { commands, type StatusView } from "../bindings";
import { t } from "../i18n";
import { ready } from "./blocks";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { ForgeItemDetail } from "./ForgeItemDetail";
import { ForgeView } from "./ForgeView";
import { GitChanges } from "./GitChanges";
import { GitDialogs } from "./GitDialogs";
import { focusGitSidebar, PaneHeader, RepoMenu, remoteAction, SidebarButton } from "./GitHeader";
import { GitHistory } from "./GitHistory";
import { GitPipelines } from "./GitPipelines";
import { GitRemoteDialog } from "./GitRemoteDialog";
import { GitSshOverview } from "./GitSshOverview";
import { GitStash } from "./GitStash";
import {
  type GitPlace,
  gitRepoIn,
  gitVersion,
  INBOX_HOME,
  repoAddRequest,
  requestRepoAdd,
  runOperation,
  setGitAsk,
  setGitPlace,
  setGitRepo,
  shownPlaceIn,
  showRepo,
} from "./git";
import { focusPaneIfIdle, showToast } from "./state";

const OPERATION: Record<string, string> = {
  merge: "Merge in progress",
  rebase: "Rebase in progress",
  cherry_pick: "Cherry-pick in progress",
  revert: "Revert in progress",
};

/** The Forges module: the forge inbox and the Git client of the repo picked in the sidebar. */
export function GitView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const [repos, { refetch: refetchRepos }] = createResource(
    () => [gitVersion()] as const,
    () => commands.gitRepos(),
  );
  const active = () => {
    const known = ready(repos) ?? [];
    const own = gitRepoIn(props.paneIndex);
    return known.find((entry) => entry.path === own)?.path ?? known[0]?.path ?? null;
  };
  createEffect(() => {
    if (repos.state === "ready") setGitRepo(active(), props.paneIndex);
  });

  const [status, { refetch: refetchStatus }] = createResource(
    () => (active() ? { repo: active() as string, version: gitVersion() } : false),
    ({ repo }) => commands.gitStatus(repo),
  );
  const conflicts = () => (ready(status)?.files ?? []).filter((file) => file.conflicted).length;
  const place = () => shownPlaceIn(props.paneIndex);
  const inboxPlace = () => {
    const shown = place();
    return shown.kind === "inbox" ? shown : false;
  };
  const reviewPlace = () => {
    const shown = place();
    return shown.kind === "review" ? shown : false;
  };
  const inRepo = () => !inboxPlace() && !reviewPlace() && place().kind !== "overview";
  const noRepo = () => repos.state === "ready" && (ready(repos) ?? []).length === 0;

  // Keys only reach the module from inside it: after a switch, the focus goes back in.
  createEffect(
    on([place, active, () => status.state, () => props.focused], () => {
      if (props.focused) queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }),
  );

  const remote = (action: "fetch" | "pull" | "push") => {
    const path = active();
    if (path) remoteAction(path, action);
  };
  const addRepo = async (path: string | null = null, trusted = false) => {
    try {
      const added = await commands.addGitRepo(path, trusted);
      if (added?.kind === "untrusted") {
        setGitAsk({
          title: t("Trust {name}?", { name: added.path.split(/[\\/]/).pop() ?? added.path }),
          body: t(
            "Its own Git settings run programs when Orbit reads or commits in it ({runs}). Add it only if you trust where it comes from.",
            { runs: added.runs.join(", ") },
          ),
          confirm: t("Trust and add"),
          danger: true,
          run: () => void addRepo(added.path, true),
        });
      } else if (added) {
        await refetchRepos();
        showRepo(added.entry.path, props.paneIndex);
      }
    } catch (failure) {
      showToast(errorMessage(failure, t("This folder isn't a Git repo.")), "error");
    }
  };
  const [remoteOpen, setRemoteOpen] = createSignal(false);
  createEffect(() => {
    const how = repoAddRequest();
    if (!how) return;
    requestRepoAdd(null);
    if (how === "ssh") setRemoteOpen(true);
    else void addRepo();
  });
  const cycleRepo = (step: number) => {
    const known = ready(repos) ?? [];
    const at = known.findIndex((entry) => entry.path === active());
    const next = known[(at + step + known.length) % known.length];
    if (next) showRepo(next.path, props.paneIndex);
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
      "1": () => setGitPlace({ kind: "changes" }, props.paneIndex),
      "2": () => setGitPlace({ kind: "history" }, props.paneIndex),
      b: focusGitSidebar,
    };
    // In the inbox, `[` and `]` switch accounts (handled by the inbox itself).
    const inRepoKeys: Record<string, () => void> = {
      "[": () => cycleRepo(-1),
      "]": () => cycleRepo(1),
      f: () => remote("fetch"),
      p: () => remote("pull"),
      P: () => remote("push"),
    };
    if (reviewPlace()) return;
    const keys = inboxPlace() ? always : { ...always, ...inRepoKeys };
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
      <Show when={reviewPlace()}>
        {(place) => (
          <div class="flex min-h-0 flex-1">
            {/* The list it was opened from stays beside it, when the pane is wide enough. */}
            <Show when={place().from}>
              {(from) => (
                <div class="hidden w-[383px] shrink-0 border-r border-border @4xl:block">
                  <ForgeView
                    paneIndex={props.paneIndex}
                    focused={false}
                    filter={from()}
                    current={place().id}
                  />
                </div>
              )}
            </Show>
            <Show when={place().id} keyed>
              {(id) => (
                <div class="min-h-0 min-w-0 flex-1">
                  <ForgeItemDetail
                    id={id}
                    tab={place().tab}
                    onTab={(tab) => setGitPlace({ ...place(), tab }, props.paneIndex)}
                    onLeave={() => setGitPlace(place().from ?? INBOX_HOME, props.paneIndex)}
                  />
                </div>
              )}
            </Show>
          </div>
        )}
      </Show>
      <Show when={place().kind === "overview" && active()} keyed>
        {(path) => (
          <GitSshOverview
            path={path}
            status={ready(status)}
            onOpenGit={(next) => setGitPlace(next, props.paneIndex)}
          />
        )}
      </Show>
      <Show when={inRepo() && active()} keyed>
        {(path) => (
          <>
            <Show when={ready(status)?.operation}>
              {(operation) => (
                <div
                  role="alert"
                  class="flex flex-wrap items-center gap-2 border-b border-border bg-hover px-3 py-1.5 text-xs"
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
                      class="h-6 rounded-key border border-border bg-elev-2 px-2 text-muted hover:bg-hover hover:text-text"
                    >
                      {t("Abort")}
                    </button>
                    <button
                      type="button"
                      disabled={conflicts() > 0}
                      onClick={() => runOperation(path, t("Continue"), { kind: "continue" })}
                      class="h-6 rounded-key bg-accent px-2 text-accent-contrast hover:bg-accent-hover disabled:opacity-50"
                    >
                      {t("Continue")}
                    </button>
                  </span>
                </div>
              )}
            </Show>
            <Switch>
              <Match when={place().kind === "changes"}>
                <GitChanges path={path} status={status} onRetry={() => void refetchStatus()} />
              </Match>
              <Match when={place().kind === "history"}>
                <GitHistory
                  path={path}
                  branch={ready(status)?.branch ?? null}
                  status={ready(status)}
                  paneIndex={props.paneIndex}
                />
              </Match>
              <Match when={place().kind === "pipelines"}>
                <RepoColumn title={t("CI/CD")} path={path} status={ready(status)}>
                  <GitPipelines path={path} />
                </RepoColumn>
              </Match>
              <Match when={stashOf(place())} keyed>
                {(stash) => (
                  <RepoColumn title={stash.message} path={path} status={ready(status)}>
                    <GitStash
                      path={path}
                      index={stash.index}
                      commit={stash.commit}
                      message={stash.message}
                    />
                  </RepoColumn>
                )}
              </Match>
            </Switch>
          </>
        )}
      </Show>
      <Show when={props.focused}>
        <GitDialogs />
      </Show>
      <GitRemoteDialog
        open={remoteOpen()}
        onClose={() => setRemoteOpen(false)}
        onAdded={async (entry) => {
          setRemoteOpen(false);
          await refetchRepos();
          showRepo(entry.path, props.paneIndex);
        }}
      />
    </section>
  );
}

const stashOf = (place: GitPlace) => (place.kind === "stash" ? place : false);

/** A repo view without a header of its own: its title, the branch and the remote actions. */
function RepoColumn(props: {
  title: string;
  path: string;
  status: StatusView | undefined;
  children: JSX.Element;
}): JSX.Element {
  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <PaneHeader>
        <SidebarButton />
        <h2 class="min-w-0 truncate text-body font-semibold text-text">{props.title}</h2>
        <span class="font-mono text-mono text-muted">{props.status?.branch ?? ""}</span>
        <span class="ml-auto" />
        <RepoMenu path={props.path} status={props.status} />
      </PaneHeader>
      <div class="flex min-h-0 flex-1 flex-col">{props.children}</div>
    </div>
  );
}
