import { ContextMenu } from "@kobalte/core/context-menu";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import SquarePen from "lucide-solid/icons/square-pen";
import Star from "lucide-solid/icons/star";
import X from "lucide-solid/icons/x";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Show,
} from "solid-js";
import {
  commands,
  type MailAccountView,
  type Mailbox,
  type MailCategory,
  type MailTarget,
  type ThreadView,
} from "../bindings";
import { t } from "../i18n";
import { isEditable } from "../keymap/keymap";
import { Avatar } from "../ui/Avatar";
import { DETAIL_WIDTH } from "../ui/DetailPane";
import { iconButton, menuContent, menuItem } from "../ui/inputs";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { openApps } from "./AppsSettings";
import { reportSelection } from "./agents";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { MailMoveDialog } from "./MailMoveDialog";
import { MailScheduled } from "./MailScheduled";
import { MailThread, replyToThread, threadToTask } from "./MailThread";
import {
  collapsedRows,
  folderLabel,
  formatAddress,
  MAILBOX_LABELS,
  type MailPlace,
  mailEntries,
  mailPlace,
  placeKey,
  placeTarget,
  setComposing,
  setMailPlace,
  setSidebarFocusWanted,
  setSnoozing,
} from "./mail";
import { formatWhen } from "./reminders";
import { senderPhoto } from "./sender-photos";
import {
  focusPaneIfIdle,
  openBlock,
  pushUndo,
  setSidebarOpen,
  showToast,
  sidebarOpen,
} from "./state";
import { relativeTime, timeGroup } from "./time-groups";

const LIST_MIN_REM = 18;

/** Same rem as the list's `min-w-72`, so the check follows the text size like the layout does. */
const readerFits = (paneWidth: number): boolean => {
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return paneWidth >= LIST_MIN_REM * rem + DETAIL_WIDTH.min;
};

const NUMBER_KEYS: Record<string, Mailbox> = { "1": "signal", "2": "noise", "3": "archive" };

/** `key` is the typed character. */
interface ThreadAction {
  label: string;
  key: string;
  run: () => void;
}

interface MailViewProps {
  paneIndex: number;
  focused: boolean;
}

