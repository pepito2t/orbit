import CircleDot from "lucide-solid/icons/circle-dot";
import ExternalLink from "lucide-solid/icons/external-link";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import { siGithub, siGitlab } from "simple-icons";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Show,
} from "solid-js";
import { commands, type ForgeItemView } from "../bindings";
import { t } from "../i18n";
import { AccountSwitcher, cycleAccount, type SwitchableAccount } from "../ui/AccountSwitcher";
import { closeOnEscape, DetailPane } from "../ui/DetailPane";
import { List } from "../ui/List";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { Shortcut } from "../ui/Shortcut";
import { openApps } from "./AppsSettings";
import { reportSelection } from "./agents";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import {
  CI_LABELS,
  INBOX_LABEL,
  INVOLVEMENT_LABELS,
  type InboxFilter,
  inboxOrder,
  inInbox,
  reference,
} from "./forges";
import { openReview } from "./git";
import { focusPaneIfIdle, openBlock, showError, showToast } from "./state";
import { relativeTime } from "./time-groups";

const ACCOUNT_KEY = "orbit.forge.account";

export function CiBadge(props: { ci?: string | null }): JSX.Element {
  const tone = () =>
    props.ci === "success" ? "bg-[#3fb27f]" : props.ci === "failure" ? "bg-danger" : "bg-[#e5a50a]";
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

export function openExternal(url: string): void {
  commands.openExternal(url).catch((failure: unknown) => {
    console.error("open_external failed", failure);
    showToast(t("Couldn't open the link."), "error");
  });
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
/** "GitHub · login", plus the host for a self-managed GitLab. */
function accountDetail(account: { kind: string; login: string; host: string }): string {
  const service = account.kind === "github" ? "GitHub" : "GitLab";
  const hosted = account.host === "github.com" || account.host === "gitlab.com";
  return hosted
    ? `${service} · ${account.login}`
    : `${service} · ${account.login} · ${account.host}`;
}

export function ForgeView(props: {
  paneIndex: number;
  focused: boolean;
  filter?: InboxFilter;
  onAddRepo?: () => void;
}): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.forgeAccounts());
  const [account, setAccountState] = createSignal<string | null>(localStorage.getItem(ACCOUNT_KEY));
  const setAccount = (id: string | null) => {
    setAccountState(id);
    if (id) localStorage.setItem(ACCOUNT_KEY, id);
    else localStorage.removeItem(ACCOUNT_KEY);
  };
  const switchable = (): SwitchableAccount[] =>
    (ready(accounts) ?? []).map((entry) => ({
      id: entry.id,
      name: entry.name ?? entry.login,
      detail: accountDetail(entry),
      avatar: entry.avatar,
      brand: entry.kind === "github" ? siGithub : siGitlab,
    }));
  const activeAccount = () =>
    switchable().some((entry) => entry.id === account()) ? account() : null;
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
      setAccount(cycleAccount(switchable(), activeAccount(), event.key === "]" ? 1 : -1));
    } else return;
    event.preventDefault();
  };

  const itemMenu = (id: string): RowMenuItem[][] => {
    const item = items().find((entry) => entry.block_id === id);
    if (!item) return [];
    setSelectedId(id);
    return [
      [{ label: t("Preview"), keys: "enter", run: () => setShown(true) }],
      [
        ...(item.kind === "pull_request"
          ? [{ label: t("Review"), keys: "r", run: () => openReview(id) }]
          : []),
        { label: t("Open in browser"), keys: "o", run: () => openExternal(item.url) },
        { label: t("Create task"), keys: "t", run: () => void itemToTask(id) },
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
        class="group/hints relative flex min-w-72 flex-1 flex-col"
        classList={{ "border-r border-border": shown() }}
      >
        <div class="flex items-center gap-2 border-b border-border px-3 py-2">
          <AccountSwitcher
            accounts={switchable()}
            selected={activeAccount()}
            onSelect={setAccount}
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
            class="ml-auto flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
          >
            <RefreshCw size={13} />
          </button>
        </div>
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
            rowHeight={52}
            selectedIndex={selected()}
            onSelect={(index) => setSelectedId(items()[index]?.block_id ?? null)}
            onRowClick={() => setShown(true)}
            onOpen={(index, inNewPane) => {
              const item = items()[index];
              if (!item) return;
              if (inNewPane || shown()) openBlock(item.block_id, inNewPane, props.paneIndex);
              else setShown(true);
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

function ForgeRow(props: { item: ForgeItemView; gitlab: boolean }): JSX.Element {
  const Icon = () =>
    props.item.kind === "pull_request" ? <GitPullRequest size={15} /> : <CircleDot size={15} />;
  return (
    <div data-row-key={props.item.block_id} class="flex w-full min-w-0 items-center gap-2.5 py-1">
      <span class="shrink-0 text-kind-forge">
        <Icon />
      </span>
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="flex min-w-0 items-center gap-2">
          <span class="truncate">{props.item.title}</span>
          <CiBadge ci={props.item.ci} />
          <Show when={props.item.state === "draft"}>
            <span class="shrink-0 rounded border border-border px-1 text-[0.625rem] text-muted">
              {t("draft")}
            </span>
          </Show>
        </span>
        <span class="truncate text-xs text-muted">
          {reference(props.item, props.gitlab)} · {props.item.author} ·{" "}
          {relativeTime(new Date(props.item.updated_at))}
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
    <div class="group/hints relative flex w-full flex-col gap-4 p-8">
      <div class="flex items-center gap-2 text-xs text-muted">
        {reference(props.item, props.gitlab)} · {props.item.state}
        <CiBadge ci={props.item.ci} />
        <Show when={props.item.ci}>{(ci) => <span>{t(CI_LABELS[ci()] ?? ci())}</span>}</Show>
      </div>
      <h2 class="text-xl font-semibold tracking-tight">{props.item.title}</h2>
      <p class="text-sm text-muted">{t("by {author}", { author: props.item.author })}</p>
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
            {t("Review")} <Shortcut keys="r" />
          </button>
        </Show>
        <button
          type="button"
          onClick={() => openExternal(props.item.url)}
          class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text"
        >
          <ExternalLink size={12} /> {t("Open")} <Shortcut keys="o" />
        </button>
        <button
          type="button"
          onClick={() => void itemToTask(props.item.block_id)}
          class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text"
        >
          {t("Task")} <Shortcut keys="t" />
        </button>
      </div>
      {props.actions}
    </div>
  );
}
