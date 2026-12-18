import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ChevronDown from "lucide-solid/icons/chevron-down";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import CircleDot from "lucide-solid/icons/circle-dot";
import CircleX from "lucide-solid/icons/circle-x";
import Ellipsis from "lucide-solid/icons/ellipsis";
import ExternalLink from "lucide-solid/icons/external-link";
import Eye from "lucide-solid/icons/eye";
import GitBranch from "lucide-solid/icons/git-branch";
import GitMerge from "lucide-solid/icons/git-merge";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import GitPullRequestClosed from "lucide-solid/icons/git-pull-request-closed";
import GitPullRequestDraft from "lucide-solid/icons/git-pull-request-draft";
import X from "lucide-solid/icons/x";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import { commands, type ForgeItemView } from "../bindings";
import { t } from "../i18n";
import { cycleAccount, type SwitchableAccount } from "../ui/AccountSwitcher";
import { Avatar } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { closeOnEscape, DetailPane } from "../ui/DetailPane";
import { EmptyState } from "../ui/Feedback";
import { iconButton, menuContent, menuItem, primaryButton, secondaryButton } from "../ui/inputs";
import { List } from "../ui/List";
import { OrbitRing } from "../ui/OrbitRing";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { openApps } from "./AppsSettings";
import { reportSelection } from "./agents";
import { dataVersion, loadState, ready } from "./blocks";
import { approve, canRerunCi, canReview, rerunCi, setChangesAsked } from "./forge-actions";
import {
  activeForgeAccount,
  CI_LABELS,
  firstPerAccount,
  INBOX_LABEL,
  INVOLVEMENT_LABELS,
  type InboxFilter,
  inboxOrder,
  inInbox,
  type KindFilter,
  kindFilter,
  knownRepoItems,
  loadRepoItems,
  reference,
  setForgeAccount,
  setKindFilter,
  switchableForges,
} from "./forges";
import { RepoMenu, SidebarButton } from "./GitHeader";
import { openItem, openReview } from "./git";
import { closeFocused, focusPane } from "./layout";
import { openExternal } from "./links";
import { focusPaneIfIdle, layout, openBlock, showError, showToast, updateLayout } from "./state";
import { shortTime } from "./time-groups";
import { createCard } from "./trello";

export function CiBadge(props: { ci?: string | null }): JSX.Element {
  const tone = () =>
    props.ci === "success"
      ? "bg-diff-added"
      : props.ci === "failure"
        ? "bg-danger"
        : "bg-kind-mail";
  return (
    <Show when={props.ci}>
      {(ci) => (
        <span
          role="img"
          aria-label={t(CI_LABELS[ci()] ?? ci())}
          title={t(CI_LABELS[ci()] ?? ci())}
          class={`size-2 shrink-0 rounded-full ${tone()}`}
        />
      )}
    </Show>
  );
}

/** The checks' verdict as the forges draw it: a ringed tick, cross or dashed ring. */
export function CiIcon(props: { ci?: string | null; size?: number }): JSX.Element {
  return (
    <Show when={props.ci}>
      {(ci) => (
        <span
          role="img"
          aria-label={t(CI_LABELS[ci()] ?? ci())}
          title={t(CI_LABELS[ci()] ?? ci())}
          class="flex shrink-0"
          classList={{
            "text-success": ci() === "success",
            "text-danger": ci() === "failure",
            "text-warning": ci() !== "success" && ci() !== "failure",
          }}
        >
          <Switch fallback={<CircleDashed size={props.size ?? 14} />}>
            <Match when={ci() === "success"}>
              <CircleCheck size={props.size ?? 14} />
            </Match>
            <Match when={ci() === "failure"}>
              <CircleX size={props.size ?? 14} />
            </Match>
          </Switch>
        </span>
      )}
    </Show>
  );
}

/** A Trello card in the default list, its description the issue or pull request's link. */
export function itemToCard(item: ForgeItemView): Promise<boolean> {
  return createCard(item.title, item.url);
}

