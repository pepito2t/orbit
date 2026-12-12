import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDot from "lucide-solid/icons/circle-dot";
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
import { closeOnEscape, DetailPane } from "../ui/DetailPane";
import { List } from "../ui/List";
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

/** The forge inbox; `onAddRepo` is offered too while Forges has no repo either. */
export function ForgeView(props: {
  paneIndex: number;
  focused: boolean;
  filter?: InboxFilter;
  onAddRepo?: () => void;
}): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.forgeAccounts());
  const switchable = () => switchableForges(ready(accounts) ?? []);
  const activeAccount = () => activeForgeAccount(switchable());
  const isGitlab = (accountId: string) =>
    ready(accounts)?.find((entry) => entry.id === accountId)?.kind === "gitlab";

  const [inbox, { refetch: refetchInbox }] = createResource(
    () => ({ account: activeAccount(), version: dataVersion() }),
    ({ account }) => commands.forgeInbox(account),
  );
  const items = createMemo(() =>
    inboxOrder((ready(inbox) ?? []).filter((item) => inInbox(item, props.filter ?? {}))),
  );
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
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
            rowHeight={68}
            selectedIndex={selected()}
            onSelect={(index) => setSelectedId(items()[index]?.block_id ?? null)}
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
                <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                  <Show
                    when={(ready(accounts) ?? []).length > 0}
                    fallback={
                      <>
                        <p>
                          {props.onAddRepo
                            ? t("Link GitHub or GitLab for your PRs and issues, or add a Git repo.")
                            : t("Connect GitHub or GitLab to see your PRs and issues.")}
                        </p>
                        <div class="flex flex-wrap justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => openApps("github")}
                            class="h-8 rounded-md border border-border px-3 hover:text-text"
                          >
                            {t("Link GitHub or GitLab in Apps")}
                          </button>
                          <Show when={props.onAddRepo}>
                            {(addRepo) => (
                              <button
                                type="button"
                                onClick={() => addRepo()()}
                                class="h-8 rounded-md border border-border px-3 hover:text-text"
                              >
                                {t("Add a repo")}
                              </button>
                            )}
                          </Show>
                        </div>
                      </>
                    }
                  >
                    <p>{t("Nothing waiting for you. Nice work.")}</p>
                  </Show>
                </div>
              </Show>
            }
            renderRow={(item) => <ForgeRow item={item} gitlab={isGitlab(item.account_id)} />}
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

/** As in Fourchette: state, title and labels, a byline, then checks and author on the right. */
function ForgeRow(props: { item: ForgeItemView; gitlab: boolean }): JSX.Element {
  return (
    <div data-row-key={props.item.block_id} class="flex w-full min-w-0 items-start gap-3 py-1.5">
      <StateIcon item={props.item} />
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="truncate font-medium text-text">{props.item.title}</span>
        <span class="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          <For each={props.item.labels.slice(0, 4)}>
            {(label) => (
              <span class="max-w-28 shrink-0 truncate rounded-full border border-border px-1.5 text-[0.625rem]">
                {label}
              </span>
            )}
          </For>
          <span class="min-w-0 truncate">
            {[
              reference(props.item, props.gitlab),
              t("by {author}", { author: props.item.author }),
              t("updated {when}", { when: relativeTime(new Date(props.item.updated_at)) }),
            ].join(" · ")}
          </span>
        </span>
      </div>
      <span class="mt-0.5 flex shrink-0 items-center gap-2">
        <CiBadge ci={props.item.ci} />
        <span title={props.item.author}>
          <Avatar name={props.item.author} src={props.item.author_avatar} size={18} />
        </span>
      </span>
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
    <div class="relative flex w-full flex-col gap-4 p-8">
      <div class="flex items-center gap-2 text-xs text-muted">
        {reference(props.item, props.gitlab)} · {props.item.state}
        <CiBadge ci={props.item.ci} />
        <Show when={props.item.ci}>{(ci) => <span>{t(CI_LABELS[ci()] ?? ci())}</span>}</Show>
      </div>
      <h2 class="text-xl font-semibold tracking-tight">{props.item.title}</h2>
      <p class="flex items-center gap-1.5 text-sm text-muted">
        <Avatar name={props.item.author} src={props.item.author_avatar} size={18} />
        {t("by {author}", { author: props.item.author })}
      </p>
      <Show when={props.item.labels.length > 0}>
        <ul class="flex flex-wrap gap-1.5">
          <For each={props.item.labels}>
            {(label) => (
              <li class="rounded border border-border px-1.5 py-0.5 text-xs text-muted">{label}</li>
            )}
          </For>
        </ul>
      </Show>
      <div class="mt-auto flex flex-wrap gap-2">
        <Show when={props.item.kind === "pull_request"}>
          <button
            type="button"
            onClick={() => openReview(props.item.block_id)}
            class="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2 text-xs text-accent-contrast"
          >
            {t("Review")}
          </button>
        </Show>
        <button
          type="button"
          onClick={() => openExternal(props.item.url)}
          class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text"
        >
          <ExternalLink size={12} /> {t("Open")}
        </button>
        <button
          type="button"
          onClick={() => void itemToTask(props.item.block_id)}
          class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text"
        >
          {t("Task")}
        </button>
      </div>
      {props.actions}
    </div>
  );
}
