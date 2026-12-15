import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import AtSign from "lucide-solid/icons/at-sign";
import ChevronDown from "lucide-solid/icons/chevron-down";
import CircleUser from "lucide-solid/icons/circle-user";
import Eye from "lucide-solid/icons/eye";
import FolderPlus from "lucide-solid/icons/folder-plus";
import GitBranch from "lucide-solid/icons/git-branch";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Inbox from "lucide-solid/icons/inbox";
import Plus from "lucide-solid/icons/plus";
import History from "lucide-solid/icons/rotate-ccw-clock";
import Server from "lucide-solid/icons/server";
import Workflow from "lucide-solid/icons/workflow";
import X from "lucide-solid/icons/x";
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
import { Dynamic } from "solid-js/web";
import fourchetteIcon from "../assets/fourchette.svg";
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
import { menuContent, menuItem } from "../ui/inputs";
import { List } from "../ui/List";
import { openApps } from "./AppsSettings";
import { dataVersion, ready } from "./blocks";
import {
  forgeAccount,
  INBOX_LABEL,
  INVOLVEMENT_LABELS,
  reposByAccount,
  setForgeAccount,
} from "./forges";
import {
  branchActions,
  closeRepo,
  type GitPlace,
  gitRepo,
  gitVersion,
  inRepoTab,
  openGitAt,
  remoteHost,
  requestRepoAdd,
  setGitPlace,
  showActions,
  shownPlace,
  showRepo,
} from "./git";
import { openExternal } from "./links";
import { persistedSet } from "./persisted-set";
import { focusPaneElement } from "./state";

/** The sidebar list's label: `b` in the Forges module focuses it. */
export const GIT_SIDEBAR_LABEL = "Forges and repos";

/** "Git" over a local repo's views, "Forges" over the inbox and a repo over SSH. */
export const gitSidebarTitle = (): string =>
  gitRepo() && inRepoTab(shownPlace()) ? t("Git") : t("Forges");

/** `section` undefined: a row above every heading (the module's own places). */
type Entry = { key: string; section?: string } & (
  | { kind: "inbox"; involvement?: string; label: string; count: number }
  | { kind: "pulls"; repos: readonly string[]; count: number }
  | { kind: "changes"; count: number }
  | { kind: "pipelines" }
  | { kind: "history" }
  | { kind: "branches"; branch: BranchView }
  | { kind: "branch"; branch: BranchView }
  /** `flat`: a repo over SSH drawn like the account repos above it, so it follows their indent. */
  | {
      kind: "repo";
      repo: RepoEntry;
      active: boolean;
      status?: StatusView | null;
      flat?: boolean;
    }
  | { kind: "account"; account: ForgeAccountView; repos: number; open: boolean }
  /** `flat`: one account's repos under "Repositories", not nested under its account row. */
  | { kind: "forgeRepo"; account: string; repo: string; count: number; flat?: boolean }
  | { kind: "mentioned"; account: string; repo: string; count: number }
  | { kind: "add"; how: "local" | "ssh" }
);

/** Rows that act on a click instead of showing a place. */
type ActionEntry = Extract<Entry, { kind: "repo" | "add" }>;
const acts = (entry: Entry): entry is ActionEntry => entry.kind === "repo" || entry.kind === "add";