/** Rows per account while every account shows; the footer row brings the rest. */
const FIRST_PER_ACCOUNT = 3;

/** The forge inbox; `onAddRepo` is offered too while Forges has no repo either. `current`: the
 * item under review beside the list, which moving in the list opens instead. */
export function ForgeView(props: {
  paneIndex: number;
  focused: boolean;
  filter?: InboxFilter;
  onAddRepo?: () => void;
  current?: string;
}): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.forgeAccounts());
  const switchable = () => switchableForges(ready(accounts) ?? []);
  const activeAccount = () => activeForgeAccount(switchable());
  const isGitlab = (accountId: string) =>
    ready(accounts)?.find((entry) => entry.id === accountId)?.kind === "gitlab";
  /** Set in a repo's tab: its path. The list is then the whole project's, read live. */
  const repo = createMemo(() => props.filter?.repo);
  const showsAccount = () =>
    !repo() && !props.filter?.forgeRepo && switchable().length > 1 && activeAccount() === null;

  const [inbox, { refetch: refetchInbox }] = createResource(
    // One repo's list holds every account's items there: the repo already narrows it.
    (): { repo: string } | { account: string | null; version: number } => {
      const path = repo();
      // Not at each data change: every read of a repo's items is a request to its forge.
      if (path) return { repo: path };
      return { account: props.filter?.forgeRepo ? null : activeAccount(), version: dataVersion() };
    },
    (source) =>
      "repo" in source ? loadRepoItems(source.repo) : commands.forgeInbox(source.account),
  );
  const repoItems = () => {
    const path = repo();
    return path ? knownRepoItems(path) : undefined;
  };
  const allItems = createMemo(() => {
    if (!repo())
      return inboxOrder((ready(inbox) ?? []).filter((item) => inInbox(item, props.filter ?? {})));
    const kind = kindFilter();
    return (repoItems() ?? []).filter((item) => kind === "all" || item.kind === kind);
  });
  const inboxState = () => ({
    ...loadState(inbox, refetchInbox),
    ...(repo() ? { loading: inbox.loading && !repoItems() } : {}),
  });
  /** Runs `act` on the item's block. A repo's item nobody opened yet has none: it is made. */
  const withBlock = (item: ForgeItemView, act: (id: string) => void): void => {
    const path = repo();
    if (path)
      commands
        .keepForgeItem(path, item.kind, item.number)
        .then(act, (failure: unknown) => showError(failure, t("Couldn't open this item.")));
    else act(item.block_id);
  };
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [expanded, setExpanded] = createSignal(false);
  createEffect(
    on(
      () => props.filter,
      () => setExpanded(false),
      { defer: true },
    ),
  );
  const capped = createMemo(() => firstPerAccount(allItems(), FIRST_PER_ACCOUNT));
  // An item opened from elsewhere stays reachable even when it is past its account's first few.
  const showsAll = () =>
    expanded() ||
    !showsAccount() ||
    (props.current !== undefined &&
      !capped().shown.some((item) => item.block_id === props.current));
  const items = () => (showsAll() ? allItems() : capped().shown);
  createEffect(() => {
    if (props.current) setSelectedId(props.current);
  });
  const selected = createMemo(() => {
    const index = items().findIndex((item) => item.block_id === selectedId());
    return index === -1 ? 0 : index;
  });
  const current = () => items()[selected()];
  const [shown, setShown] = createSignal(false);
  reportSelection(
    () => props.focused,
    () => {
      const item = current();
      // Outside the inbox, an item may have no block for the agent to read.
      return item?.in_inbox ? { id: item.block_id, title: item.title, kind: item.kind } : null;
    },
  );
  const errors = () => (ready(accounts) ?? []).filter((entry) => entry.last_error);

  createEffect(() => {
    if (inbox.state === "ready" && props.focused)
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
  });

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "listbox")
      return;
    const item = current();
    if (event.key === "o" && item) openExternal(item.url);
    else if (event.key === "t" && item) void itemToCard(item);
    else if (event.key === "r" && item?.kind === "pull_request") withBlock(item, openReview);
    else if (!repo() && (event.key === "]" || event.key === "[")) {
      setForgeAccount(cycleAccount(switchable(), activeAccount(), event.key === "]" ? 1 : -1));
    } else return;
    event.preventDefault();
  };

  const itemMenu = (id: string): RowMenuItem[][] => {
    const item = items().find((entry) => entry.block_id === id);
    if (!item) return [];
    setSelectedId(id);
    return [
      [{ label: t("Preview"), run: () => setShown(true) }],
      [
        ...(item.kind === "pull_request"
          ? [{ label: t("Review"), run: () => withBlock(item, openReview) }]
          : []),
        ...(canReview(item)
          ? [
              { label: t("Approve"), run: () => withBlock(item, (block) => void approve(block)) },
              { label: t("Request changes"), run: () => withBlock(item, setChangesAsked) },
            ]
          : []),
        ...(canRerunCi(item)
          ? [
              {
                label: t("Re-run failed CI"),
                run: () => withBlock(item, (block) => void rerunCi(block)),
              },
            ]
          : []),
        { label: t("Open in browser"), run: () => openExternal(item.url) },
        { label: t("Create Trello card"), run: () => void itemToCard(item) },
      ],
    ];
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc bubbles up from the list and the pane
    <div
      data-detail-root
      class="flex h-full min-h-0"
      onKeyDown={(event) => closeOnEscape(event, shown(), () => setShown(false))}
    >
      <section
        aria-label={t(INBOX_LABEL)}
        onKeyDown={onKeyDown}
        class="relative flex min-w-72 flex-1 flex-col"
        classList={{ "border-r border-border": shown() }}
      >
        <InboxHeader
          filter={props.filter ?? {}}
          items={allItems()}
          accounts={switchable()}
          logins={new Map((ready(accounts) ?? []).map((entry) => [entry.id, entry.login]))}
          activeAccount={activeAccount()}
          paneIndex={props.paneIndex}
          focused={props.focused || props.current !== undefined}
          gitlab={isGitlab((repoItems() ?? [])[0]?.account_id ?? "")}
          repoItems={repo() ? (repoItems() ?? []) : undefined}
          onSync={() => void (repo() ? refetchInbox() : sync())}
        />
        <For each={errors()}>
          {(entry) => (
            <p role="alert" class="border-b border-border px-3 py-1.5 text-xs text-danger">
              {entry.login} @ {entry.host} : {t(entry.last_error ?? "")}
            </p>
          )}
        </For>
        <RowMenu class="min-h-0 flex-1" itemsFor={itemMenu}>
          <List
            items={items()}
            {...inboxState()}
            label={t(INBOX_LABEL)}
            rowHeight={56}
            selectedIndex={selected()}
            onSelect={(index) => {
              const item = items()[index];
              setSelectedId(item?.block_id ?? null);
              if (props.current && item && item.block_id !== props.current)
                withBlock(item, openItem);
            }}
            onRowClick={(index) => {
              const item = items()[index];
              if (item) withBlock(item, openItem);
            }}
            onOpen={(index, inNewPane) => {
              const item = items()[index];
              if (!item) return;
              if (inNewPane) withBlock(item, (id) => openBlock(id, true, props.paneIndex));
              else withBlock(item, openItem);
            }}
            footer={
              <Show when={!showsAll() && capped().hidden > 0}>
                <button
                  type="button"
                  onClick={() => setExpanded(true)}
                  class="mx-1.5 mt-1 flex h-6 w-[calc(100%-0.75rem)] items-center rounded-full border border-border bg-elev-1 px-2.5 text-meta text-muted hover:bg-hover hover:text-text"
                >
                  {capped().hiddenAccounts === 1
                    ? t("{count} more from 1 account", { count: capped().hidden })
                    : t("{count} more from {accounts} accounts", {
                        count: capped().hidden,
                        accounts: capped().hiddenAccounts,
                      })}
                </button>
              </Show>
            }
            sectionOf={(item) =>
              repo() || props.filter?.involvement || props.filter?.forgeRepo
                ? undefined
                : t(INVOLVEMENT_LABELS[item.involvement] ?? "Other")
            }
            empty={
              <Show when={inbox.state === "ready" && accounts.state === "ready"}>
                <Show
                  when={(ready(accounts) ?? []).length > 0}
                  fallback={
                    <div class="flex h-full flex-col items-center justify-center gap-1.5 p-6 text-center">
                      <OrbitRing size={44} tint="forge" class="mb-2" />
                      <p class="text-row font-medium text-text">{t("No forge linked yet")}</p>
                      <p class="max-w-72 text-meta text-muted">
                        {props.onAddRepo
                          ? t("Link GitHub or GitLab for your PRs and issues, or add a Git repo.")
                          : t("Connect GitHub or GitLab to see your PRs and issues.")}
                      </p>
                      <div class="mt-2 flex flex-wrap justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => openApps("github")}
                          class={secondaryButton}
                        >
                          {t("Link GitHub or GitLab in Apps")}
                        </button>
                        <Show when={props.onAddRepo}>
                          {(addRepo) => (
                            <button
                              type="button"
                              onClick={() => addRepo()()}
                              class={secondaryButton}
                            >
                              {t("Add a repo")}
                            </button>
                          )}
                        </Show>
                      </div>
                    </div>
                  }
                >
                  <EmptyState
                    title={
                      repo() ? t("Nothing open here.") : t("Nothing waiting for you. Nice work.")
                    }
                    tint="forge"
                  />
                </Show>
              </Show>
            }
            renderRow={(item) => (
              <ForgeRow
                item={item}
                gitlab={isGitlab(item.account_id)}
                showAccount={showsAccount()}
                inRepo={repo() !== undefined || props.filter?.forgeRepo !== undefined}
              />
            )}
          />
        </RowMenu>
      </section>
      <Show when={shown() && current()}>
        {(item) => (
          <DetailPane
            widthKey="detail-forge"
            label={t("Preview")}
            title={t(item().kind === "pull_request" ? "Pull request" : "Issue")}
            onClose={() => setShown(false)}
          >
            <ForgeDetails item={item()} gitlab={isGitlab(item().account_id)} />
          </DetailPane>
        )}
      </Show>
    </div>
  );
}

