import AtSign from "lucide-solid/icons/at-sign";
import ChevronDown from "lucide-solid/icons/chevron-down";
import CircleUser from "lucide-solid/icons/circle-user";
import Eye from "lucide-solid/icons/eye";
import FolderPlus from "lucide-solid/icons/folder-plus";
import GitBranch from "lucide-solid/icons/git-branch";
import GitCompare from "lucide-solid/icons/git-compare";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Inbox from "lucide-solid/icons/inbox";
import Plus from "lucide-solid/icons/plus";
import History from "lucide-solid/icons/rotate-ccw-clock";
import Server from "lucide-solid/icons/server";
import Workflow from "lucide-solid/icons/workflow";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  type JSX,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  type BranchView,
  commands,
  type ForgeAccountView,
  type ForgeItemView,
  type RepoEntry,
  type StatusView,
} from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { List } from "../ui/List";
import { openApps } from "./AppsSettings";
import { dataVersion, ready } from "./blocks";
import {
  activeForgeAccount,
  INBOX_LABEL,
  INVOLVEMENT_LABELS,
  knownRepoItems,
  reposByAccount,
  switchableForges,
} from "./forges";
import { remoteAction } from "./GitHeader";
import {
  branchActions,
  type GitAction,
  type GitPlace,
  gitRepo,
  gitVersion,
  INBOX_HOME,
  remoteHost,
  removeRepo,
  requestRepoAdd,
  setGitPlace,
  showActions,
  shownPlace,
  showRepo,
  stashAll,
} from "./git";
import { openExternal } from "./links";
import { persistedSet } from "./persisted-set";
import { focusPaneElement } from "./state";

/** The sidebar list's label: `b` in the Forges module focuses it. */
export const GIT_SIDEBAR_LABEL = "Forges and repos";

/** `section` undefined: a row above every heading (the inbox). `depth`: indent under a repo. */
type Entry = { key: string; section?: string; depth?: number } & (
  | { kind: "inbox"; involvement: string; label: string; count: number }
  | { kind: "account"; account: ForgeAccountView; repos: number; open: boolean }
  /** A forge repo Orbit has no folder of: its items in the inbox. */
  | { kind: "forgeRepo"; account: string; repo: string; count: number; nested: boolean }
  | { kind: "repo"; repo: RepoEntry; active: boolean; status?: StatusView | null }
  | { kind: "changes"; count: number }
  | { kind: "history" }
  | { kind: "branches"; open: boolean }
  | { kind: "branch"; branch: BranchView }
  | { kind: "pulls"; repo: string; count: number }
  | { kind: "pipelines" }
  | { kind: "mentioned"; account: string; repo: string; count: number }
  | { kind: "add"; how: "local" | "ssh" }
);

/** Rows that act on a click (open, fold, add) instead of showing a place. */
type ActionEntry = Extract<Entry, { kind: "repo" | "account" | "branches" | "add" }>;
const acts = (entry: Entry): entry is ActionEntry =>
  entry.kind === "repo" ||
  entry.kind === "account" ||
  entry.kind === "branches" ||
  entry.kind === "add";

function placeKey(place: GitPlace): string {
  switch (place.kind) {
    case "inbox":
      if (place.repo) return "pulls";
      if (place.forgeRepo)
        return place.involvement === "mentioned"
          ? `mentioned:${place.forgeRepo}`
          : `forge-repo:${place.forgeRepo}`;
      return `inbox:${place.involvement ?? "review_requested"}`;
    case "review":
      return placeKey(place.from ?? INBOX_HOME);
    case "changes":
      return "changes";
    case "pipelines":
      return "pipelines";
    case "stash":
      return "history";
    case "history":
      return place.ref ?? "history";
    case "overview":
      return `repo:${gitRepo() ?? ""}`;
  }
}

/** The place key a row stands for: a forge repo's, whichever account lists it. */
const keyOfPlace = (entry: Entry): string =>
  entry.kind === "forgeRepo" ? `forge-repo:${entry.repo}` : entry.key;

