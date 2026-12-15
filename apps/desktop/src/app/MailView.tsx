import { ContextMenu } from "@kobalte/core/context-menu";
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Inbox from "lucide-solid/icons/inbox";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import Paperclip from "lucide-solid/icons/paperclip";
import Search from "lucide-solid/icons/search";
import Star from "lucide-solid/icons/star";
import X from "lucide-solid/icons/x";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  on,
  Show,
} from "solid-js";
import {
  commands,
  type MailAccountView,
  type MailCategory,
  type MailTarget,
  type ThreadView,
} from "../bindings";
import { t } from "../i18n";
import { isEditable } from "../keymap/keymap";
import { Avatar, avatarColor } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { DETAIL_WIDTH } from "../ui/DetailPane";
import { EmptyState } from "../ui/Feedback";
import { field, iconButton, menuContent, menuItem } from "../ui/inputs";
import { List } from "../ui/List";
import { type ColumnWidthRange, createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { openApps } from "./AppsSettings";
import { reportSelection } from "./agents";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { closeFocused, focusPane } from "./layout";
import { MailLoadOlder, THREAD_PAGE } from "./MailLoadOlder";
import { MailMoveDialog } from "./MailMoveDialog";
import { MailScheduled } from "./MailScheduled";
import { forwardThread, MailThread, replyToThread, threadToCard } from "./MailThread";
import {
  collapsedRows,
  composeNew,
  folderLabel,
  formatAddress,
  loadThreads,
  MAILBOX_LABELS,
  type MailPlace,
  mailEntries,
  placeKey,
  placeOfPane,
  placeTarget,
  SIDEBAR_BOXES,
  setComposing,
  setPlaceOfPane,
  setSidebarFocusWanted,
  setSnoozing,
  unreadIn,
} from "./mail";
import { chatTime } from "./messaging";
import { formatWhen } from "./reminders";
import { senderPhoto } from "./sender-photos";
import {
  focusPaneIfIdle,
  layout,
  openBlock,
  pushUndo,
  setSidebarOpen,
  showToast,
  sidebarOpen,
  updateLayout,
} from "./state";

const LIST_MIN_REM = 18;
/** The thread list beside an open conversation; the conversation takes the rest. */
const LIST_WIDTH: ColumnWidthRange = { initial: 367, min: 288, max: 560 };

/** Same rem as the list's `min-w-72`, so the check follows the text size like the layout does. */
const readerFits = (paneWidth: number): boolean => {
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return paneWidth >= LIST_MIN_REM * rem + DETAIL_WIDTH.min;
};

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
  const [counts] = createResource(dataVersion, () => commands.mailUnreadCounts());
  const mailPlace = () => placeOfPane(props.paneIndex);
  const setMailPlace = (next: MailPlace) => setPlaceOfPane(props.paneIndex, next);
  const split = () => layout.panes.length > 1;
  const box = () => mailPlace().mailbox;
  // An account removed meanwhile: back to all.
  const activeAccount = () => {
    const account = mailPlace().account;
    return (ready(accounts) ?? []).some((entry) => entry.id === account) ? account : null;
  };
  const place = (): MailPlace => ({ ...mailPlace(), account: activeAccount() });
  const mailAccounts = () => (ready(accounts) ?? []).filter((account) => account.has_mail);
  const entries = createMemo(() =>
    mailEntries(ready(accounts) ?? [], [], collapsedRows(), ready(folders) ?? []).filter(
      (entry) => entry.kind === "mailbox",
    ),
  );
  const title = () => {
    const current = place();
    if (current.mailbox === "folder") {
      const own = (ready(folders) ?? []).filter((entry) => entry.account_id === current.account);
      const folder = own.find((entry) => entry.name === current.folder);
      return folder ? folderLabel(folder, own) : (current.folder ?? "");
    }
    const key = placeKey(current);
    return t(entries().find((entry) => entry.key === key)?.label ?? MAILBOX_LABELS[box()]);
  };
  const scopedAccount = () => (ready(accounts) ?? []).find((entry) => entry.id === activeAccount());
  const unread = () => unreadIn(place(), ready(counts) ?? []);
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
  // A remembered folder that is gone: back to Inbox. A gone account already falls back to all.
  createEffect(() => {
    if (accounts.state !== "ready" || folders.state !== "ready") return;
    const current = place();
    const gone =
      current.mailbox === "folder" &&
      !(folders() ?? []).some(
        (folder) => folder.account_id === current.account && folder.name === current.folder,
      );
    if (gone) setMailPlace({ account: null, mailbox: "inbox" });
  });
  const [limit, setLimit] = createSignal(THREAD_PAGE);
  createEffect(
    on(
      () => placeKey(place()),
      () => setLimit(THREAD_PAGE),
      { defer: true },
    ),
  );
  const [threads, { refetch: refetchThreads }] = createResource(
    () => {
      const current = place();
      // A folder belongs to one account: wait until the accounts say which.
      if (current.mailbox === "folder" && !current.account) return false;
      return { ...current, version: dataVersion(), limit: limit() };
    },
    ({ mailbox, account, folder, limit }) => loadThreads(mailbox, account, folder ?? null, limit),
  );
  // Fresh data says where each conversation is now: rows hidden ahead of it come back if they stayed.
  createEffect(() => {
    if (threads.state === "ready") setHidden(new Set<string>());
  });
  const [unreadOnly, setUnreadOnly] = createSignal(false);
  const [searching, setSearching] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const matches = (thread: ThreadView) => {
    const words = query().trim().toLowerCase();
    if (!words) return true;
    return [thread.subject, thread.snippet, ...thread.people]
      .join(" ")
      .toLowerCase()
      .includes(words);
  };
  const items = createMemo(() =>
    (ready(threads) ?? []).filter(
      (thread) =>
        !hidden().has(thread.id) && (!unreadOnly() || thread.unread > 0) && matches(thread),
    ),
  );
  const selected = createMemo(() => {
    const index = items().findIndex((thread) => thread.id === selectedId());
    return index === -1 ? 0 : index;
  });
  const current = () => items()[selected()];
  /** The thread shown in full in the reading pane; selecting another one only previews it. */
  const [openedId, setOpenedId] = createSignal<string | null>(null);
  const [listWidth, setListWidth] = createColumnWidth("list-mail", LIST_WIDTH);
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

  // The thread may be the opened one, not the selected one: the selection moves only off itself.
  const moveAway = (thread: ThreadView) => {
    if (thread.id === current()?.id) {
      const next = items()[selected() + 1] ?? items()[selected() - 1];
      setSelectedId(next?.id ?? null);
    }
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
        { label: t("Forward (mail)"), key: "f", run: () => void forwardThread(thread.id) },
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
      [{ label: t("Create Trello card"), key: "t", run: () => void threadToCard(thread.id) }],
    ];
  };

  const compose = () => composeNew(activeAccount() ?? undefined);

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
    const numbered = /^[1-9]$/.test(event.key) ? SIDEBAR_BOXES[Number(event.key) - 1] : undefined;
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
  /** Right-click on a row selects it and opens its menu; elsewhere, the list's own menu. */
  const onRowMenu = (event: MouseEvent) => {
    const row = event.target instanceof Element ? event.target.closest("[data-thread-id]") : null;
    const thread = items().find((entry) => entry.id === row?.getAttribute("data-thread-id"));
    if (thread) setSelectedId(thread.id);
    setMenuThread(thread ?? null);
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

  const closeSearch = () => {
    setSearching(false);
    setQuery("");
    focusList();
  };
  const closeSplit = () =>
    updateLayout((current) => closeFocused(focusPane(current, props.paneIndex)));
  const scopeTo = (account: string | null) => {
    const mailbox = box() === "folder" ? "inbox" : box();
    setMailPlace({ account, mailbox });
  };

  const header = (
    <div
      class="flex shrink-0 flex-col justify-center gap-0.5 border-b border-border px-3"
      classList={{
        "h-11": !split(),
        "h-14": split(),
        "bg-elev-1": split() && props.focused,
      }}
    >
      <div class="flex min-w-0 items-center gap-2">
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
        <Show when={split()} fallback={<h2 class="truncate text-body font-semibold">{title()}</h2>}>
          <AccountPicker accounts={mailAccounts()} current={scopedAccount()} onPick={scopeTo} />
        </Show>
        <span class="ml-auto flex shrink-0 items-center gap-1">
          <Show when={split() && unread() > 0}>
            <span class="px-1 font-mono text-mono text-muted tabular-nums">{unread()}</span>
          </Show>
          <Show when={!split()}>
            <Chip pressed={unreadOnly()} onClick={() => setUnreadOnly(!unreadOnly())}>
              {t("Unread")}
            </Chip>
          </Show>
          <button
            type="button"
            aria-label={t("Search this list")}
            title={t("Search this list")}
            aria-pressed={searching()}
            onClick={() => (searching() ? closeSearch() : setSearching(true))}
            class={`${iconButton} size-6`}
          >
            <Search size={13} />
          </button>
          <MailScheduled>
            {(scheduled, openScheduled) => (
              <DropdownMenu>
                <DropdownMenu.Trigger
                  aria-label={t("More")}
                  title={t("More")}
                  class={`${iconButton} size-6`}
                >
                  <Ellipsis size={13} />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content class={menuContent}>
                    <DropdownMenu.Item
                      class={menuItem}
                      onSelect={() => setUnreadOnly(!unreadOnly())}
                    >
                      {unreadOnly() ? t("Show all mail") : t("Show unread only")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item class={menuItem} onSelect={compose}>
                      {t("New mail")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item class={menuItem} onSelect={() => void syncNow()}>
                      {t("Sync now")}
                    </DropdownMenu.Item>
                    <Show when={scheduled() > 0}>
                      <DropdownMenu.Item class={menuItem} onSelect={openScheduled}>
                        {t("Scheduled ({count})", { count: scheduled() })}
                      </DropdownMenu.Item>
                    </Show>
                    <DropdownMenu.Item
                      class={menuItem}
                      onSelect={() => setMailPlace({ ...place(), mailbox: "spam" })}
                    >
                      {t("Spam")}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu>
            )}
          </MailScheduled>
          <Show when={split()}>
            <button
              type="button"
              aria-label={t("Close split")}
              title={t("Close split")}
              onClick={closeSplit}
              class={`${iconButton} size-6`}
            >
              <X size={13} />
            </button>
          </Show>
        </span>
      </div>
      <Show when={split()}>
        <p class="flex min-w-0 items-center gap-1.5 text-meta text-muted">
          <Inbox size={12} class="shrink-0" />
          <span classList={{ "text-accent": props.focused }}>{title()}</span>
          <span class="truncate">
            · {t("{count} unread", { count: unread() })} · {t("newest first")}
          </span>
        </p>
      </Show>
    </div>
  );

  return (
    <div ref={root} class="flex h-full min-h-0">
      <section
        ref={section}
        aria-label={t("Mail")}
        onKeyDown={onKeyDown}
        style={opened() ? { width: `${listWidth()}px` } : undefined}
        class="relative flex min-w-0 flex-col"
        classList={{
          "flex-1": !opened(),
          "shrink-0 max-w-[calc(100%-18rem)] border-r border-border": opened() !== undefined,
        }}
      >
        <Show when={opened()}>
          <ResizeHandle width={listWidth()} onChange={setListWidth} {...LIST_WIDTH} />
        </Show>
        {header}
        <Show when={searching()}>
          <div class="border-b border-border px-3 py-2">
            <input
              type="search"
              aria-label={t("Search this list")}
              placeholder={t("Search sender, subject or text")}
              value={query()}
              ref={(input) => queueMicrotask(() => input.focus())}
              onInput={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  closeSearch();
                }
              }}
              class={`${field} h-7 w-full`}
            />
          </div>
        </Show>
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
              rowHeight={split() ? 70 : 72}
              measureRows
              selectedIndex={selected()}
              onSelect={(index) => setSelectedId(items()[index]?.id ?? null)}
              onOpen={(index, inNewPane) => {
                const thread = items()[index];
                if (thread) void read(thread, inNewPane);
              }}
              empty={
                <Show when={threads.state === "ready" && accounts.state === "ready"}>
                  <Show
                    when={(ready(accounts) ?? []).length > 0}
                    fallback={
                      <EmptyState
                        tint="mail"
                        title={t("No mail account connected.")}
                        action={{ label: t("Connect an account"), run: () => openApps("mail") }}
                      />
                    }
                  >
                    {/* Focusable even when empty, so the mailbox keys keep working. */}
                    <div
                      role="listbox"
                      tabIndex={0}
                      data-autofocus
                      aria-label={title()}
                      class="h-full outline-none"
                    >
                      <EmptyState
                        tint="mail"
                        title={
                          box() === "signal" || box() === "inbox"
                            ? t("Inbox zero. Nothing to process.")
                            : t("Nothing here.")
                        }
                      />
                    </div>
                  </Show>
                </Show>
              }
              footer={
                <MailLoadOlder
                  place={place()}
                  shown={ready(threads)?.length ?? 0}
                  limit={limit()}
                  onShowMore={() => setLimit(limit() + THREAD_PAGE)}
                />
              }
              renderRow={(thread) => (
                // biome-ignore lint/a11y: the listbox owns keys; a click reads like Enter does
                <div
                  data-thread-id={thread.id}
                  class="flex w-full min-w-0 items-center self-stretch"
                  onClick={(event) => !event.shiftKey && void read(thread, false)}
                >
                  <ThreadRow thread={thread} starred={isStarred(thread)} withAvatar={split()} />
                </div>
              )}
            />
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content class={menuContent} onCloseAutoFocus={afterMenu}>
              <Show
                when={menuThread()}
                fallback={
                  <>
                    <ContextMenu.Item class={menuItem} onSelect={compose}>
                      {t("New mail")}
                    </ContextMenu.Item>
                    <ContextMenu.Item class={menuItem} onSelect={() => void syncNow()}>
                      {t("Sync now")}
                    </ContextMenu.Item>
                  </>
                }
              >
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
          <aside aria-label={t("Reading")} onKeyDown={onKeyDown} class="flex min-w-0 flex-1">
            <article
              ref={reader}
              tabIndex={-1}
              aria-label={thread().subject}
              class="flex w-full flex-col overflow-y-auto outline-none"
            >
              <MailThread
                id={thread().id}
                title={thread().subject}
                place={title()}
                snoozedUntil={thread().snoozed_until}
                archived={["archive", "spam", "trash"].includes(box())}
                trashed={box() === "trash"}
                onArchive={() => {
                  if (box() !== "drafts") void archiveKey(thread());
                }}
                onTrash={() => void trash(thread())}
                onClose={() => {
                  setOpenedId(null);
                  focusList();
                }}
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

/** The split header's account: a menu to show one account's mail or every account's. */
function AccountPicker(props: {
  accounts: MailAccountView[];
  current: MailAccountView | undefined;
  onPick: (account: string | null) => void;
}): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        title={t("Show another account")}
        class="flex min-w-0 items-center gap-2 rounded-key px-1 py-0.5 hover:bg-hover"
      >
        <Show when={props.current}>
          {(account) => <Avatar name={account().name} src={account().avatar} size={20} />}
        </Show>
        <span class="truncate text-body font-semibold">
          {props.current ? props.current.name || props.current.email : t("All accounts")}
        </span>
        <Show when={props.current}>
          {(account) => (
            <span class="truncate font-mono text-mono text-muted">{account().email}</span>
          )}
        </Show>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class={menuContent}>
          <DropdownMenu.Item class={menuItem} onSelect={() => props.onPick(null)}>
            {t("All accounts")}
          </DropdownMenu.Item>
          <For each={props.accounts}>
            {(account) => (
              <DropdownMenu.Item class={menuItem} onSelect={() => props.onPick(account.id)}>
                <Avatar name={account.name} src={account.avatar} size={16} />
                <span class="truncate">{account.email}</span>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}

function ThreadRow(props: {
  thread: ThreadView;
  starred: boolean;
  withAvatar: boolean;
}): JSX.Element {
  const unread = () => props.thread.unread > 0;
  const senderName = () => props.thread.people[0] ?? props.thread.sender ?? t("Me");
  return (
    <div class="flex w-full min-w-0 items-start gap-2.5 py-2.5">
      <Show when={!props.withAvatar}>
        <Show when={unread()} fallback={<span aria-hidden="true" class="mt-4 size-1.5 shrink-0" />}>
          <span
            role="img"
            aria-label={t("Unread")}
            class="mt-4 size-1.5 shrink-0 rounded-full bg-accent"
          />
        </Show>
      </Show>
      <Avatar
        name={senderName()}
        colorKey={props.thread.sender ?? senderName()}
        src={senderPhoto(props.thread.sender)}
        size={36}
      />
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <div class="flex min-w-0 items-center gap-1.5">
          <span class="truncate" classList={{ "font-semibold": unread() }}>
            {props.thread.people.join(", ") || t("Me")}
          </span>
          <Show when={props.starred}>
            <Star
              size={12}
              role="img"
              aria-label={t("Star")}
              class="shrink-0 fill-current text-warning"
            />
          </Show>
          <span
            class="ml-auto shrink-0 pl-2 font-mono text-mono"
            classList={{
              "text-accent": unread(),
              "text-muted": !unread(),
            }}
          >
            {props.thread.snoozed_until
              ? formatWhen(props.thread.snoozed_until)
              : chatTime(new Date(props.thread.last_at))}
          </span>
        </div>
        <span class="truncate" classList={{ "font-semibold": unread() }}>
          {props.thread.subject}
        </span>
        <div class="flex min-w-0 items-start gap-2">
          <span
            class="min-w-0 flex-1 text-meta text-muted"
            classList={{ "line-clamp-2": !props.withAvatar, truncate: props.withAvatar }}
          >
            {props.thread.snippet}
          </span>
          <Show when={!props.withAvatar}>
            <Labels labels={props.thread.labels} />
          </Show>
          <Show when={props.thread.has_attachments}>
            <Paperclip
              size={13}
              role="img"
              aria-label={t("Has attachments")}
              class="mt-0.5 shrink-0 text-muted"
            />
          </Show>
        </div>
        <Show when={props.withAvatar && props.thread.labels.length > 0}>
          <div class="flex min-w-0 gap-1 pt-0.5">
            <Labels labels={props.thread.labels} />
          </div>
        </Show>
      </div>
    </div>
  );
}

function Labels(props: { labels: string[] }): JSX.Element {
  return (
    <For each={props.labels.slice(0, 2)}>
      {(label) => (
        <Chip small color={avatarColor(label)}>
          {label}
        </Chip>
      )}
    </For>
  );
}