const STATE_LABELS: Record<string, string> = {
  open: "Still open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
};

/** The item's kind and state in one icon, colored like the forges do. */
export function StateIcon(props: { item: ForgeItemView }): JSX.Element {
  const pull = () => props.item.kind === "pull_request";
  const state = () => props.item.state;
  const tone = () =>
    state() === "merged"
      ? "text-accent"
      : state() === "closed"
        ? pull()
          ? "text-danger"
          : "text-muted"
        : state() === "draft"
          ? "text-muted"
          : "text-kind-forge";
  const label = () => t(STATE_LABELS[state()] ?? state());
  return (
    <span role="img" aria-label={label()} title={label()} class={`mt-0.5 shrink-0 ${tone()}`}>
      <Show
        when={pull()}
        fallback={
          <Show when={state() === "closed"} fallback={<CircleDot size={15} />}>
            <CircleCheck size={15} />
          </Show>
        }
      >
        <Switch fallback={<GitPullRequest size={15} />}>
          <Match when={state() === "merged"}>
            <GitMerge size={15} />
          </Match>
          <Match when={state() === "draft"}>
            <GitPullRequestDraft size={15} />
          </Match>
          <Match when={state() === "closed"}>
            <GitPullRequestClosed size={15} />
          </Match>
        </Switch>
      </Show>
    </span>
  );
}

