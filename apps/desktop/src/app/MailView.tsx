import RefreshCw from "lucide-solid/icons/refresh-cw";
import Star from "lucide-solid/icons/star";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Show,
} from "solid-js";
import { commands, type MailCategory, type ThreadView } from "../bindings";
import { t } from "../i18n";
import { AccountSwitcher, cycleAccount, type SwitchableAccount } from "../ui/AccountSwitcher";
import { Avatar } from "../ui/Avatar";
import { List } from "../ui/List";
import { Shortcut } from "../ui/Shortcut";
import { openApps } from "./AppsSettings";
import { reportSelection } from "./agents";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { MailThread } from "./MailThread";
import { setComposing } from "./mail";
import { focusPaneIfIdle, openBlock, pushUndo, showToast } from "./state";
import { relativeTime, timeGroup } from "./time-groups";

/** Keys of the mail list; listed in the help screen. */
export const MAIL_KEYS = [
  {
    keys: ["1"],
    get title() {
      return t("Important");
    },
  },
  {
    keys: ["2"],
    get title() {
      return t("Other");
    },
  },
  {
    keys: ["3"],
    get title() {
      return t("Archived");
    },
  },
  {
    keys: ["e"],
    get title() {
      return t("Archive");
    },
  },
  {
    keys: ["s"],
    get title() {
      return t("Star");
    },
  },
  {
    keys: ["#"],
    get title() {
      return t("Trash (or ⌫)");
    },
  },
  {
    keys: ["m"],
    get title() {
      return t("Move sender to the other tab");
    },
  },
  {
    keys: ["c"],
    get title() {
      return t("New message");
    },
  },
  {
    keys: ["]", "["],
    get title() {
      return t("Next / previous account");
    },
  },
];

const ACCOUNT_KEY = "orbit.mail.account";

type Box = "signal" | "noise" | "archive";

const BOXES: { value: Box; label: string; key: string }[] = [
  {
    value: "signal",
    get label() {
      return t("Important");
    },
    key: "1",
  },
  {
    value: "noise",
    get label() {
      return t("Other");
    },
    key: "2",
  },
  {
    value: "archive",
    get label() {
      return t("Archived");
    },
    key: "3",
  },
];

const chip =
  "flex h-6 items-center gap-1.5 rounded-full border border-border px-2 text-xs text-muted hover:text-text aria-pressed:border-accent aria-pressed:text-text";

interface MailViewProps {
  paneIndex: number;
  focused: boolean;
}