function placeOf(entry: Exclude<Entry, ActionEntry>): GitPlace {
  switch (entry.kind) {
    case "inbox":
      return { kind: "inbox", involvement: entry.involvement };
    case "forgeRepo":
      return { kind: "inbox", forgeRepo: entry.repo };
    case "mentioned":
      return { kind: "inbox", involvement: "mentioned", forgeRepo: entry.repo };
    case "pulls":
      return { kind: "inbox", repo: entry.repo };
    case "changes":
      return { kind: "changes" };
    case "pipelines":
      return { kind: "pipelines" };
    case "history":
      return { kind: "history" };
    case "branch":
      return { kind: "history", commit: entry.branch.commit, ref: entry.key };
  }
}

const INVOLVEMENT_ICONS: Record<string, typeof Inbox> = {
  review_requested: Eye,
  assigned: CircleUser,
  authored: GitPullRequest,
  mentioned: AtSign,
};

const [collapsedAccounts, toggleAccount] = persistedSet("orbit.forges.collapsed-accounts");

/**
 * One sidebar whatever the view: the forge inbox, then every repo (local, over SSH, or on a forge
 * only), the open one with its places under it. A click shows, a double click or Enter moves into
 * the view, a right click or `a` lists the actions.
 */
export function GitSidebar(): JSX.Element {
  const [branchesOpen, setBranchesOpen] = createSignal(false);
  const [inbox] = createResource(dataVersion, () => commands.forgeInbox(null));
  const [accounts] = createResource(dataVersion, () => commands.forgeAccounts());
  const [refs] = createResource(
    () => (gitRepo() ? { repo: gitRepo() as string, version: gitVersion() } : false),
    ({ repo }) => commands.gitRefs(repo),
  );
  const [repos] = createResource(gitVersion, () => commands.gitRepos());
  const local = () => (ready(repos) ?? []).filter((repo) => !remoteHost(repo.path));
  // Over SSH only the open repo: each status there costs a round trip to the server.
  const [statuses] = createResource(
    () => ({
      known: (ready(repos) ?? []).filter(
        (repo) => !remoteHost(repo.path) || repo.path === gitRepo(),
      ),
    }),
    ({ known }) =>
      Promise.all(
        known.map((repo) =>
          commands.gitStatus(repo.path).then(
            (status): [string, StatusView | null] => [repo.path, status],
            (failure: unknown): [string, StatusView | null] => {
              console.warn("git status failed for the sidebar", failure);
              return [repo.path, null];
            },
          ),
        ),
      ).then((pairs) => new Map(pairs)),
  );
  /** The forge repos (lower case) Orbit has a folder of: each shows once, as that folder. */
  // Keyed by the paths alone: remotes rarely change, refs are not read again after each action.
  const [cloned] = createResource(
    () =>
      local()
        .map((repo) => repo.path)
        .join("\n"),
    (paths) =>
      Promise.all(
        paths
          .split("\n")
          .filter(Boolean)
          .map((path) =>
            commands.gitRefs(path).then(
              (found) => found.forge_repos.map((name) => name.toLowerCase()),
              (failure: unknown) => {
                console.warn("git refs failed for the sidebar", failure);
                return [];
              },
            ),
          ),
      ).then((names) => new Set(names.flat())),
  );
  const current = () =>
    ready(refs)?.branches.find((branch) => branch.current && !branch.remote) ?? null;
  /** Hidden until Orbit knows which forge repos it has a folder of: none shows twice. */
  const notCloned = (repo: string) => {
    const known = ready(cloned);
    return known ? !known.has(repo.toLowerCase()) : false;
  };
  const activeAccount = () => activeForgeAccount(switchableForges(ready(accounts) ?? []));

  /** The open repo's places, under its row. */
  const placeEntries = (path: string, section: string): Entry[] => {
    const loaded = ready(refs);
    const place = shownPlace();
    const onBranch = place.kind === "history" && Boolean(place.ref?.startsWith("branch:"));
    const open = branchesOpen() || onBranch;
    const list: Entry[] = [
      {
        key: "changes",
        section,
        depth: 1,
        kind: "changes",
        count: ready(statuses)?.get(path)?.files.length ?? 0,
      },
      { key: "history", section, depth: 1, kind: "history" },
      { key: "branches", section, depth: 1, kind: "branches", open },
    ];
    if (open)
      for (const branch of (loaded?.branches ?? []).filter((entry) => !entry.remote))
        list.push({ key: `branch:${branch.name}`, section, depth: 2, kind: "branch", branch });
    if ((loaded?.forge_repos ?? []).length > 0)
      list.push(
        {
          key: "pulls",
          section,
          depth: 1,
          kind: "pulls",
          repo: path,
          count: knownRepoItems(path)?.length ?? 0,
        },
        { key: "pipelines", section, depth: 1, kind: "pipelines" },
      );
    return list;
  };

  /** Orbit's repos, the open one unfolded. */
  const repoEntries = (section: string): Entry[] => {
    const list: Entry[] = [];
    for (const repo of ready(repos) ?? []) {
      const active = repo.path === gitRepo();
      list.push({
        key: `repo:${repo.path}`,
        section,
        kind: "repo",
        repo,
        active,
        status: ready(statuses)?.get(repo.path),
      });
      if (active) list.push(...placeEntries(repo.path, section));
    }
    return list;
  };
  const addEntries = (section: string): Entry[] => [
    { key: "add:local", section, kind: "add", how: "local" },
    { key: "add:ssh", section, kind: "add", how: "ssh" },
  ];

  /** Several accounts: each with its forge repos, folded on demand. */
  const accountEntries = (items: readonly ForgeItemView[]): Entry[] => {
    const linked = ready(accounts) ?? [];
    if (linked.length < 2) return [];
    const section = t("Accounts");
    const byAccount = reposByAccount(items);
    const list: Entry[] = [];
    for (const account of linked) {
      const shown = (byAccount.get(account.id) ?? []).filter(({ repo }) => notCloned(repo));
      const open = !collapsedAccounts().has(account.id);
      list.push({
        key: `account:${account.id}`,
        section,
        kind: "account",
        account,
        repos: shown.length,
        open,
      });
      if (!open) continue;
      for (const { repo, count } of shown)
        list.push({
          key: `forge-repo:${account.id}:${repo}`,
          section,
          kind: "forgeRepo",
          account: account.id,
          repo,
          count,
          nested: true,
        });
    }
    return list;
  };

  /** One account: its forge repos join Orbit's, and where it is mentioned follows. */
  const oneAccountEntries = (
    items: readonly ForgeItemView[],
    account: string,
    section: string,
  ): { repos: Entry[]; mentioned: Entry[] } => {
    const own = items.filter((item) => item.account_id === account);
    const repos = (reposByAccount(own).get(account) ?? []).filter(({ repo }) => notCloned(repo));
    const mentioned =
      reposByAccount(own.filter((item) => item.involvement === "mentioned")).get(account) ?? [];
    return {
      repos: repos.map(
        ({ repo, count }): Entry => ({
          key: `forge-repo:${account}:${repo}`,
          section,
          kind: "forgeRepo",
          account,
          repo,
          count,
          nested: false,
        }),
      ),
      mentioned: mentioned.map(
        ({ repo, count }): Entry => ({
          key: `mentioned:${repo}`,
          section: t("Mentioned in"),
          kind: "mentioned",
          account,
          repo,
          count,
        }),
      ),
    };
  };

  const entries = createMemo<Entry[]>(() => {
    const items = ready(inbox) ?? [];
    const account = activeAccount();
    const counted = account ? items.filter((item) => item.account_id === account) : items;
    const list: Entry[] = Object.entries(INVOLVEMENT_LABELS).map(
      ([involvement, label]): Entry => ({
        key: `inbox:${involvement}`,
        kind: "inbox",
        involvement,
        label,
        count: counted.filter((item) => item.involvement === involvement).length,
      }),
    );
    const section = t("Repositories");
    const linked = ready(accounts) ?? [];
    const [only] = linked;
    const single = only && linked.length === 1 ? oneAccountEntries(items, only.id, section) : null;
    list.push(
      ...accountEntries(items),
      ...repoEntries(section),
      ...(single?.repos ?? []),
      ...addEntries(section),
      ...(single?.mentioned ?? []),
    );
    return list;
  });

  // A repo, a fold or an add row is no place of its own: the cursor rests on it.
  const [cursor, setCursor] = createSignal<string | null>(null);
  // Another view or repo picked elsewhere (keys, a split, an item): the row of that place again.
  createEffect(on([shownPlace, gitRepo], () => setCursor(null), { defer: true }));
  const selected = () => {
    const at = (key: string) => entries().findIndex((entry) => keyOfPlace(entry) === key);
    const resting = entries().findIndex((entry) => entry.key === cursor());
    if (resting >= 0) return resting;
    // A branch folded away or deleted: its repo's history, else the inbox.
    const found = [placeKey(shownPlace()), "history", placeKey(INBOX_HOME)]
      .map(at)
      .find((index) => index >= 0);
    return found ?? 0;
  };

  const act = (entry: ActionEntry) => {
    if (entry.kind === "add") return requestRepoAdd(entry.how);
    if (entry.kind === "account") return toggleAccount(entry.account.id);
    if (entry.kind === "branches") return setBranchesOpen(!entry.open);
    setCursor(null);
    showRepo(entry.repo.path);
  };
  /** Moves into the view: a repo opens first; a fold or an add row only does its click. */
  const enter = (index: number) => {
    const entry = entries()[index];
    if (!entry) return;
    if (acts(entry)) act(entry);
    if (!acts(entry) || entry.kind === "repo") focusPaneElement();
  };
  const forgeUrl = (account: string, repo: string) => {
    const host = (ready(accounts) ?? []).find((entry) => entry.id === account)?.host;
    return host ? `https://${host}/${repo}` : null;
  };
  const repoActions = (repo: RepoEntry): GitAction[] => [
    { label: t("Fetch"), run: () => remoteAction(repo.path, "fetch") },
    { label: t("Pull"), run: () => remoteAction(repo.path, "pull") },
    { label: t("Push"), run: () => remoteAction(repo.path, "push") },
    { label: t("Stash all changes…"), run: () => stashAll(repo.path) },
    { label: t("Remove from Orbit…"), danger: true, run: () => removeRepo(repo) },
  ];
  const showMenu = (index: number) => {
    const entry = entries()[index];
    const path = gitRepo();
    if (entry?.kind === "repo") showActions(entry.repo.name, repoActions(entry.repo));
    else if (entry?.kind === "forgeRepo" || entry?.kind === "mentioned") {
      const url = forgeUrl(entry.account, entry.repo);
      if (url)
        showActions(entry.repo, [{ label: t("Open in browser"), run: () => openExternal(url) }]);
    } else if (entry?.kind === "branch" && path)
      showActions(
        entry.branch.name,
        branchActions(path, entry.branch, current()?.name ?? null, ready(refs)?.remotes),
      );
  };

  /** A heading; the accounts' has a `+` that links one more. */
  const SectionTitle = (props: { section: string }) => (
    <span class="flex w-full items-center gap-1.5">
      {props.section}
      <Show when={props.section === t("Accounts")}>
        <span class="font-mono text-mono normal-case">{(ready(accounts) ?? []).length}</span>
        <button
          type="button"
          tabindex="-1"
          aria-label={t("Link GitHub or GitLab in Apps")}
          title={t("Link GitHub or GitLab in Apps")}
          onClick={() => openApps("github")}
          class="pointer-events-auto ml-auto flex size-5 items-center justify-center rounded-key text-accent hover:bg-hover"
        >
          <Plus size={13} />
        </button>
      </Show>
    </span>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keys and double clicks bubble up from the list inside
    <div
      class="-mx-2 min-h-0 flex-1"
      ref={(element) =>
        // The second click of a double click lands on whatever row the first one moved there.
        element.addEventListener(
          "click",
          (event) => {
            if (event.detail > 1) event.stopPropagation();
          },
          true,
        )
      }
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.target instanceof HTMLElement && event.target.closest("button")) return;
        if (event.key === "a") showMenu(selected());
        else if (event.key === "Enter") enter(selected());
        else return;
        event.preventDefault();
      }}
      onDblClick={() => {
        const entry = entries()[selected()];
        if (entry && (!acts(entry) || entry.kind === "repo")) focusPaneElement();
      }}
    >
      <List
        items={entries()}
        label={t(GIT_SIDEBAR_LABEL)}
        rowHeight={32}
        rowHeightOf={(entry) =>
          entry.kind === "repo" && !remoteHost(entry.repo.path) ? 44 : undefined
        }
        selectedIndex={selected()}
        onSelect={(index) => {
          const entry = entries()[index];
          if (!entry) return;
          if (acts(entry)) return setCursor(entry.key);
          setCursor(null);
          setGitPlace(placeOf(entry));
        }}
        onRowClick={(index) => {
          const entry = entries()[index];
          if (entry && acts(entry)) act(entry);
        }}
        sectionOf={(entry) => entry.section}
        renderSection={(section) => <SectionTitle section={section} />}
        onRowMenu={showMenu}
        renderRow={(entry) => <SidebarRow entry={entry} />}
      />
    </div>
  );
}