/** Lines a pull request adds and removes, once a sync has read them. */
export function LineCounts(props: { item: ForgeItemView }): JSX.Element {
  return (
    <Show when={props.item.additions != null && props.item.deletions != null}>
      <span
        class="shrink-0 font-mono text-mono"
        title={t("{added} lines added, {removed} removed", {
          added: props.item.additions ?? 0,
          removed: props.item.deletions ?? 0,
        })}
      >
        <span class="text-diff-added">+{props.item.additions}</span>{" "}
        <span class="text-danger">−{props.item.deletions}</span>
      </span>
    </Show>
  );
}

/** Title and age; then the number, the repo (or, in one repo's list, its author and labels), the
 * account when several are shown; author and checks on the right. */
function ForgeRow(props: {
  item: ForgeItemView;
  gitlab: boolean;
  showAccount: boolean;
  inRepo: boolean;
}): JSX.Element {
  const number = () => reference(props.item, props.gitlab).slice(props.item.repo.length);
  return (
    <div data-row-key={props.item.block_id} class="flex w-full min-w-0 items-start gap-2.5 py-2">
      <StateIcon item={props.item} />
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="flex min-w-0 items-baseline gap-2">
          <span class="min-w-0 flex-1 truncate font-medium text-text">{props.item.title}</span>
          <span class="shrink-0 font-mono text-mono text-muted">
            {shortTime(new Date(props.item.updated_at))}
          </span>
        </span>
        <span class="flex min-w-0 items-center gap-2 text-meta text-muted">
          <Show when={!props.showAccount}>
            <span class="shrink-0 font-mono text-mono">{number()}</span>
          </Show>
          <Show
            when={props.inRepo}
            fallback={
              <>
                <Show when={props.showAccount}>
                  <Avatar name={props.item.account_login} size={14} />
                </Show>
                <span
                  class="min-w-0 truncate"
                  classList={{
                    "font-mono text-mono text-text": props.showAccount,
                    "text-muted": !props.showAccount,
                  }}
                >
                  {props.item.repo}
                </span>
                <Show when={props.showAccount}>
                  <span class="shrink-0 truncate font-mono text-mono">
                    @{props.item.account_login}
                  </span>
                </Show>
              </>
            }
          >
            <span title={props.item.author} class="flex shrink-0">
              <Avatar name={props.item.author} src={props.item.author_avatar} size={14} />
            </span>
            <span class="min-w-0 truncate">{props.item.labels.join(" · ")}</span>
          </Show>
          <span class="ml-auto flex shrink-0 items-center gap-1.5">
            <Show when={!props.showAccount && !props.inRepo}>
              <span title={props.item.author} class="flex">
                <Avatar name={props.item.author} src={props.item.author_avatar} size={18} />
              </span>
            </Show>
            <CiIcon ci={props.item.ci} />
          </span>
        </span>
      </div>
    </div>
  );
}