export function MailView(props: MailViewProps): JSX.Element {
  const [box, setBox] = createSignal<Box>("signal");
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const [selectedId, setSelectedId] = createSignal<string | null>(null);

  const [accounts] = createResource(dataVersion, () => commands.mailAccounts());
  const [account, setAccountState] = createSignal<string | null>(localStorage.getItem(ACCOUNT_KEY));
  const setAccount = (id: string | null) => {
    setAccountState(id);
    if (id) localStorage.setItem(ACCOUNT_KEY, id);
    else localStorage.removeItem(ACCOUNT_KEY);
  };
  const switchable = (): SwitchableAccount[] =>
    (ready(accounts) ?? []).map((entry) => ({
      id: entry.id,
      name: entry.name,
      detail: entry.email,
      avatar: entry.avatar,
    }));
  // An account removed meanwhile: back to all.
  const activeAccount = () =>
    switchable().some((entry) => entry.id === account()) ? account() : null;
  const [threads, { refetch: refetchThreads }] = createResource(
    () => ({ box: box(), account: activeAccount(), version: dataVersion() }),
    async ({ box, account }) => {
      // Archived mail of both categories: Signal first is rarely what one looks for, so merge.
      if (box !== "archive") return commands.mailThreads(box, false, account);
      const [signal, noise] = await Promise.all([
        commands.mailThreads("signal", true, account),
        commands.mailThreads("noise", true, account),
      ]);
      return [...signal, ...noise].sort((a, b) => b.last_at.localeCompare(a.last_at));
    },
  );
  const items = createMemo(() => (ready(threads) ?? []).filter((t) => !hidden().has(t.id)));
  const selected = createMemo(() => {
    const index = items().findIndex((thread) => thread.id === selectedId());
    return index === -1 ? 0 : index;
  });
  const current = () => items()[selected()];
  /** The thread shown in full in the reading pane; selecting another one only previews it. */
  const [openedId, setOpenedId] = createSignal<string | null>(null);
  reportSelection(
    () => props.focused,
    () => {
      const thread = items().find((entry) => entry.id === openedId()) ?? current();
      return thread ? { id: thread.id, title: thread.subject, kind: "mail_thread" } : null;
    },
  );
  let section: HTMLElement | undefined;
  let aside: HTMLElement | undefined;
  let reader: HTMLElement | undefined;
  const focusList = () => section?.querySelector<HTMLElement>("[role='listbox']")?.focus();

  const read = (thread: ThreadView, inNewPane: boolean) => {
    // A narrow pane hides the reading pane: open the thread's page instead.
    if (inNewPane || !aside || getComputedStyle(aside).display === "none") {
      openBlock(thread.id, inNewPane, props.paneIndex);
      return;
    }
    setSelectedId(thread.id);
    setOpenedId(thread.id);
    queueMicrotask(() => reader?.focus());
  };

  /** The read thread left the box: select its neighbour, as archiving from the list does. */
  const leaveReader = () => {
    const next = items()[selected() + 1] ?? items()[selected() - 1];
    setSelectedId(next?.id ?? null);
    setOpenedId(null);
    focusList();
  };
  const errors = () => (ready(accounts) ?? []).filter((account) => account.last_error);

  createEffect(() => {
    if (threads.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  const hide = (id: string, value: boolean) => {
    const next = new Set(hidden());
    if (value) next.add(id);
    else next.delete(id);
    setHidden(next);
  };

  const moveAway = (thread: ThreadView) => {
    const next = items()[selected() + 1] ?? items()[selected() - 1];
    setSelectedId(next?.id ?? null);
    hide(thread.id, true);
  };

  const archive = async (thread: ThreadView) => {
    const archived = box() !== "archive";
    moveAway(thread);
    try {
      await commands.archiveMailThread(thread.id, archived);
      notifyDataChanged();
      pushUndo({
        label: archived ? t("Thread archived") : t("Thread moved back to the inbox"),
        undo: async () => {
          await commands.archiveMailThread(thread.id, !archived);
          hide(thread.id, false);
          notifyDataChanged();
        },
      });
    } catch (failure) {
      console.error("archive_mail_thread failed", failure);
      hide(thread.id, false);
      showToast(t("Couldn't archive; nothing changed."), "error");
    }
  };

  const [starOverride, setStarOverride] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const isStarred = (thread: ThreadView) => starOverride().get(thread.id) ?? thread.starred;
  // Fresh data from the store (a star changed on the phone) replaces local guesses.
  createEffect(() => {
    if (threads.state === "ready") setStarOverride(new Map());
  });

  const toggleStar = async (thread: ThreadView) => {
    const starred = !isStarred(thread);
    setStarOverride(new Map(starOverride()).set(thread.id, starred));
    try {
      await commands.starMailThread(thread.id, starred);
      notifyDataChanged();
    } catch (failure) {
      console.error("star_mail_thread failed", failure);
      setStarOverride(new Map(starOverride()).set(thread.id, !starred));
      showToast(t("Couldn't change the star."), "error");
    }
  };

  const trash = async (thread: ThreadView) => {
    moveAway(thread);
    try {
      await commands.trashMailThread(thread.id);
      notifyDataChanged();
      pushUndo({
        label: t("Thread moved to trash"),
        undo: async () => {
          try {
            await commands.untrashMailThread(thread.id);
            hide(thread.id, false);
            notifyDataChanged();
          } catch (failure) {
            showToast(errorMessage(failure, t("Couldn't undo.")), "error");
          }
        },
      });
    } catch (failure) {
      console.error("trash_mail_thread failed", failure);
      hide(thread.id, false);
      showToast(t("Couldn't delete; nothing changed."), "error");
    }
  };

  const refile = async (thread: ThreadView) => {
    const messages = await commands.mailThread(thread.id);
    const sender = [...messages].reverse().find((message) => !message.outgoing)?.from;
    if (!sender) {
      showToast(t("No sender to move in this thread."));
      return;
    }
    const target: MailCategory = thread.category === "signal" ? "noise" : "signal";
    moveAway(thread);
    try {
      const previous = await commands.setSenderCategory(sender.address, target);
      notifyDataChanged();
      pushUndo({
        label: `${sender.address} → ${target === "noise" ? t("Other") : t("Important")}`,
        undo: async () => {
          if (previous) await commands.setSenderCategory(sender.address, previous);
          else await commands.clearSenderCategory(sender.address, thread.category);
          hide(thread.id, false);
          notifyDataChanged();
        },
      });
    } catch (failure) {
      console.error("set_sender_category failed", failure);
      hide(thread.id, false);
      showToast(t("Couldn't move this sender."), "error");
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // "#" is typed with ⌥ on Swiss and French Mac keyboards: let it through.
    if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "#")) return;
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "listbox") {
      return;
    }
    const thread = current();
    const tab = BOXES.find((entry) => entry.key === event.key);
    if (tab) {
      setBox(tab.value);
    } else if (event.key === "e" && thread) {
      void archive(thread);
    } else if (event.key === "m" && thread) {
      void refile(thread);
    } else if (event.key === "s" && thread) {
      void toggleStar(thread);
    } else if ((event.key === "#" || event.key === "Backspace") && thread) {
      void trash(thread);
    } else if (event.key === "c") {
      setComposing({
        accountId: activeAccount() ?? undefined,
        to: "",
        cc: "",
        subject: "",
        replyTo: null,
      });
    } else if (event.key === "]" || event.key === "[") {
      setAccount(cycleAccount(switchable(), activeAccount(), event.key === "]" ? 1 : -1));
    } else {
      return;
    }
    event.preventDefault();
  };

  const syncNow = () =>
    commands
      .syncMailNow()
      .then(() => showToast(t("Sync started")))
      .catch((failure: unknown) => console.error("sync_mail_now failed", failure));

  return (
    <div class="flex h-full min-h-0">
      <section
        ref={section}
        aria-label={t("Mail")}
        onKeyDown={onKeyDown}
        class="flex min-w-0 flex-1 flex-col border-r border-border @3xl:max-w-lg"
      >
        <Show when={switchable().length > 1}>
          <div class="border-b border-border px-3 py-2">
            <AccountSwitcher
              accounts={switchable()}
              selected={activeAccount()}
              onSelect={setAccount}
              label={t("Mail accounts")}
            />
          </div>
        </Show>
        <div
          role="toolbar"
          aria-label={t("Mailboxes")}
          class="flex items-center gap-1.5 border-b border-border px-3 py-2"
        >
          <For each={BOXES}>
            {(entry) => (
              <button
                type="button"
                aria-pressed={box() === entry.value}
                onClick={() => setBox(entry.value)}
                class={chip}
              >
                {entry.label}
              </button>
            )}
          </For>
          <button
            type="button"
            aria-label={t("Sync now")}
            title={t("Sync now")}
            onClick={() => void syncNow()}
            class="ml-auto flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
          >
            <RefreshCw size={13} />
          </button>
        </div>
        <For each={errors()}>
          {(account) => (
            <p role="alert" class="border-b border-border px-3 py-1.5 text-xs text-danger">
              {account.email} : {t(account.last_error ?? "")}
            </p>
          )}
        </For>
        <div class="min-h-0 flex-1">
          <List
            items={items()}
            {...loadState(threads, refetchThreads)}
            label={BOXES.find((entry) => entry.value === box())?.label ?? t("Mail")}
            rowHeight={56}
            selectedIndex={selected()}
            onSelect={(index) => setSelectedId(items()[index]?.id ?? null)}
            onOpen={(index, inNewPane) => {
              const thread = items()[index];
              if (thread) read(thread, inNewPane);
            }}
            sectionOf={(thread) => timeGroup(new Date(thread.last_at))}
            empty={
              <Show when={threads.state === "ready" && accounts.state === "ready"}>
                <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                  <Show
                    when={(ready(accounts) ?? []).length > 0}
                    fallback={
                      <>
                        <p>{t("No mail account connected.")}</p>
                        <button
                          type="button"
                          onClick={() => openApps("google")}
                          class="h-8 rounded-md border border-border px-3 hover:text-text"
                        >
                          {t("Connect an account")}
                        </button>
                      </>
                    }
                  >
                    <p>
                      {box() === "signal"
                        ? t("Inbox zero. Nothing to process.")
                        : t("Nothing here.")}
                    </p>
                  </Show>
                </div>
              </Show>
            }
            renderRow={(thread) => (
              // biome-ignore lint/a11y: the listbox owns keys; a click reads like Enter does
              <div
                class="w-full min-w-0"
                onClick={(event) => !event.shiftKey && read(thread, false)}
              >
                <ThreadRow thread={thread} starred={isStarred(thread)} />
              </div>
            )}
          />
        </div>
        <Show when={items().length > 0}>
          <p class="flex items-center gap-3 border-t border-border px-3 py-1.5 text-xs text-muted">
            <span class="flex items-center gap-1">
              <Shortcut keys="e" /> {t("archive")}
            </span>
            <span class="flex items-center gap-1">
              <Shortcut keys="s" /> {t("star")}
            </span>
            <span class="flex items-center gap-1">
              <Shortcut keys="#" /> {t("trash")}
            </span>
            <span class="flex items-center gap-1">
              <Shortcut keys="m" /> {t("move")}
            </span>
            <span class="flex items-center gap-1">
              <Shortcut keys="c" /> {t("compose")}
            </span>
            <span class="flex items-center gap-1">
              <Shortcut keys="1" />
              <Shortcut keys="2" />
              <Shortcut keys="3" /> {t("tabs")}
            </span>
          </p>
        </Show>
      </section>
      <aside ref={aside} aria-label={t("Reading")} class="hidden min-w-0 flex-1 @3xl:flex">
        <Show when={current()}>
          {(thread) => (
            <Show when={thread().id === openedId()} fallback={<ThreadPreview thread={thread()} />}>
              <article
                ref={reader}
                tabIndex={-1}
                aria-label={thread().subject}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.preventDefault();
                  focusList();
                }}
                class="flex w-full flex-col gap-4 overflow-y-auto p-8 outline-none"
              >
                <h2 class="text-xl font-semibold tracking-tight">{thread().subject}</h2>
                <MailThread id={thread().id} archived={box() === "archive"} onGone={leaveReader} />
                <p class="flex items-center gap-1.5 text-xs text-muted">
                  <Shortcut keys="escape" /> {t("Back to list")}
                </p>
              </article>
            </Show>
          )}
        </Show>
      </aside>
    </div>
  );
}

