import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ArrowDown from "lucide-solid/icons/arrow-down";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Inbox from "lucide-solid/icons/inbox";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import Plus from "lucide-solid/icons/plus";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Server from "lucide-solid/icons/server";
import X from "lucide-solid/icons/x";
import {
  createEffect,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import { commands, type RemoteAction } from "../bindings";
import { t } from "../i18n";
import { AccountSwitcher } from "../ui/AccountSwitcher";
import { Spinner } from "../ui/Feedback";
import { iconButton, menuContent, menuItem } from "../ui/inputs";
import { dataVersion, ready } from "./blocks";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { ForgeItemDetail } from "./ForgeItemDetail";
import { ForgeView } from "./ForgeView";
import { activeForgeAccount, setForgeAccount, switchableForges } from "./forges";
import { GitChanges } from "./GitChanges";
import { GitDialogs } from "./GitDialogs";
import { GitHistory } from "./GitHistory";
import { GitPipelines } from "./GitPipelines";
import { GitRemoteDialog } from "./GitRemoteDialog";
import { GIT_SIDEBAR_LABEL } from "./GitSidebar";
import { GitStash } from "./GitStash";
import {
  closeRepo,
  gitBusy,
  gitPlace,
  gitRepo,
  gitVersion,
  inRepoTab,
  remoteHost,
  repoAddRequest,
  requestRepoAdd,
  runGit,
  runOperation,
  setGitAsk,
  setGitPlace,
  setGitRepo,
  shownPlace,
  showRepo,
} from "./git";
import { focusPaneIfIdle, setSidebarOpen, showError, showToast, sidebarOpen } from "./state";

const OPERATION: Record<string, string> = {
  merge: "Merge in progress",
  rebase: "Rebase in progress",
  cherry_pick: "Cherry-pick in progress",
  revert: "Revert in progress",
};

/** The Forges module: the forge inbox and the Git client, one tab per repo. */
export function GitView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const [repos, { refetch: refetchRepos }] = createResource(
    () => [gitVersion()] as const,
    () => commands.gitRepos(),
  );
  const [forgeAccounts] = createResource(dataVersion, () => commands.forgeAccounts());
  const forgeSwitchable = () => switchableForges(ready(forgeAccounts) ?? []);
  const [clusterWidth, setClusterWidth] = createSignal(0);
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
  const repoShown = (path: string) => path === active() && inRepoTab(shownPlace());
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
      <div class="relative flex h-11 shrink-0 items-center gap-1.5 border-b border-border px-3">
        <Show when={!sidebarOpen()}>
          <button
            type="button"
            aria-label={t("Show the sidebar")}
            title={t("Show the sidebar")}
            onClick={focusSidebar}
            class={`${iconButton} size-6`}
          >
            <PanelLeftOpen size={13} />
          </button>
        </Show>
        <div
          class="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]"
          style={{ "padding-right": `${clusterWidth()}px` }}
        >
          <div role="tablist" aria-label={t("Repos")} class="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              role="tab"
              aria-selected={!inRepoTab(shownPlace())}
              onClick={() => setGitPlace({ kind: "inbox" })}
              class="flex h-6.5 items-center gap-1.5 rounded-full border px-2.5 text-meta"
              classList={{
                "border-transparent bg-selected text-text": !inRepoTab(shownPlace()),
                "border-border text-muted hover:bg-hover hover:text-text": inRepoTab(shownPlace()),
              }}
            >
              <Inbox size={12} /> {t("Inbox")}
            </button>
            <For each={ready(repos)}>
              {(entry) => (
                <span
                  class="flex h-6.5 items-center rounded-full border text-meta"
                  classList={{
                    "border-transparent bg-selected text-text": repoShown(entry.path),
                    "border-border text-muted hover:bg-hover hover:text-text": !repoShown(
                      entry.path,
                    ),
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={repoShown(entry.path)}
                    title={entry.path}
                    onClick={() => showRepo(entry.path)}
                    class="flex h-full items-center gap-1 pr-1 pl-2.5"
                  >
                    <Show when={remoteHost(entry.path)}>
                      <Server size={11} aria-label={t("Remote")} />
                    </Show>
                    {entry.name}
                  </button>
                  <button
                    type="button"
                    aria-label={t("Close {name}", { name: entry.name })}
                    title={t("Close: Orbit forgets the repo, the folder stays")}
                    onClick={() => void closeRepo(entry)}
                    class="mr-1 flex size-4 items-center justify-center rounded-full hover:bg-hover"
                  >
                    <X size={11} />
                  </button>
                </span>
              )}
            </For>
          </div>
          <DropdownMenu>
            <DropdownMenu.Trigger
              aria-label={t("Add a repo")}
              title={t("Add a repo")}
              class={`${iconButton} size-6`}
            >
              <Plus size={13} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class={menuContent}>
                <DropdownMenu.Item class={menuItem} onSelect={() => void addRepo()}>
                  {t("Add a local folder…")}
                </DropdownMenu.Item>
                <DropdownMenu.Item class={menuItem} onSelect={() => setRemoteOpen(true)}>
                  {t("Add a remote folder (SSH)…")}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
        </div>
        {/* Tabs scroll under this cluster: blurred 2px before it, gone 4px into it. */}
        <div
          ref={(element) => {
            const observer = new ResizeObserver(() => setClusterWidth(element.offsetWidth));
            observer.observe(element);
            onCleanup(() => observer.disconnect());
          }}
          class="absolute inset-y-0 right-0 flex items-center gap-2 pr-3 pl-0.5 backdrop-blur-[1.5px]"
          style={{ background: "linear-gradient(to right, transparent, var(--bg) 6px)" }}
        >
          <Show when={inboxPlace() || reviewPlace()}>
            <AccountSwitcher
              accounts={forgeSwitchable()}
              selected={activeForgeAccount(forgeSwitchable())}
              onSelect={setForgeAccount}
              label={t("GitHub / GitLab accounts")}
            />
            <button
              type="button"
              aria-label={t("Sync now")}
              title={t("Sync now")}
              onClick={() =>
                commands
                  .syncForgesNow()
                  .then(() => showToast(t("Sync started")))
                  .catch((failure: unknown) => showError(failure, t("Couldn't sync.")))
              }
              class={`${iconButton} size-6`}
            >
              <RefreshCw size={13} />
            </button>
          </Show>
          <Show when={!inboxPlace() && !reviewPlace() && ready(status)}>
            {(current) => (
              <span class="flex items-center gap-2 text-xs text-muted">
                <Show when={gitBusy()}>
                  {(label) => (
                    <span class="flex items-center gap-1">
                      <Spinner size={12} /> {label()}…
                    </span>
                  )}
                </Show>
                <span class="font-mono text-mono font-medium text-text">
                  {current().branch ?? t("Detached HEAD")}
                </span>
                <Show when={current().upstream}>
                  <span class="font-mono text-mono">
                    ↑{current().ahead} ↓{current().behind}
                  </span>
                </Show>
                <button
                  type="button"
                  aria-label={t("Fetch")}
                  title={t("Fetch")}
                  onClick={() => remote("fetch", t("Fetch"))}
                  class={`${iconButton} size-6`}
                >
                  <RefreshCw size={13} />
                </button>
                <button
                  type="button"
                  aria-label={t("Pull")}
                  title={t("Pull")}
                  onClick={() => remote("pull", t("Pull"))}
                  class={`${iconButton} size-6`}
                >
                  <ArrowDown size={13} />
                </button>
                <button
                  type="button"
                  aria-label={t("Push")}
                  title={t("Push")}
                  onClick={() => remote("push", t("Push"))}
                  class={`${iconButton} size-6`}
                >
                  <ArrowUp size={13} />
                </button>
              </span>
            )}
          </Show>
        </div>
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
      <Show when={reviewPlace()}>
        {(place) => (
          <div class="flex min-h-0 flex-1">
            {/* The list it was opened from stays beside it, when the pane is wide enough. */}
            <Show when={place().from}>
              {(from) => (
                <div class="hidden w-96 shrink-0 border-r border-border @4xl:block">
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
                    onTab={(tab) => setGitPlace({ ...place(), tab })}
                    onLeave={() => setGitPlace(place().from ?? { kind: "inbox" })}
                  />
                </div>
              )}
            </Show>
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
              <Match when={gitPlace().kind === "pipelines"}>
                <GitPipelines path={path} />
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
      <GitRemoteDialog
        open={remoteOpen()}
        onClose={() => setRemoteOpen(false)}
        onAdded={async (entry) => {
          setRemoteOpen(false);
          await refetchRepos();
          setGitRepo(entry.path);
        }}
      />
    </section>
  );
}

const stashPlace = () => {
  const place = gitPlace();
  return place.kind === "stash" ? place : false;
};
