import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import CircleDot from "lucide-solid/icons/circle-dot";
import CircleX from "lucide-solid/icons/circle-x";
import ExternalLink from "lucide-solid/icons/external-link";
import GitMerge from "lucide-solid/icons/git-merge";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import GitPullRequestClosed from "lucide-solid/icons/git-pull-request-closed";
import GitPullRequestDraft from "lucide-solid/icons/git-pull-request-draft";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  Show,
  Switch,
} from "solid-js";
import { commands, type ForgeItemView } from "../bindings";
import { t } from "../i18n";
import { cycleAccount } from "../ui/AccountSwitcher";
import { Avatar } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { closeOnEscape, DetailPane } from "../ui/DetailPane";
import { EmptyState } from "../ui/Feedback";
import { primaryButton, secondaryButton } from "../ui/inputs";
import { List } from "../ui/List";
import { OrbitRing } from "../ui/OrbitRing";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { openApps } from "./AppsSettings";
import { reportSelection } from "./agents";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import { approve, canRerunCi, canReview, rerunCi, setChangesAsked } from "./forge-actions";
import {
  activeForgeAccount,
  CI_LABELS,
  INBOX_LABEL,
  INVOLVEMENT_LABELS,
  type InboxFilter,
  inboxOrder,
  inInbox,
  reference,
  setForgeAccount,
  switchableForges,
} from "./forges";
import { openItem, openReview } from "./git";
import { openExternal } from "./links";
import { focusPaneIfIdle, openBlock, showToast } from "./state";
import { relativeTime } from "./time-groups";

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

export async function itemToTask(id: string): Promise<void> {
  try {
    const task = await commands.forgeItemToTask(id);
    notifyDataChanged();
    openBlock(task.id, true);
  } catch (failure) {
    console.error("forge_item_to_task failed", failure);
    showToast(t("Couldn't create the task."), "error");
  }
}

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
  const showsAccount = () => switchable().length > 1 && activeAccount() === null;

  const [inbox, { refetch: refetchInbox }] = createResource(
    () => ({ account: activeAccount(), version: dataVersion() }),
    ({ account }) => commands.forgeInbox(account),
  );
  const items = createMemo(() =>
    inboxOrder((ready(inbox) ?? []).filter((item) => inInbox(item, props.filter ?? {}))),
  );
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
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
      return item ? { id: item.block_id, title: item.title, kind: item.kind } : null;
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
    else if (event.key === "t" && item) void itemToTask(item.block_id);
    else if (event.key === "r" && item?.kind === "pull_request") openReview(item.block_id);
    else if (event.key === "]" || event.key === "[") {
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
          ? [{ label: t("Review"), run: () => openReview(id) }]
          : []),
        ...(canReview(item)
          ? [
              { label: t("Approve"), run: () => void approve(id) },
              { label: t("Request changes"), run: () => setChangesAsked(id) },
            ]
          : []),
        ...(canRerunCi(item)
          ? [{ label: t("Re-run failed CI"), run: () => void rerunCi(id) }]
          : []),
        { label: t("Open in browser"), run: () => openExternal(item.url) },
        { label: t("Create task"), run: () => void itemToTask(id) },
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
            {...loadState(inbox, refetchInbox)}
            label={t(INBOX_LABEL)}
            rowHeight={58}
            selectedIndex={selected()}
            onSelect={(index) => {
              const id = items()[index]?.block_id ?? null;
              setSelectedId(id);
              if (props.current && id && id !== props.current) openItem(id);
            }}
            onRowClick={(index) => {
              const item = items()[index];
              if (item) openItem(item.block_id);
            }}
            onOpen={(index, inNewPane) => {
              const item = items()[index];
              if (!item) return;
              if (inNewPane) openBlock(item.block_id, true, props.paneIndex);
              else openItem(item.block_id);
            }}
            sectionOf={(item) => t(INVOLVEMENT_LABELS[item.involvement] ?? "Other")}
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
                  <EmptyState title={t("Nothing waiting for you. Nice work.")} tint="forge" />
                </Show>
              </Show>
            }
            renderRow={(item) => (
              <ForgeRow
                item={item}
                gitlab={isGitlab(item.account_id)}
                showAccount={showsAccount()}
                compact={props.current !== undefined}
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
          : "text-diff-added";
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
function LineCounts(props: { item: ForgeItemView }): JSX.Element {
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

/** Title and age, then the reference, repo, labels and account; author and checks on the right.
 * `compact`: beside a review, without the author's name and the labels. */
function ForgeRow(props: {
  item: ForgeItemView;
  gitlab: boolean;
  showAccount: boolean;
  compact?: boolean;
}): JSX.Element {
  return (
    <div data-row-key={props.item.block_id} class="flex w-full min-w-0 items-start gap-2.5 py-2">
      <StateIcon item={props.item} />
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="flex min-w-0 items-baseline gap-2">
          <span class="min-w-0 flex-1 truncate font-medium text-text">{props.item.title}</span>
          <span class="shrink-0 font-mono text-mono text-muted">
            {relativeTime(new Date(props.item.updated_at))}
          </span>
        </span>
        <span class="flex min-w-0 items-center gap-2 text-meta text-muted">
          <span class="min-w-0 truncate font-mono text-mono">
            {reference(props.item, props.gitlab)}
          </span>
          <Show when={!props.compact}>
            <span class="shrink-0">{t("by {author}", { author: props.item.author })}</span>
          </Show>
          <Show when={props.showAccount}>
            <span class="shrink-0 font-mono text-mono">@{props.item.account_login}</span>
          </Show>
          <Show when={!props.compact}>
            <For each={props.item.labels.slice(0, 3)}>{(label) => <Chip>{label}</Chip>}</For>
          </Show>
          <span class="ml-auto flex shrink-0 items-center gap-1.5">
            <LineCounts item={props.item} />
            <span title={props.item.author}>
              <Avatar name={props.item.author} src={props.item.author_avatar} size={18} />
            </span>
            <CiIcon ci={props.item.ci} />
          </span>
        </span>
      </div>
    </div>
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
        <button
          type="button"
          onClick={() => void itemToTask(props.item.block_id)}
          class={secondaryButton}
        >
          {t("Task")}
        </button>
      </div>
      {props.actions}
    </div>
  );
}