/** The open repo, the current branch and every account: filled like a selection. */
const marked =
  "-mx-2 self-stretch rounded-key bg-hover px-2 text-text in-data-[selected]:bg-transparent";

function SidebarRow(props: { entry: Entry }): JSX.Element {
  const icon = "shrink-0 text-muted in-data-selected:text-accent";
  return (
    <div class="group/row flex w-full min-w-0 items-center gap-2 self-stretch text-row text-muted in-data-selected:text-text">
      <Show when={props.entry.depth}>
        {(depth) => <span class="shrink-0" style={{ width: `${depth() * 12}px` }} />}
      </Show>
      <Switch>
        <Match when={props.entry.kind === "inbox" && props.entry}>
          {(entry) => (
            <>
              <Dynamic
                component={INVOLVEMENT_ICONS[entry().involvement] ?? Inbox}
                size={14}
                class={icon}
              />
              <span class="truncate">{t(entry().label)}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "changes" && props.entry}>
          {(entry) => (
            <>
              <GitCompare size={14} class={icon} />
              <span class="truncate">{t("Changes")}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "history"}>
          <History size={14} class={icon} />
          <span class="truncate">{t("History")}</span>
        </Match>
        <Match when={props.entry.kind === "branches" && props.entry}>
          {(entry) => (
            <>
              <GitBranch size={14} class={icon} />
              <span class="truncate">{t("Branches")}</span>
              <ChevronDown
                size={12}
                aria-hidden="true"
                class="ml-auto shrink-0 transition-transform"
                classList={{ "-rotate-90": !entry().open }}
              />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "branch" && props.entry}>
          {(entry) => (
            <span
              class={`${entry().branch.current ? marked : ""} flex min-w-0 flex-1 items-center gap-2`}
            >
              <GitBranch size={14} class={icon} />
              <span class="truncate font-mono text-mono">{entry().branch.name}</span>
              <Show when={entry().branch.ahead > 0}>
                <span class="ml-auto shrink-0 font-mono text-mono text-muted">
                  ↑{entry().branch.ahead}
                </span>
              </Show>
            </span>
          )}
        </Match>
        <Match when={props.entry.kind === "pulls" && props.entry}>
          {(entry) => (
            <>
              <GitPullRequest size={14} class={icon} />
              <span class="truncate">{t(INBOX_LABEL)}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "pipelines"}>
          <Workflow size={14} class={icon} />
          <span class="truncate">{t("CI/CD")}</span>
        </Match>
        <Match when={props.entry.kind === "repo" && props.entry}>
          {(entry) => (
            <span class={`${entry().active ? marked : ""} flex min-w-0 flex-1 items-center gap-2`}>
              <Show
                when={remoteHost(entry().repo.path)}
                fallback={<RepoRow repo={entry().repo} status={entry().status} />}
              >
                {(host) => (
                  <RepoLine
                    name={entry().repo.path.split("/").filter(Boolean).pop() ?? entry().repo.name}
                    title={`${host()}:${entry().repo.path.slice(`ssh://${host()}`.length)}`}
                    count={entry().status?.ahead ? `↑${entry().status?.ahead}` : null}
                  />
                )}
              </Show>
            </span>
          )}
        </Match>
        <Match when={props.entry.kind === "account" && props.entry}>
          {(entry) => (
            <span class={`${marked} flex min-w-0 flex-1 items-center gap-2`}>
              <Avatar name={entry().account.login} src={entry().account.avatar} size={16} />
              <span class="truncate font-medium">@{entry().account.login}</span>
              <span class="ml-auto shrink-0 text-meta text-muted">
                {entry().repos === 1 ? t("1 repo") : t("{count} repos", { count: entry().repos })}
              </span>
              <ChevronDown
                size={12}
                aria-hidden="true"
                class="shrink-0 transition-transform"
                classList={{ "-rotate-90": !entry().open }}
              />
            </span>
          )}
        </Match>
        <Match when={props.entry.kind === "forgeRepo" && props.entry}>
          {(entry) => (
            <RepoLine
              name={entry().repo}
              nested={entry().nested}
              count={entry().count > 0 ? String(entry().count) : null}
            />
          )}
        </Match>
        <Match when={props.entry.kind === "mentioned" && props.entry}>
          {(entry) => (
            <>
              <AtSign size={14} class={icon} />
              <span class="truncate">{entry().repo}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "add" && props.entry}>
          {(entry) => (
            <>
              <Show when={entry().how === "ssh"} fallback={<FolderPlus size={14} class={icon} />}>
                <Server size={14} class={icon} />
              </Show>
              <span class="truncate text-muted">
                {entry().how === "ssh" ? t("Add a remote folder (SSH)…") : t("Add a local folder…")}
              </span>
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}

/** A forge repo, or a repo over SSH drawn the same way: one line with its name and a count. */
function RepoLine(props: {
  name: string;
  nested?: boolean;
  count?: string | null;
  title?: string;
}): JSX.Element {
  return (
    <span class="flex min-w-0 flex-1 items-center gap-2" title={props.title}>
      <Show when={props.nested}>
        <span class="w-3 shrink-0" />
      </Show>
      <GitBranch size={14} class="shrink-0 text-muted in-data-selected:text-accent" />
      <span class="truncate" classList={{ "font-mono text-mono": props.nested }}>
        {props.name}
      </span>
      <Show when={props.count}>
        <span class="ml-auto shrink-0 font-mono text-mono text-muted tabular-nums">
          {props.count}
        </span>
      </Show>
    </span>
  );
}

/** A local repo on two lines: its name and branch, then how it stands. */
function RepoRow(props: { repo: RepoEntry; status?: StatusView | null }): JSX.Element {
  const standing = () => {
    const status = props.status;
    if (!status) return null;
    if (status.behind > 0) return t("{count} commits behind", { count: status.behind });
    if (status.ahead > 0) return t("{count} commits ahead", { count: status.ahead });
    return t("up to date");
  };
  return (
    <>
      <GitBranch size={14} class="-mt-4 shrink-0 text-muted in-data-selected:text-accent" />
      <span class="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
        <span class="flex min-w-0 items-center gap-2">
          <span class="truncate">{props.repo.name}</span>
          <span class="ml-auto shrink-0 truncate font-mono text-mono text-muted">
            {props.status?.branch ?? ""}
          </span>
        </span>
        <span class="flex min-w-0 items-center gap-1 text-meta text-muted">
          <Show when={standing()}>
            {(text) => (
              <>
                <span
                  class="size-1.5 shrink-0 rounded-full"
                  classList={{
                    "bg-success": (props.status?.behind ?? 0) === 0,
                    "bg-warning": (props.status?.behind ?? 0) > 0,
                  }}
                />
                <span class="truncate">{text()}</span>
              </>
            )}
          </Show>
        </span>
      </span>
    </>
  );
}

function Count(props: { value: number }): JSX.Element {
  return (
    <Show when={props.value > 0}>
      <span class="ml-auto shrink-0 font-mono text-mono text-muted tabular-nums">
        {props.value}
      </span>
    </Show>
  );
}