export function MailView(props: MailViewProps): JSX.Element {
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const [selectedId, setSelectedId] = createSignal<string | null>(null);

  const [accounts] = createResource(dataVersion, () => commands.mailAccounts());
  const [folders] = createResource(dataVersion, () => commands.mailFolders());
  const box = () => mailPlace().mailbox;
  // An account removed meanwhile: back to all.
  const activeAccount = () => {
    const account = mailPlace().account;
    return (ready(accounts) ?? []).some((entry) => entry.id === account) ? account : null;
  };
  const place = (): MailPlace => ({ ...mailPlace(), account: activeAccount() });
  const mailAccounts = () => (ready(accounts) ?? []).filter((account) => account.has_mail);
  /** Across accounts, each mail says whose it is. */
  const accountShown = (thread: ThreadView): MailAccountView | undefined =>
    activeAccount() === null && mailAccounts().length > 1
      ? mailAccounts().find((account) => account.id === thread.account_id)
      : undefined;
  const entries = createMemo(() =>
    mailEntries(ready(accounts) ?? [], [], collapsedRows(), ready(folders) ?? []).filter(
      (entry) => entry.kind === "mailbox",
    ),
  );
  const title = () => {
    const current = place();
    if (current.mailbox === "folder") {
      const folder = (ready(folders) ?? []).find(
        (entry) => entry.account_id === current.account && entry.name === current.folder,
      );
      return folder ? folderLabel(folder) : (current.folder ?? "");
    }
    const key = placeKey(current);
    return t(entries().find((entry) => entry.key === key)?.label ?? MAILBOX_LABELS[box()]);
  };
  const accountEmail = () =>
    (ready(accounts) ?? []).find((entry) => entry.id === activeAccount())?.email;
  const cycleMailbox = (step: number) => {
    const list = entries();
    if (list.length === 0) return;
    const at = list.findIndex((entry) => entry.key === placeKey(place()));
    const next = list[(at + step + list.length) % list.length];
    if (next?.kind === "mailbox") setMailPlace(next.place);
  };
  const focusSidebar = () => {
    setSidebarOpen(true);
    setSidebarFocusWanted(true);
  };
  // A remembered place the sidebar no longer offers (account or folder gone): back to Important.
  createEffect(() => {
    if (accounts.state !== "ready" || folders.state !== "ready") return;
    const all = mailEntries(accounts() ?? [], [], new Set(), folders() ?? []);
    const key = placeKey(mailPlace());
    if (all.length > 0 && !all.some((entry) => entry.key === key)) {
      setMailPlace({ account: null, mailbox: "signal" });
    }
  });
  const [threads, { refetch: refetchThreads }] = createResource(
    () => {
      const current = place();
      // A folder belongs to one account: wait until the accounts say which.
      if (current.mailbox === "folder" && !current.account) return false;
      return { ...current, version: dataVersion() };
    },
    ({ mailbox, account, folder }) => commands.mailThreads(mailbox, account, folder ?? null),
  );
  // Fresh data says where each conversation is now: rows hidden ahead of it come back if they stayed.
  createEffect(() => {
    if (threads.state === "ready") setHidden(new Set<string>());
  });
  const items = createMemo(() => (ready(threads) ?? []).filter((t) => !hidden().has(t.id)));
  const selected = createMemo(() => {
    const index = items().findIndex((thread) => thread.id === selectedId());
    return index === -1 ? 0 : index;
  });
  const current = () => items()[selected()];
  /** The thread shown in full in the reading pane; selecting another one only previews it. */
  const [openedId, setOpenedId] = createSignal<string | null>(null);
  const [readerWidth, setReaderWidth] = createColumnWidth("detail-mail", DETAIL_WIDTH);
  const opened = () => items().find((entry) => entry.id === openedId());
  reportSelection(
    () => props.focused,
    () => {
      const thread = opened() ?? current();
      return thread ? { id: thread.id, title: thread.subject, kind: "mail_thread" } : null;
    },
  );
  let section: HTMLElement | undefined;
  let root: HTMLDivElement | undefined;
  let reader: HTMLElement | undefined;
  const focusList = () => section?.querySelector<HTMLElement>("[role='listbox']")?.focus();

  /** A draft opens in the composer, to finish and send; false when the thread holds none. */
  const editDraft = async (thread: ThreadView): Promise<boolean> => {
    try {
      const draft = [...(await commands.mailThread(thread.id))].reverse().find((m) => m.draft);
      if (!draft) return false;
      setComposing({
        accountId: draft.account_id,
        to: draft.to.map(formatAddress).join(", "),
        cc: draft.cc.map(formatAddress).join(", "),
        subject: draft.subject,
        replyTo: null,
        text: draft.body,
        fromDraft: draft.id,
      });
    } catch (failure) {
      console.error("mail_thread failed", failure);
      showToast(t("Couldn't open this draft."), "error");
    }
    return true;
  };

  const read = async (thread: ThreadView, inNewPane: boolean) => {
    if (box() === "drafts" && !inNewPane && (await editDraft(thread))) return;
    // A narrow pane hides the reading pane: open the thread's page instead.
    if (inNewPane || !root || !readerFits(root.clientWidth)) {
      openBlock(thread.id, inNewPane, props.paneIndex);
      return;
    }
    setSelectedId(thread.id);
    setOpenedId(thread.id);
    queueMicrotask(() => reader?.focus());
  };

  // The opened thread left the list (archived, moved, another mailbox): the reader closes and,
  // if its focus went with it, the list takes the keys.
  createEffect(() => {
    if (!openedId() || opened()) return;
    setOpenedId(null);
    if (document.activeElement === null || document.activeElement === document.body) focusList();
  });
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

  /** Takes the thread out of this list at once; undo moves it from `to` back here. */
  const moveOut = async (
    thread: ThreadView,
    run: () => Promise<null>,
    to: MailTarget,
    label: string,
    failed: string,
  ) => {
    const here = placeTarget(mailPlace());
    moveAway(thread);
    try {
      await run();
      notifyDataChanged();
      pushUndo({
        label,
        undo: async () => {
          try {
            await commands.moveMailThread(thread.id, to, here);
            hide(thread.id, false);
            notifyDataChanged();
          } catch (failure) {
            showToast(errorMessage(failure, t("Couldn't undo.")), "error");
          }
        },
      });
    } catch (failure) {
      console.error("moving a mail thread failed", failure);
      hide(thread.id, false);
      showToast(errorMessage(failure, failed), "error");
    }
  };

  const moveTo = (thread: ThreadView, to: MailTarget, label: string) =>
    moveOut(
      thread,
      () => commands.moveMailThread(thread.id, placeTarget(mailPlace()), to),
      to,
      label,
      t("Couldn't move; nothing changed."),
    );

  const trash = (thread: ThreadView) =>
    moveOut(
      thread,
      () => commands.trashMailThread(thread.id),
      { role: "trash" },
      t("Thread moved to trash"),
      t("Couldn't delete; nothing changed."),
    );

  /** `e`: archive from the inbox and folders, back to the inbox from Archive, Spam and Trash. */
  const archiveKey = async (thread: ThreadView): Promise<void> => {
    const mailbox = box();
    if (mailbox === "folder" || mailbox === "sent") {
      await moveTo(thread, { role: "archive" }, t("Thread archived"));
    } else if (mailbox === "spam" || mailbox === "trash") {
      await moveTo(thread, { role: "inbox" }, t("Thread moved back to the inbox"));
    } else if (mailbox !== "drafts") {
      await archive(thread);
    }
  };

  const spamKey = (thread: ThreadView) =>
    box() === "spam"
      ? moveTo(thread, { role: "inbox" }, t("Not spam: back to the inbox"))
      : moveTo(thread, { role: "spam" }, t("Marked as spam"));

  const toggleRead = async (thread: ThreadView) => {
    try {
      await commands.setMailThreadSeen(thread.id, thread.unread > 0);
      notifyDataChanged();
    } catch (failure) {
      console.error("set_mail_thread_seen failed", failure);
      showToast(t("Couldn't change the read state."), "error");
    }
  };

  const [moving, setMoving] = createSignal<ThreadView | null>(null);

  const refile = async (thread: ThreadView) => {
    try {
      const messages = await commands.mailThread(thread.id);
      const sender = [...messages].reverse().find((message) => !message.outgoing)?.from;
      if (!sender) {
        showToast(t("No sender to move in this thread."));
        return;
      }
      const target: MailCategory = thread.category === "signal" ? "noise" : "signal";
      moveAway(thread);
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
      console.error("moving the sender failed", failure);
      hide(thread.id, false);
      showToast(t("Couldn't move this sender."), "error");
    }
  };

  /** One table for the keys and the right-click menu, so both offer the same actions. */
  const threadActions = (thread: ThreadView): ThreadAction[][] => {
    const mailbox = box();
    const archive: ThreadAction[] =
      mailbox === "drafts"
        ? []
        : [
            {
              label: ["archive", "spam", "trash"].includes(mailbox)
                ? t("Move back to inbox")
                : t("Archive"),
              key: "e",
              run: () => void archiveKey(thread),
            },
          ];
    // Already in the trash: nothing more to delete.
    const remove: ThreadAction[] =
      mailbox === "trash" ? [] : [{ label: t("Trash"), key: "#", run: () => void trash(thread) }];
    return [
      [
        { label: t("Reply"), key: "r", run: () => void replyToThread(thread.id, false) },
        {
          label: t("Reply all"),
          key: "R",
          run: () => void replyToThread(thread.id, true),
        },
      ],
      [
        ...archive,
        ...remove,
        {
          label: isStarred(thread) ? t("Remove star") : t("Star"),
          key: "s",
          run: () => void toggleStar(thread),
        },
        {
          label: thread.unread > 0 ? t("Mark as read") : t("Mark as unread"),
          key: "u",
          run: () => void toggleRead(thread),
        },
      ],
      [
        ...(mailbox === "drafts"
          ? []
          : [{ label: t("Snooze…"), key: "z", run: () => setSnoozing(thread) }]),
        { label: t("Move to…"), key: "v", run: () => setMoving(thread) },
        {
          label: mailbox === "spam" ? t("Not spam") : t("Mark as spam"),
          key: "!",
          run: () => void spamKey(thread),
        },
        {
          label:
            thread.category === "signal"
              ? t("Move sender to Other")
              : t("Move sender to Important"),
          key: "m",
          run: () => void refile(thread),
        },
      ],
      [{ label: t("Create task"), key: "t", run: () => void threadToTask(thread.id) }],
    ];
  };

  const compose = () =>
    setComposing({
      accountId: activeAccount() ?? undefined,
      to: "",
      cc: "",
      subject: "",
      replyTo: null,
    });

  /** Keys of the list and of the reader: they act on the selected thread, or the opened one. */
  const onKeyDown = (event: KeyboardEvent) => {
    // The reader's own keys (reply, archive…) already ran.
    if (event.defaultPrevented || isEditable(event.target)) return;
    // "#" is typed with ⌥ on Swiss and French Mac keyboards: let it through.
    if (event.metaKey || event.ctrlKey || (event.altKey && event.key !== "#")) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const inReader = reader?.contains(target) === true;
    // Keys from a dialog or menu bubble here through their portal: only the list's are ours.
    const inList = target.getAttribute("role") === "listbox" && section?.contains(target) === true;
    if (!inReader && !inList) return;
    if (event.key === "Escape" && openedId()) {
      event.preventDefault();
      setOpenedId(null);
      focusList();
      return;
    }
    if (inReader && (event.key === "j" || event.key === "k")) {
      const next = items()[selected() + (event.key === "j" ? 1 : -1)];
      if (next) void read(next, false);
      event.preventDefault();
      return;
    }
    const thread = inReader ? opened() : current();
    const pressed = event.key === "Backspace" ? "#" : event.key;
    const action =
      thread &&
      threadActions(thread)
        .flat()
        .find((entry) => entry.key === pressed);
    const numbered = NUMBER_KEYS[event.key];
    if (action) {
      action.run();
    } else if (numbered) {
      setMailPlace({ account: null, mailbox: numbered });
    } else if (event.key === "b") {
      focusSidebar();
    } else if (event.key === "c") {
      compose();
    } else if (event.key === "]" || event.key === "[") {
      cycleMailbox(event.key === "]" ? 1 : -1);
    } else {
      return;
    }
    event.preventDefault();
  };

  const [menuThread, setMenuThread] = createSignal<ThreadView | null>(null);
  /** Right-click on a row selects it and opens its menu; elsewhere, no menu. */
  const onRowMenu = (event: MouseEvent) => {
    const row = event.target instanceof Element ? event.target.closest("[data-thread-id]") : null;
    const thread = items().find((entry) => entry.id === row?.getAttribute("data-thread-id"));
    if (!thread) {
      event.preventDefault();
      return;
    }
    setSelectedId(thread.id);
    setMenuThread(thread);
  };
  /** The menu is gone: keys go back to the reader or the list, unless something took them. */
  const afterMenu = (event: Event) => {
    event.preventDefault();
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    if (opened()) reader?.focus();
    else focusList();
  };

  const syncNow = () =>
    commands
      .syncMailNow()
      .then(() => showToast(t("Sync started")))
      .catch((failure: unknown) => console.error("sync_mail_now failed", failure));

  return (
    <div ref={root} class="flex h-full min-h-0">
      <section
        ref={section}
        aria-label={t("Mail")}
        onKeyDown={onKeyDown}
        class="relative flex min-w-0 flex-1 flex-col"
        classList={{ "border-r border-border": openedId() !== null }}
      >
        <div class="flex h-10 items-center gap-2 border-b border-border px-3">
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
          <h2 class="truncate text-sm font-semibold">{title()}</h2>
          <Show when={accountEmail()}>
            {(email) => <span class="truncate text-xs text-muted">{email()}</span>}
          </Show>
          <button
            type="button"
            aria-label={t("Sync now")}
            title={t("Sync now")}
            onClick={() => void syncNow()}
            class={`ml-auto shrink-0 ${iconButton} size-6`}
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            aria-label={t("New message")}
            title={t("New message")}
            onClick={compose}
            class={`shrink-0 ${iconButton} size-6`}
          >
            <SquarePen size={13} />
          </button>
          <MailScheduled />
        </div>
        <For each={errors()}>
          {(account) => (
            <p role="alert" class="border-b border-border px-3 py-1.5 text-xs text-danger">
              {account.email} : {t(account.last_error ?? "")}
            </p>
          )}
        </For>
        <ContextMenu>
          <ContextMenu.Trigger class="min-h-0 flex-1" onContextMenu={onRowMenu}>
            <List
              items={items()}
              {...loadState(threads, refetchThreads)}
              label={title()}
              rowHeight={56}
              selectedIndex={selected()}
              onSelect={(index) => setSelectedId(items()[index]?.id ?? null)}
              onOpen={(index, inNewPane) => {
                const thread = items()[index];
                if (thread) void read(thread, inNewPane);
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
                            onClick={() => openApps("mail")}
                            class="h-8 rounded-md border border-border px-3 hover:text-text"
                          >
                            {t("Connect an account")}
                          </button>
                        </>
                      }
                    >
                      {/* Focusable even when empty, so the mailbox keys keep working. */}
                      <div
                        role="listbox"
                        tabIndex={0}
                        data-autofocus
                        aria-label={title()}
                        class="outline-none"
                      >
                        <p>
                          {box() === "signal" || box() === "inbox"
                            ? t("Inbox zero. Nothing to process.")
                            : t("Nothing here.")}
                        </p>
                      </div>
                    </Show>
                  </div>
                </Show>
              }
              renderRow={(thread) => (
                // biome-ignore lint/a11y: the listbox owns keys; a click reads like Enter does
                <div
                  data-thread-id={thread.id}
                  class="flex w-full min-w-0 items-center self-stretch"
                  onClick={(event) => !event.shiftKey && void read(thread, false)}
                >
                  <ThreadRow
                    thread={thread}
                    starred={isStarred(thread)}
                    account={accountShown(thread)}
                  />
                </div>
              )}
            />
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content class={menuContent} onCloseAutoFocus={afterMenu}>
              <Show when={menuThread()}>
                {(thread) => (
                  <>
                    <ContextMenu.Item class={menuItem} onSelect={() => void read(thread(), false)}>
                      {t("Open")}
                    </ContextMenu.Item>
                    <For each={threadActions(thread())}>
                      {(group, index) => (
                        <>
                          <Show when={index() > 0}>
                            <ContextMenu.Separator class="my-1 border-border" />
                          </Show>
                          <For each={group}>
                            {(action) => (
                              <ContextMenu.Item class={menuItem} onSelect={action.run}>
                                {action.label}
                              </ContextMenu.Item>
                            )}
                          </For>
                        </>
                      )}
                    </For>
                  </>
                )}
              </Show>
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu>
      </section>
      <Show when={opened()}>
        {(thread) => (
          <aside
            aria-label={t("Reading")}
            onKeyDown={onKeyDown}
            style={{ width: `${readerWidth()}px` }}
            class="relative flex max-w-[calc(100%-18rem)] shrink-0"
          >
            <ResizeHandle
              side="right"
              width={readerWidth()}
              onChange={setReaderWidth}
              {...DETAIL_WIDTH}
            />
            <article
              ref={reader}
              tabIndex={-1}
              aria-label={thread().subject}
              class="flex w-full flex-col gap-4 overflow-y-auto p-8 outline-none"
            >
              <div class="flex items-start gap-2">
                <h2 class="min-w-0 flex-1 text-xl font-semibold tracking-tight">
                  {thread().subject}
                </h2>
                <button
                  type="button"
                  aria-label={t("Back to list")}
                  title={t("Back to list")}
                  onClick={() => {
                    setOpenedId(null);
                    focusList();
                  }}
                  class={`${iconButton} size-7 shrink-0`}
                >
                  <X size={14} />
                </button>
              </div>
              <MailThread
                id={thread().id}
                snoozedUntil={thread().snoozed_until}
                archived={["archive", "spam", "trash"].includes(box())}
                trashed={box() === "trash"}
                onArchive={() => {
                  if (box() !== "drafts") void archiveKey(thread());
                }}
                onTrash={() => void trash(thread())}
              />
            </article>
          </aside>
        )}
      </Show>
      <MailMoveDialog
        thread={moving()}
        folders={ready(folders) ?? []}
        place={place()}
        onClose={() => setMoving(null)}
        onMove={(thread, target, label) =>
          void moveTo(thread, target, t("Moved to {folder}", { folder: label }))
        }
      />
    </div>
  );
}