function ThreadRow(props: { thread: ThreadView; starred: boolean }): JSX.Element {
  const unread = () => props.thread.unread > 0;
  const who = () => props.thread.people[0] ?? t("Me");
  return (
    <div class="flex w-full min-w-0 items-start gap-2.5 py-1">
      <Show when={unread()} fallback={<span aria-hidden="true" class="mt-2 size-1.5 shrink-0" />}>
        <span
          role="img"
          aria-label={t("Unread")}
          class="mt-2 size-1.5 shrink-0 rounded-full bg-accent"
        />
      </Show>
      <Avatar name={who()} size={28} />
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="flex min-w-0 items-baseline gap-2">
          <span class="truncate" classList={{ "font-medium": unread() }}>
            {props.thread.people.join(", ") || t("Me")}
          </span>
          <Show when={props.thread.messages > 1}>
            <span class="shrink-0 text-xs text-muted">{props.thread.messages}</span>
          </Show>
          <For each={props.thread.labels.slice(0, 2)}>
            {(label) => (
              <span class="shrink-0 rounded border border-border px-1 text-[10px] text-muted">
                {label}
              </span>
            )}
          </For>
          <Show when={props.starred}>
            <Star
              size={12}
              role="img"
              aria-label={t("Star")}
              class="shrink-0 fill-current text-[#e5a50a]"
            />
          </Show>
          <span class="ml-auto shrink-0 text-xs text-muted">
            {relativeTime(new Date(props.thread.last_at))}
          </span>
        </div>
        <div class="truncate text-xs text-muted">
          <span class="text-text" classList={{ "font-medium": unread() }}>
            {props.thread.subject}
          </span>{" "}
          — {props.thread.snippet}
        </div>
      </div>
    </div>
  );
}

function ThreadPreview(props: { thread: ThreadView }): JSX.Element {
  return (
    <div class="flex w-full flex-col gap-4 p-8">
      <div class="text-xs text-muted">{props.thread.account_email}</div>
      <h2 class="text-xl font-semibold tracking-tight">{props.thread.subject}</h2>
      <p class="text-sm text-muted">{props.thread.people.join(", ") || t("Me")}</p>
      <p class="line-clamp-6 leading-relaxed">{props.thread.snippet}</p>
      <p class="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
        <span class="flex items-center gap-1.5">
          <Shortcut keys="enter" /> {t("read")}
        </span>
        <span class="flex items-center gap-1.5">
          <Shortcut keys="shift+enter" /> {t("In a new split")}
        </span>
      </p>
    </div>
  );
}