const sync = () =>
  commands
    .syncForgesNow()
    .then(() => showToast(t("Sync started")))
    .catch((failure: unknown) => showError(failure, t("Couldn't sync.")));

const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();

/** The list's title (its filter, or one repo with its account) and count. Beside another split:
 * its own menu and close button, and what it holds; otherwise the account it shows. */
function InboxHeader(props: {
  filter: InboxFilter;
  items: readonly ForgeItemView[];
  accounts: readonly SwitchableAccount[];
  logins: ReadonlyMap<string, string>;
  activeAccount: string | null;
  paneIndex: number;
  focused: boolean;
  gitlab: boolean;
  /** In a repo's tab: every item, whatever the kind filter keeps. */
  repoItems?: readonly ForgeItemView[];
  onSync: () => void;
}): JSX.Element {
  const split = () => layout.panes.length > 1;
  const involvement = () =>
    t(props.filter.involvement ? (INVOLVEMENT_LABELS[props.filter.involvement] ?? "All") : "All");
  const title = () =>
    props.repoItems
      ? t(props.gitlab ? "Merge requests & issues" : INBOX_LABEL)
      : (props.filter.forgeRepo ?? involvement());
  const account = () => props.items[0]?.account_login;
  const count = () => props.items.length;
  return (
    <header
      class="flex min-h-11 shrink-0 flex-col justify-center gap-1 border-b border-border px-3.5 py-2"
      classList={{ "bg-elev-1": split() && props.focused }}
    >
      <div class="flex min-w-0 items-center gap-2">
        <SidebarButton />
        <Show when={props.filter.forgeRepo}>
          <GitBranch size={14} class="shrink-0 text-kind-forge" />
        </Show>
        <h2 class="min-w-0 truncate text-body font-semibold text-text">{title()}</h2>
        <Show when={props.filter.forgeRepo && account()}>
          {(login) => <span class="shrink-0 font-mono text-mono text-muted">@{login()}</span>}
        </Show>
        <Show
          when={split()}
          fallback={
            <>
              <span class="font-mono text-mono text-muted tabular-nums">{count()}</span>
              <button
                type="button"
                title={t("Newest update first. Click to sync now.")}
                onClick={() => props.onSync()}
                class="ml-auto h-6 shrink-0 rounded-full border border-border px-2.5 text-meta text-muted hover:bg-hover hover:text-text"
              >
                {t("Updated")}
              </button>
              <Show when={props.filter.repo}>{(path) => <RepoMenu path={path()} />}</Show>
            </>
          }
        >
          <span class="ml-auto font-mono text-mono text-muted tabular-nums">{count()}</span>
          <DropdownMenu>
            <DropdownMenu.Trigger
              aria-label={t("List actions")}
              title={t("List actions")}
              class={`${iconButton} size-6`}
            >
              <Ellipsis size={14} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content class={menuContent}>
                <DropdownMenu.Item class={menuItem} onSelect={() => props.onSync()}>
                  {t("Sync now")}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
          <button
            type="button"
            aria-label={t("Close split")}
            title={t("Close split")}
            onClick={() =>
              updateLayout((current) => closeFocused(focusPane(current, props.paneIndex)))
            }
            class={`${iconButton} size-6`}
          >
            <X size={14} />
          </button>
        </Show>
      </div>
      <Show
        when={split()}
        fallback={
          <Show when={!props.repoItems && props.accounts.length > 1}>
            <AccountScope
              accounts={props.accounts}
              logins={props.logins}
              selected={props.activeAccount}
            />
          </Show>
        }
      >
        <p class="flex min-w-0 items-center gap-1.5 text-meta text-muted">
          <Eye size={13} classList={{ "text-accent": props.focused }} />
          <span classList={{ "text-accent": props.focused }}>{involvement()}</span>
          <span aria-hidden="true">·</span>
          <span class="truncate">
            {t("{open} open · {today} updated today", {
              open: props.items.filter((item) => item.state === "open" || item.state === "draft")
                .length,
              today: props.items.filter((item) => isToday(item.updated_at)).length,
            })}
          </span>
        </p>
      </Show>
      <Show when={props.repoItems}>
        {(items) => <KindTabs items={items()} gitlab={props.gitlab} />}
      </Show>
    </header>
  );
}