function placeKey(place: GitPlace): string {
  switch (place.kind) {
    case "inbox":
      if (place.forgeRepo && place.involvement === "mentioned")
        return `mentioned:${forgeAccount() ?? ""}:${place.forgeRepo}`;
      if (place.forgeRepo) return `forge-repo:${forgeAccount() ?? ""}:${place.forgeRepo}`;
      if (place.repos) return "pulls";
      // The whole inbox of the picked account: its row in the accounts.
      return place.involvement ? `inbox:${place.involvement}` : `account:${forgeAccount() ?? ""}`;
    case "review":
      return place.from ? placeKey(place.from) : "inbox:";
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

function placeOf(entry: Exclude<Entry, ActionEntry>): GitPlace {
  switch (entry.kind) {
    case "inbox":
      return { kind: "inbox", involvement: entry.involvement };
    case "account":
      return { kind: "inbox" };
    case "pulls":
      return { kind: "inbox", repos: entry.repos };
    case "forgeRepo":
      return { kind: "inbox", forgeRepo: entry.repo };
    case "mentioned":
      return { kind: "inbox", involvement: "mentioned", forgeRepo: entry.repo };
    case "changes":
      return { kind: "changes" };
    case "pipelines":
      return { kind: "pipelines" };
    case "history":
      return { kind: "history" };
    case "branches":
      return { kind: "history", commit: entry.branch.commit, ref: `branch:${entry.branch.name}` };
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

/** The inbox's own places: every account's PRs and issues, not one repo's. */
const inInbox = (place: GitPlace): boolean => !inRepoTab(place);

const [collapsedAccounts, toggleAccount] = persistedSet("orbit.forges.collapsed-accounts");

/**
 * The Forges sidebar follows the tab: the forge inbox by involvement with its accounts and repos
 * over SSH, or the local repo's places (changes, history and its branches).
 */
export function GitSidebar(): JSX.Element {
  const [inbox] = createResource(dataVersion, () => commands.forgeInbox(null));
  const [accounts] = createResource(dataVersion, () => commands.forgeAccounts());
  const [refs] = createResource(
    () => (gitRepo() ? { repo: gitRepo() as string, version: gitVersion() } : false),
    ({ repo }) => commands.gitRefs(repo),
  );
  const [repos] = createResource(
    () => [gitVersion(), gitRepo()] as const,
    () => commands.gitRepos(),
  );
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
  const current = () =>
    ready(refs)?.branches.find((branch) => branch.current && !branch.remote) ?? null;
  /** Local repos in Git, repos over SSH in the inbox; while a section is empty, a row says how. */
  const repoEntries = (how: "local" | "ssh"): Entry[] => {
    const section = how === "ssh" ? t("Repos over SSH") : t("Repositories");
    const entry = (repo: RepoEntry): Entry => ({
      key: `repo:${repo.path}`,
      section,
      kind: "repo",
      repo,
      active: repo.path === gitRepo(),
      status: ready(statuses)?.get(repo.path),
      flat: (ready(accounts) ?? []).length <= 1,
    });
    const shown = (ready(repos) ?? []).filter(
      (repo) => Boolean(remoteHost(repo.path)) === (how === "ssh"),
    );
    if (shown.length === 0) return [{ key: `add:${how}`, section, kind: "add", how }];
    return shown.map(entry);
  };
  /** Each linked account, then the repos where it has items: picking one narrows the inbox. */
  const accountEntries = (items: readonly ForgeItemView[]): Entry[] => {
    const linked = ready(accounts) ?? [];
    if (linked.length === 0) return [];
    const section = t("Accounts");
    const byAccount = reposByAccount(items);
    const list: Entry[] = [];
    for (const account of linked) {
      const repos = byAccount.get(account.id) ?? [];
      const open = !collapsedAccounts().has(account.id);
      list.push({
        key: `account:${account.id}`,
        section,
        kind: "account",
        account,
        repos: repos.length,
        open,
      });
      if (!open) continue;
      for (const { repo, count } of repos)
        list.push({
          key: `forge-repo:${account.id}:${repo}`,
          section,
          kind: "forgeRepo",
          account: account.id,
          repo,
          count,
        });
    }
    return list;
  };

  /** The only linked account: its repos, then where it is mentioned, instead of an accounts tree. */
  const oneAccountEntries = (items: readonly ForgeItemView[], account: string): Entry[] => {
    const own = items.filter((item) => item.account_id === account);
    const repos = reposByAccount(own).get(account) ?? [];
    const mentioned =
      reposByAccount(own.filter((item) => item.involvement === "mentioned")).get(account) ?? [];
    const section = t("Repositories · {count}", { count: repos.length });
    return [
      ...repos.map(
        ({ repo, count }): Entry => ({
          key: `forge-repo:${account}:${repo}`,
          section,
          kind: "forgeRepo",
          account,
          repo,
          count,
          flat: true,
        }),
      ),
      ...mentioned.map(
        ({ repo, count }): Entry => ({
          key: `mentioned:${account}:${repo}`,
          section: t("Mentioned in"),
          kind: "mentioned",
          account,
          repo,
          count,
        }),
      ),
    ];
  };
  const forgeEntries = (items: readonly ForgeItemView[]): Entry[] => {
    const linked = ready(accounts) ?? [];
    const [only] = linked;
    return only && linked.length === 1 ? oneAccountEntries(items, only.id) : accountEntries(items);
  };

  const entries = createMemo<Entry[]>(() => {
    const items = ready(inbox) ?? [];
    const inboxEntries: Entry[] = [];
    for (const [involvement, label] of Object.entries(INVOLVEMENT_LABELS)) {
      inboxEntries.push({
        key: `inbox:${involvement}`,
        kind: "inbox",
        involvement,
        label,
        count: items.filter((item) => item.involvement === involvement).length,
      });
    }
    const path = gitRepo();
    const loaded = ready(refs);
    if (!path || inInbox(shownPlace()))
      return [...inboxEntries, ...forgeEntries(items), ...repoEntries("ssh")];
    const status = ready(statuses)?.get(path);
    const list: Entry[] = [{ key: "changes", kind: "changes", count: status?.files.length ?? 0 }];
    list.push({ key: "history", kind: "history" });
    const head = current();
    if (head) list.push({ key: "branches", kind: "branches", branch: head });
    // Opened from the repo menu: a row only while shown, so the sidebar says where you are.
    const place = shownPlace();
    if (place.kind === "inbox" && place.repos) {
      const repos = place.repos.map((repo) => repo.toLowerCase());
      const count = items.filter((item) => repos.includes(item.repo.toLowerCase())).length;
      list.push({ key: "pulls", kind: "pulls", repos: place.repos, count });
    }
    if (place.kind === "pipelines") list.push({ key: "pipelines", kind: "pipelines" });
    if (place.kind === "changes") return [...list, ...repoEntries("local")];
    if (!loaded) return list;
    for (const branch of loaded.branches.filter((entry) => !entry.remote)) {
      list.push({
        key: `branch:${branch.name}`,
        section: t("Branches"),
        kind: "branch",
        branch,
      });
    }
    return list;
  });
  // A remote folder, a repo or an add row is no place of its own: the cursor rests on it.
  const [folderCursor, setFolderCursor] = createSignal<string | null>(null);
  const selected = () => {
    const folder = entries().findIndex((entry) => entry.key === folderCursor());
    if (folder >= 0) return folder;
    const place = shownPlace();
    const at = entries().findIndex((entry) => entry.key === placeKey(place));
    // A renamed or deleted branch: still in the history.
    const fallback = place.kind === "history" ? "history" : "inbox:review_requested";
    return at >= 0
      ? at
      : Math.max(
          0,
          entries().findIndex((entry) => entry.key === fallback),
        );
  };

  const act = (entry: ActionEntry) => {
    if (entry.kind === "add") return requestRepoAdd(entry.how);
    // A local repo stays on Changes: the list must not move under a double click.
    if (remoteHost(entry.repo.path)) showRepo(entry.repo.path);
    else openGitAt(entry.repo.path);
  };
  const openRepo = (path: string) => {
    showRepo(path);
    if (!remoteHost(path)) setGitPlace({ kind: "history" });
  };
  /** A forge repo's folder on this computer, or its web page when Orbit knows none. */
  const openForgeRepo = async (account: string, name: string) => {
    const local = (ready(repos) ?? []).filter((repo) => !remoteHost(repo.path));
    const clones = await Promise.all(
      local.map((repo) =>
        commands.gitRefs(repo.path).then(
          (found) => found.forge_repos.some((own) => own.toLowerCase() === name.toLowerCase()),
          (failure: unknown) => {
            console.warn("git refs failed for the sidebar", failure);
            return false;
          },
        ),
      ),
    );
    const clone = local[clones.indexOf(true)];
    if (clone) return openRepo(clone.path);
    const host = (ready(accounts) ?? []).find((entry) => entry.id === account)?.host;
    if (host) openExternal(`https://${host}/${name}`);
  };
  const showRepoActions = (repo: RepoEntry) =>
    showActions(repo.name, [
      remoteHost(repo.path)
        ? { label: t("Add a remote folder (SSH)…"), run: () => requestRepoAdd("ssh") }
        : { label: t("Add a local folder…"), run: () => requestRepoAdd("local") },
      { label: t("Remove from Orbit"), danger: true, run: () => void closeRepo(repo) },
    ]);
  const open = (index: number) => {
    const entry = entries()[index];
    if (entry?.kind === "repo") return openRepo(entry.repo.path);
    if (entry?.kind === "forgeRepo" || entry?.kind === "mentioned")
      return void openForgeRepo(entry.account, entry.repo);
    if (entry && acts(entry)) return act(entry);
    const path = gitRepo();
    if (!entry || !path) return;
    if (entry.kind === "branch" || entry.kind === "branches")
      showActions(
        entry.branch.name,
        branchActions(path, entry.branch, current()?.name ?? null, ready(refs)?.remotes),
      );
    else focusPaneElement();
  };
  const showMenu = (index: number) => {
    const entry = entries()[index];
    if (entry?.kind === "repo") showRepoActions(entry.repo);
    else if (entry?.kind === "branch" || entry?.kind === "branches") open(index);
  };

  /** A heading; the accounts' has a `+` that links one more, the repos' one that adds a repo. */
  const SectionTitle = (props: { section: string }) => (
    <span class="flex w-full items-center gap-1.5">
      {props.section}
      <Show
        when={
          props.section === t("Repositories") || props.section === t("Repos over SSH")
            ? props.section
            : false
        }
      >
        {(section) => (
          <button
            type="button"
            tabindex="-1"
            aria-label={
              section() === t("Repos over SSH")
                ? t("Add a remote folder (SSH)…")
                : t("Add a local folder…")
            }
            title={
              section() === t("Repos over SSH")
                ? t("Add a remote folder (SSH)…")
                : t("Add a local folder…")
            }
            onClick={() => requestRepoAdd(section() === t("Repos over SSH") ? "ssh" : "local")}
            class="pointer-events-auto ml-auto flex size-5 items-center justify-center rounded-key text-accent hover:bg-hover"
          >
            <Plus size={13} />
          </button>
        )}
      </Show>
      <Show when={props.section === t("Accounts")}>
        <Show when={(ready(accounts) ?? []).length > 1}>
          <span class="font-mono text-mono normal-case">{(ready(accounts) ?? []).length}</span>
        </Show>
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
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: `a` bubbles up from the list inside */}
      <div
        class="-mx-2 min-h-0 flex-1"
        onKeyDown={(event) => {
          if (event.key !== "a" || event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          showMenu(selected());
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
            if (acts(entry)) return setFolderCursor(entry.key);
            setFolderCursor(null);
            if (entry.kind === "forgeRepo" || entry.kind === "mentioned")
              setForgeAccount(entry.account);
            if (entry.kind === "account") setForgeAccount(entry.account.id);
            setGitPlace(placeOf(entry));
          }}
          onRowClick={(index) => {
            const entry = entries()[index];
            if (entry && acts(entry)) act(entry);
          }}
          onOpen={open}
          sectionOf={(entry) => entry.section}
          renderSection={(section) => <SectionTitle section={section} />}
          onRowMenu={showMenu}
          renderRow={(entry) => <SidebarRow entry={entry} />}
        />
      </div>
    </>
  );
}

/** The current repo, branch and every account: filled like a selection, under the row's own. */
const marked =
  "-mx-2 self-stretch rounded-key bg-hover px-2 text-text in-data-[selected]:bg-transparent";

function SidebarRow(props: { entry: Entry }): JSX.Element {
  const icon = "shrink-0 text-muted in-data-selected:text-accent";
  return (
    <div class="group/row flex w-full min-w-0 items-center gap-2 self-stretch text-row text-muted in-data-selected:text-text">
      <Switch>
        <Match when={props.entry.kind === "inbox" && props.entry}>
          {(entry) => (
            <>
              <Dynamic
                component={INVOLVEMENT_ICONS[entry().involvement ?? ""] ?? Inbox}
                size={14}
                class={icon}
              />
              <span class="truncate">{t(entry().label)}</span>
              <Count value={entry().count} />
            </>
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
        <Match when={props.entry.kind === "changes" && props.entry}>
          {(entry) => (
            <>
              <GitPullRequest size={14} class={icon} />
              <span class="truncate">{t("Changes")}</span>
              <Count value={entry().count} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "pipelines"}>
          <Workflow size={14} class={icon} />
          <span class="truncate">{t("CI/CD")}</span>
        </Match>
        <Match when={props.entry.kind === "history"}>
          <History size={14} class={icon} />
          <span class="truncate">{t("History")}</span>
        </Match>
        <Match when={props.entry.kind === "branches"}>
          <GitBranch size={14} class={icon} />
          <span class="truncate">{t("Branches")}</span>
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
                    flat={entry().flat}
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
              <button
                type="button"
                tabindex="-1"
                aria-label={
                  entry().open
                    ? t("Fold {name}", { name: entry().account.login })
                    : t("Unfold {name}", { name: entry().account.login })
                }
                aria-expanded={entry().open}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleAccount(entry().account.id);
                }}
                class="flex size-5 shrink-0 items-center justify-center rounded-key text-muted hover:bg-hover hover:text-text"
              >
                <ChevronDown
                  size={12}
                  class="transition-transform"
                  classList={{ "-rotate-90": !entry().open }}
                />
              </button>
            </span>
          )}
        </Match>
        <Match when={props.entry.kind === "forgeRepo" && props.entry}>
          {(entry) => (
            <RepoLine
              name={entry().repo}
              flat={entry().flat}
              count={!entry().flat && entry().count > 0 ? String(entry().count) : null}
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
      </Switch>
    </div>
  );
}

/** A forge repo, or a repo over SSH drawn the same way: one line with its name and a count. */
function RepoLine(props: {
  name: string;
  flat?: boolean;
  count?: string | null;
  title?: string;
}): JSX.Element {
  return (
    <span class="flex min-w-0 flex-1 items-center gap-2" title={props.title}>
      <Show when={!props.flat}>
        <span class="w-3 shrink-0" />
      </Show>
      <GitBranch size={14} class="shrink-0 text-muted in-data-selected:text-accent" />
      <span class="truncate" classList={{ "font-mono text-mono": !props.flat }}>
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
      <button
        type="button"
        tabindex="-1"
        aria-label={t("Remove {name} from Orbit", { name: props.repo.name })}
        title={t("Remove from Orbit: the folder stays")}
        onClick={(event) => {
          event.stopPropagation();
          void closeRepo(props.repo);
        }}
        class="hidden size-5 shrink-0 items-center justify-center rounded-key text-muted hover:bg-hover hover:text-text group-hover/row:flex"
      >
        <X size={12} />
      </button>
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

const FOURCHETTE_URL = "https://github.com/dovatgabriel/fourchette";

/** The sidebar's title, a menu that switches between the forge inbox and a local repo's Git. */
export function GitSidebarTitle(): JSX.Element {
  const [repos] = createResource(gitVersion, () => commands.gitRepos());
  const groupLabel = "px-2 pt-2 pb-1 text-label text-muted uppercase";
  return (
    <h2 class="min-w-0 text-body font-semibold">
      <DropdownMenu>
        <DropdownMenu.Trigger
          title={t("Switch between Forges and Git")}
          class="group/title -mx-1.5 flex h-6 items-center gap-1 rounded-key px-1.5 hover:bg-hover"
        >
          <span class="truncate">{gitSidebarTitle()}</span>
          <ChevronDown
            size={12}
            aria-hidden="true"
            class="shrink-0 text-muted opacity-0 group-hover/title:opacity-100 group-data-[expanded]/title:opacity-100"
          />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class={`${menuContent} max-h-96 overflow-y-auto`}>
            <DropdownMenu.Item
              class={menuItem}
              onSelect={() => setGitPlace({ kind: "inbox", involvement: "review_requested" })}
            >
              <Inbox size={14} class="shrink-0 text-muted" />
              {t("Forges inbox")}
            </DropdownMenu.Item>
            <DropdownMenu.Group>
              <DropdownMenu.GroupLabel class={groupLabel}>{t("Git")}</DropdownMenu.GroupLabel>
              <For each={ready(repos) ?? []}>
                {(repo) => (
                  <DropdownMenu.Item class={menuItem} onSelect={() => showRepo(repo.path)}>
                    <GitBranch size={14} class="shrink-0 text-muted" />
                    <span class="truncate">{repo.name}</span>
                  </DropdownMenu.Item>
                )}
              </For>
              <DropdownMenu.Item class={menuItem} onSelect={() => requestRepoAdd("local")}>
                <FolderPlus size={14} class="shrink-0 text-muted" />
                {t("Add a local folder…")}
              </DropdownMenu.Item>
              <DropdownMenu.Item class={menuItem} onSelect={() => requestRepoAdd("ssh")}>
                <Server size={14} class="shrink-0 text-muted" />
                {t("Add a remote folder (SSH)…")}
              </DropdownMenu.Item>
            </DropdownMenu.Group>
            <DropdownMenu.Separator class="my-1 border-border" />
            <DropdownMenu.Item
              class={`${menuItem} text-muted`}
              title={t("Inspired by Fourchette: open its repo")}
              onSelect={() => openExternal(FOURCHETTE_URL)}
            >
              <img src={fourchetteIcon} alt="" class="size-4 rounded" />
              Fourchette
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </h2>
  );
}