function ThreadRow(props: {
  thread: ThreadView;
  starred: boolean;
  account?: MailAccountView;
}): JSX.Element {
  const unread = () => props.thread.unread > 0;
  const who = () => props.thread.people[0] ?? t("Me");
  return (
    <div class="flex w-full min-w-0 items-start gap-2.5 py-1">
      <Show when={unread()} fallback={<span aria-hidden="true" class="mt-2 size-2 shrink-0" />}>
        <span
          role="img"
          aria-label={t("Unread")}
          class="mt-2 size-2 shrink-0 rounded-full bg-accent"
        />
      </Show>
      <span class="relative shrink-0">
        <Avatar name={who()} src={senderPhoto(props.thread.sender)} size={28} />
        <Show when={props.account}>
          {(account) => (
            <span class="absolute -right-1 -bottom-1 rounded-full ring-2 ring-[var(--bg)]">
              <Avatar name={account().name} src={account().avatar} size={14} />
            </span>
          )}
        </Show>
      </span>
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="flex min-w-0 items-baseline gap-2">
          <span
            class="truncate"
            classList={{ "font-semibold text-text": unread(), "text-muted": !unread() }}
          >
            {props.thread.people.join(", ") || t("Me")}
          </span>
          <Show when={props.thread.messages > 1}>
            <span class="shrink-0 text-xs text-muted">{props.thread.messages}</span>
          </Show>
          <For each={props.thread.labels.slice(0, 2)}>
            {(label) => (
              <span class="shrink-0 rounded border border-border px-1 text-[0.625rem] text-muted">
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
            {props.thread.snoozed_until
              ? formatWhen(props.thread.snoozed_until)
              : relativeTime(new Date(props.thread.last_at))}
          </span>
        </div>
        <div class="flex min-w-0 items-baseline gap-1.5 text-xs text-muted">
          <Show when={props.account}>
            {(account) => (
              <span
                class="max-w-32 shrink-0 truncate rounded border border-border px-1 text-[0.625rem]"
                title={account().email}
              >
                {account().name || account().email}
              </span>
            )}
          </Show>
          <span class="min-w-0 truncate">
            <span classList={{ "font-semibold text-text": unread(), "text-muted": !unread() }}>
              {props.thread.subject}
            </span>{" "}
            — {props.thread.snippet}
          </span>
        </div>
      </div>
    </div>
  );
}