/** Both kinds, or only a repo's pull requests or issues, with how many are open. */
function KindTabs(props: { items: readonly ForgeItemView[]; gitlab: boolean }): JSX.Element {
  const choices = (): { kind: KindFilter; label: string }[] => [
    { kind: "all", label: t("All") },
    { kind: "pull_request", label: t(props.gitlab ? "Merge requests" : "Pull requests") },
    { kind: "issue", label: t("Issues") },
  ];
  const count = (kind: KindFilter) =>
    kind === "all" ? props.items.length : props.items.filter((item) => item.kind === kind).length;
  return (
    <fieldset class="flex items-center gap-1.5">
      <legend class="sr-only">{t("Show")}</legend>
      <For each={choices()}>
        {(choice) => (
          <button
            type="button"
            aria-pressed={kindFilter() === choice.kind}
            onClick={() => setKindFilter(choice.kind)}
            class="flex h-6 items-center gap-1.5 rounded-full border border-border px-2.5 text-meta text-muted hover:bg-hover hover:text-text aria-pressed:border-transparent aria-pressed:bg-selected aria-pressed:text-text"
          >
            {choice.label}
            <span class="font-mono text-mono tabular-nums">{count(choice.kind)}</span>
          </button>
        )}
      </For>
    </fieldset>
  );
}

/** Which accounts the list shows: every one, or one picked in the menu. */
function AccountScope(props: {
  accounts: readonly SwitchableAccount[];
  logins: ReadonlyMap<string, string>;
  selected: string | null;
}): JSX.Element {
  const every = () => (props.accounts.length === 2 ? t("Both accounts") : t("All accounts"));
  const shown = () =>
    props.selected === null
      ? props.accounts
      : props.accounts.filter((account) => account.id === props.selected);
  const handle = (account: SwitchableAccount) => {
    const login = props.logins.get(account.id);
    return login ? `@${login}` : account.name;
  };
  const label = () => {
    const one = props.selected === null ? undefined : shown()[0];
    return one ? handle(one) : every();
  };
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        aria-label={t("Accounts shown: {label}", { label: label() })}
        class="flex h-6 w-fit items-center gap-1.5 rounded-full border border-border pr-2 pl-1 text-meta text-text hover:bg-hover"
      >
        <span class="flex">
          <For each={shown().slice(0, 2)}>
            {(account, index) => (
              <span class="-ml-1.5 first:ml-0" style={{ "z-index": 2 - index() }}>
                <Avatar name={account.name} src={account.avatar} size={16} />
              </span>
            )}
          </For>
        </span>
        {label()}
        <ChevronDown size={12} class="text-muted" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContent}>
          <DropdownMenu.Item class={menuItem} onSelect={() => setForgeAccount(null)}>
            {every()}
          </DropdownMenu.Item>
          <For each={props.accounts}>
            {(account) => (
              <DropdownMenu.Item class={menuItem} onSelect={() => setForgeAccount(account.id)}>
                {account.detail ?? account.name}
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

/** `actions`: what can be done on the item's own page (merge, close…). */
export function ForgeDetails(props: {
  item: ForgeItemView;
  gitlab: boolean;
  actions?: JSX.Element;
}): JSX.Element {
  return (
    <div class="relative flex w-full flex-col gap-3 p-6">
      <div class="flex items-center gap-2 text-meta text-muted">
        <span class="font-mono text-mono">{reference(props.item, props.gitlab)}</span>·
        {t(STATE_LABELS[props.item.state] ?? props.item.state)}
        <CiIcon ci={props.item.ci} />
        <Show when={props.item.ci}>{(ci) => <span>{t(CI_LABELS[ci()] ?? ci())}</span>}</Show>
      </div>
      <h2 class="flex items-start gap-2 text-title font-semibold text-text">
        <StateIcon item={props.item} />
        {props.item.title}
      </h2>
      <p class="flex items-center gap-1.5 text-meta text-muted">
        <Avatar name={props.item.author} src={props.item.author_avatar} size={18} />
        {t("by {author}", { author: props.item.author })}
      </p>
      <Show when={props.item.labels.length > 0}>
        <ul class="flex flex-wrap gap-1.5">
          <For each={props.item.labels}>
            {(label) => (
              <li>
                <Chip>{label}</Chip>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="mt-auto flex flex-wrap gap-2">
        <Show when={props.item.kind === "pull_request"}>
          <button
            type="button"
            onClick={() => openReview(props.item.block_id)}
            class={primaryButton}
          >
            {t("Review")}
          </button>
        </Show>
        <button type="button" onClick={() => openExternal(props.item.url)} class={secondaryButton}>
          <ExternalLink size={12} /> {t("Open")}
        </button>
        <button type="button" onClick={() => void itemToCard(props.item)} class={secondaryButton}>
          {t("Card")}
        </button>
      </div>
      {props.actions}
    </div>
  );
}
