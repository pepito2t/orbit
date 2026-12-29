import { ContextMenu } from "@kobalte/core/context-menu";
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Archive from "lucide-solid/icons/archive";
import Clock from "lucide-solid/icons/clock";
import Ellipsis from "lucide-solid/icons/ellipsis";
import FolderInput from "lucide-solid/icons/folder-input";
import Inbox from "lucide-solid/icons/inbox";
import Mail from "lucide-solid/icons/mail";
import MailOpen from "lucide-solid/icons/mail-open";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import Paperclip from "lucide-solid/icons/paperclip";
import Search from "lucide-solid/icons/search";
import ShieldAlert from "lucide-solid/icons/shield-exclamation-point";
import Star from "lucide-solid/icons/star";
import Trash from "lucide-solid/icons/trash";
import X from "lucide-solid/icons/x";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  commands,
  type MailAccountView,
  type Mailbox,
  type MailTarget,
  type ThreadView,
} from "../bindings";
import { t } from "../i18n";
import { IS_MAC, isEditable } from "../keymap/keymap";
import { Avatar, avatarColor } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { DETAIL_WIDTH } from "../ui/DetailPane";
import { EmptyState } from "../ui/Feedback";
import { checkbox, iconButton, menuContent, menuItem } from "../ui/inputs";
import { List } from "../ui/List";
import { type ColumnWidthRange, createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { openApps } from "./AppsSettings";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { closeFocused, focusPane } from "./layout";
import { reopenDraft } from "./MailCompose";
import { MailLoadOlder, THREAD_PAGE } from "./MailLoadOlder";
import { MailMoveDialog } from "./MailMoveDialog";
import { MailScheduled } from "./MailScheduled";
import { MailSearchBar, MailSearchEnd } from "./MailSearchBar";
import { forwardThread, MailThread, replyToThread, threadToCard } from "./MailThread";
import {
  collapsedRows,
  composeFromDraft,
  composeNew,
  folderLabel,
  lastSnooze,
  loadThreads,
  MAILBOX_LABELS,
  type MailPlace,
  mailEntries,
  placeKey,
  placeOfPane,
  placeOfThread,
  placeTarget,
  SIDEBAR_BOXES,
  searchThreads,
  setComposing,
  setPlaceOfPane,
  setSidebarFocusWanted,
  setSnoozing,
  unreadIn,
} from "./mail";
import { type MailKeyHandlers, type MailKeyId, provideMailKeys } from "./mail-keys";
import { createServerSearch, isBlankSearch, SEARCH_DELAY_MS } from "./mail-search";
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

/** `id` names the mail key that runs it too. */
interface ThreadAction {
  id: MailKeyId;
  label: string;
  run: () => void;
}

/** The selection bar's buttons, in order; each shows when its action applies here. */
const BULK_ICONS: [MailKeyId, typeof Archive][] = [
  ["archive", Archive],
  ["trash", Trash],
  ["markRead", MailOpen],
  ["markUnread", Mail],
  ["star", Star],
  ["snooze", Clock],
  ["move", FolderInput],
  ["spam", ShieldAlert],
];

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
  const [searching, setSearching] = createSignal(false);
  const [query, setQuery] = createSignal("");
  /** The text searched, once typing pauses; empty while the list shows its mailbox. */
  const [searched, setSearched] = createSignal("");
  createEffect(() => {
    const typed = query();
    const timer = setTimeout(() => setSearched(isBlankSearch(typed) ? "" : typed), SEARCH_DELAY_MS);
    onCleanup(() => clearTimeout(timer));
  });
  const inResults = () => searched() !== "";
  const server = createServerSearch(searched);
  const stopSearch = () => {
    setSearching(false);
    setQuery("");
    setSearched("");
  };
  createEffect(on(createMemo(mailPlace), stopSearch, { defer: true }));
  /** Results come from every folder: each acts from its own place, not from the mailbox shown. */
  const placeOf = (thread: ThreadView): MailPlace =>
    inResults() ? placeOfThread(thread, ready(folders) ?? []) : place();
  /** The box these threads are in; "folder" when they are in several. */
  const boxOf = (threads: readonly ThreadView[]): Mailbox => {
    if (!inResults()) return box();
    const boxes = new Set(threads.map((thread) => placeOf(thread).mailbox));
    return boxes.size === 1 ? ([...boxes][0] ?? "folder") : "folder";
  };
  const placeTitle = (current: MailPlace) => {
    if (current.mailbox === "folder") {
      const own = (ready(folders) ?? []).filter((entry) => entry.account_id === current.account);
      const folder = own.find((entry) => entry.name === current.folder);
      return folder ? folderLabel(folder, own) : (current.folder ?? "");
    }
    const key = placeKey(current);
    return t(
      entries().find((entry) => entry.key === key)?.label ?? MAILBOX_LABELS[current.mailbox],
    );
  };
  const title = () => (inResults() ? t("Search results") : placeTitle(place()));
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
  // A memo, so that fresh data (which re-reads the place) is not taken for another list.
  const listKey = createMemo(() => (inResults() ? `search:${searched()}` : placeKey(place())));
  createEffect(on(listKey, () => setLimit(THREAD_PAGE), { defer: true }));
  const [threads, { refetch: refetchThreads }] = createResource(
    () => {
      const search = searched();
      const version = dataVersion();
      if (search) {
        return { search, also: server.state().threads, limit: limit(), version };
      }
      const current = place();
      // A folder belongs to one account: wait until the accounts say which.
      if (current.mailbox === "folder" && !current.account) return false;
      return { ...current, search: null, version, limit: limit() };
    },
    (source) =>
      source.search === null
        ? loadThreads(source.mailbox, source.account, source.folder ?? null, source.limit)
        : searchThreads(source.search, source.also, source.limit),
  );
  // Fresh data says where each conversation is now: rows hidden ahead of it come back if they stayed.
  createEffect(() => {
    if (threads.state === "ready") setHidden(new Set<string>());
  });
  /** The thread shown in full in the reading pane; selecting another one only previews it. */
  const [openedId, setOpenedId] = createSignal<string | null>(null);
  const [unreadOnly, setUnreadOnly] = createSignal(false);
  const items = createMemo(() =>
    (ready(threads) ?? []).filter(
      (thread) =>
        !hidden().has(thread.id) &&
        // Opening a thread reads it: the one being read stays listed, or the reader would close.
        (!unreadOnly() || thread.unread > 0 || thread.id === openedId()),
    ),
  );
  const selected = createMemo(() => {
    const index = items().findIndex((thread) => thread.id === selectedId());
    return index === -1 ? 0 : index;
  });
  const current = () => items()[selected()];

  /** Ticked threads, for the actions that take several at once. */
  const [chosenIds, setChosenIds] = createSignal<ReadonlySet<string>>(new Set());
  const chosen = createMemo(() => items().filter((thread) => chosenIds().has(thread.id)));
  /** Where a Shift+click range starts: the thread ticked last. */
  let anchor: string | null = null;
  const clearChosen = () => {
    setChosenIds(new Set<string>());
    anchor = null;
  };
  const toggleChosen = (thread: ThreadView) => {
    const next = new Set(chosenIds());
    if (!next.delete(thread.id)) next.add(thread.id);
    setChosenIds(next);
    anchor = thread.id;
  };
  const chooseRange = (thread: ThreadView) => {
    const list = items();
    const from = list.findIndex((entry) => entry.id === anchor);
    const to = list.findIndex((entry) => entry.id === thread.id);
    if (from === -1 || to === -1) {
      toggleChosen(thread);
      return;
    }
    const next = new Set(chosenIds());
    for (const entry of list.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(entry.id);
    setChosenIds(next);
  };
  const chooseAll = () => setChosenIds(new Set(items().map((thread) => thread.id)));
  createEffect(on(listKey, clearChosen, { defer: true }));
  const [listWidth, setListWidth] = createColumnWidth("list-mail", LIST_WIDTH);
  const opened = () => items().find((entry) => entry.id === openedId());
  let section: HTMLElement | undefined;
  let root: HTMLDivElement | undefined;
  let reader: HTMLElement | undefined;
  const focusList = () => section?.querySelector<HTMLElement>("[role='listbox']")?.focus();

  /** A draft opens in the composer, to finish and send; false when the thread holds none. */
  const editDraft = async (thread: ThreadView): Promise<boolean> => {
    try {
      const local = await commands.mailDraft(thread.id);
      const reopened = local === null ? null : reopenDraft(local, thread.id);
      if (reopened) {
        setComposing(reopened);
        return true;
      }
      const draft = [...(await commands.mailThread(thread.id))].reverse().find((m) => m.draft);
      if (!draft) return false;
      setComposing(composeFromDraft(draft));
    } catch (failure) {
      console.error("mail_thread failed", failure);
      showToast(t("Couldn't open this draft."), "error");
    }
    return true;
  };

  const read = async (thread: ThreadView, inNewPane: boolean) => {
    if (boxOf([thread]) === "drafts" && !inNewPane && (await editDraft(thread))) return;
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

  const hide = (threads: readonly ThreadView[], value: boolean) => {
    const next = new Set(hidden());
    for (const thread of threads) {
      if (value) next.add(thread.id);
      else next.delete(thread.id);
    }
    setHidden(next);
  };

  // A thread may be the opened one, not the selected one: the selection moves only off itself.
  const moveAway = (threads: readonly ThreadView[]) => {
    const gone = new Set(threads.map((thread) => thread.id));
    if (gone.has(current()?.id ?? "")) {
      const list = items();
      const stays = (thread: ThreadView) => !gone.has(thread.id);
      const next =
        list.slice(selected() + 1).find(stays) ?? list.slice(0, selected()).reverse().find(stays);
      setSelectedId(next?.id ?? null);
      // Sorting from the reader goes straight to the next thread.
      if (threads.length === 1 && gone.has(openedId() ?? "")) setOpenedId(next?.id ?? null);
    }
    setChosenIds(new Set([...chosenIds()].filter((id) => !gone.has(id))));
    hide(threads, true);
  };

  createEffect(
    on(
      lastSnooze,
      (snooze) => {
        if (!snooze || inResults()) return;
        // Only the inbox hides snoozed threads; "Snoozed" loses those that come back.
        const leaves = snooze.until
          ? ["inbox", "signal", "noise"].includes(box())
          : box() === "snoozed";
        if (leaves) moveAway(items().filter((thread) => snooze.ids.includes(thread.id)));
      },
      { defer: true },
    ),
  );

  /** Runs `act` on every thread at once; those it fails on come back, with one error shown. */
  const each = async (
    threads: readonly ThreadView[],
    act: (thread: ThreadView) => Promise<unknown>,
    failed: string,
  ): Promise<ThreadView[]> => {
    const results = await Promise.allSettled(threads.map(act));
    const done = threads.filter((_, at) => results[at]?.status === "fulfilled");
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure) {
      console.error("a mail action failed", failure.reason);
      hide(
        threads.filter((thread) => !done.includes(thread)),
        false,
      );
      showToast(errorMessage(failure.reason, failed), "error");
    }
    if (done.length > 0) notifyDataChanged();
    return done;
  };

  /** The undo label: one thread's, or how many moved. */
  const counted =
    (one: string, many: (count: number) => string) =>
    (done: readonly ThreadView[]): string =>
      done.length === 1 ? one : many(done.length);
  const ARCHIVED = () =>
    counted(t("Thread archived"), (count) => t("{count} threads archived", { count }));
  const BACK_IN_INBOX = () =>
    counted(t("Thread moved back to the inbox"), (count) =>
      t("{count} threads moved back to the inbox", { count }),
    );

  const archive = async (threads: readonly ThreadView[]) => {
    const archived = boxOf(threads) !== "archive";
    moveAway(threads);
    const done = await each(
      threads,
      (thread) => commands.archiveMailThread(thread.id, archived),
      t("Couldn't archive; nothing changed."),
    );
    if (done.length === 0) return;
    pushUndo({
      label: (archived ? ARCHIVED() : BACK_IN_INBOX())(done),
      undo: async () => {
        await Promise.all(done.map((thread) => commands.archiveMailThread(thread.id, !archived)));
        hide(done, false);
        notifyDataChanged();
      },
    });
  };

  const [starOverride, setStarOverride] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const isStarred = (thread: ThreadView) => starOverride().get(thread.id) ?? thread.starred;
  // Fresh data from the store (a star changed on the phone) replaces local guesses.
  createEffect(() => {
    if (threads.state === "ready") setStarOverride(new Map());
  });

  const overrideStars = (threads: readonly ThreadView[], starred: boolean) => {
    const next = new Map(starOverride());
    for (const thread of threads) next.set(thread.id, starred);
    setStarOverride(next);
  };

  /** Stars them all, or, when they all are already, removes their stars. */
  const toggleStar = async (threads: readonly ThreadView[]) => {
    const starred = !threads.every(isStarred);
    overrideStars(threads, starred);
    const done = await each(
      threads,
      (thread) => commands.starMailThread(thread.id, starred),
      t("Couldn't change the star."),
    );
    overrideStars(
      threads.filter((thread) => !done.includes(thread)),
      !starred,
    );
  };

  const setRead = (threads: readonly ThreadView[], seen: boolean) =>
    each(
      threads,
      (thread) => commands.setMailThreadSeen(thread.id, seen),
      t("Couldn't change the read state."),
    );

  /** Marks them read when one is unread, else unread. */
  const toggleRead = (threads: readonly ThreadView[]) =>
    setRead(
      threads,
      threads.some((thread) => thread.unread > 0),
    );

  /** Takes the threads out of this list at once; undo moves them from `to` back where they were. */
  const moveOut = async (
    threads: readonly ThreadView[],
    run: (thread: ThreadView) => Promise<null>,
    to: MailTarget,
    label: (done: readonly ThreadView[]) => string,
    failed: string,
  ) => {
    const origins = new Map(threads.map((thread) => [thread.id, placeTarget(placeOf(thread))]));
    moveAway(threads);
    const done = await each(threads, run, failed);
    if (done.length === 0) return;
    pushUndo({
      label: label(done),
      undo: async () => {
        try {
          await Promise.all(
            done.map((thread) =>
              commands.moveMailThread(thread.id, to, origins.get(thread.id) ?? { role: "inbox" }),
            ),
          );
          hide(done, false);
          notifyDataChanged();
        } catch (failure) {
          showToast(errorMessage(failure, t("Couldn't undo.")), "error");
        }
      },
    });
  };

  const moveTo = (
    threads: readonly ThreadView[],
    to: MailTarget,
    label: (done: readonly ThreadView[]) => string,
  ) => {
    // Starred gathers threads from every folder: they move from wherever they are.
    const everywhere = boxOf(threads) === "starred";
    const origins = new Map(
      threads.map((thread) => [thread.id, everywhere ? null : placeTarget(placeOf(thread))]),
    );
    return moveOut(
      threads,
      (thread) => commands.moveMailThread(thread.id, origins.get(thread.id) ?? null, to),
      to,
      label,
      t("Couldn't move; nothing changed."),
    );
  };

  const trash = (threads: readonly ThreadView[]) =>
    moveOut(
      threads,
      (thread) => commands.trashMailThread(thread.id),
      { role: "trash" },
      counted(t("Thread moved to trash"), (count) =>
        t("{count} threads moved to trash", { count }),
      ),
      t("Couldn't delete; nothing changed."),
    );

  /** `e`: archive from the inbox and folders, back to the inbox from Archive, Spam and Trash. */
  const archiveKey = async (threads: readonly ThreadView[]): Promise<void> => {
    const mailbox = boxOf(threads);
    if (mailbox === "folder" || mailbox === "sent") {
      await moveTo(threads, { role: "archive" }, ARCHIVED());
    } else if (mailbox === "spam" || mailbox === "trash") {
      await moveTo(threads, { role: "inbox" }, BACK_IN_INBOX());
    } else if (mailbox !== "drafts") {
      await archive(threads);
    }
  };

  const spamKey = (threads: readonly ThreadView[]) =>
    boxOf(threads) === "spam"
      ? moveTo(
          threads,
          { role: "inbox" },
          counted(t("Not spam: back to the inbox"), (count) =>
            t("{count} threads back in the inbox: not spam", { count }),
          ),
        )
      : moveTo(
          threads,
          { role: "spam" },
          counted(t("Marked as spam"), (count) => t("{count} threads marked as spam", { count })),
        );

  const [moving, setMoving] = createSignal<readonly ThreadView[]>([]);

  /**
   * One table for the keys, the right-click menu and the selection bar, so all offer the same
   * actions. Reply and the Trello card take one thread only.
   */
  const threadActions = (threads: readonly ThreadView[]): ThreadAction[][] => {
    const mailbox = boxOf(threads);
    const only = threads.length === 1 ? threads[0] : undefined;
    const archive: ThreadAction[] =
      mailbox === "drafts"
        ? []
        : [
            {
              id: "archive",
              label: ["archive", "spam", "trash"].includes(mailbox)
                ? t("Move back to inbox")
                : t("Archive"),
              run: () => void archiveKey(threads),
            },
          ];
    // Already in the trash: nothing more to delete.
    const remove: ThreadAction[] =
      mailbox === "trash"
        ? []
        : [{ id: "trash", label: t("Trash"), run: () => void trash(threads) }];
    const groups: ThreadAction[][] = [
      only
        ? [
            { id: "reply", label: t("Reply"), run: () => void replyToThread(only.id, false) },
            { id: "replyAll", label: t("Reply all"), run: () => void replyToThread(only.id, true) },
            { id: "forward", label: t("Forward (mail)"), run: () => void forwardThread(only.id) },
          ]
        : [],
      [
        ...archive,
        ...remove,
        {
          id: "star",
          label: threads.every(isStarred) ? t("Remove star") : t("Star"),
          run: () => void toggleStar(threads),
        },
        {
          id: "toggleRead",
          label: threads.some((thread) => thread.unread > 0)
            ? t("Mark as read")
            : t("Mark as unread"),
          run: () => void toggleRead(threads),
        },
      ],
      [
        ...(mailbox === "drafts"
          ? []
          : [{ id: "snooze" as const, label: t("Snooze…"), run: () => setSnoozing(threads) }]),
        { id: "move", label: t("Move to…"), run: () => setMoving(threads) },
        {
          id: "spam",
          label: mailbox === "spam" ? t("Not spam") : t("Mark as spam"),
          run: () => void spamKey(threads),
        },
      ],
      only
        ? [{ id: "card", label: t("Create Trello card"), run: () => void threadToCard(only.id) }]
        : [],
    ];
    return groups.filter((group) => group.length > 0);
  };

  const compose = () => composeNew(activeAccount() ?? undefined);

  let searchInput: HTMLInputElement | undefined;
  const openSearch = () => {
    if (searching()) searchInput?.focus();
    else setSearching(true);
  };

  /** What the keys act on: in the list, the ticked threads, else the selected one. */
  const keyHandlers = (): MailKeyHandlers => {
    const inReader = reader?.contains(document.activeElement) === true;
    const thread = inReader ? opened() : current();
    const threads = !inReader && chosen().length > 0 ? chosen() : thread ? [thread] : [];
    const handlers: MailKeyHandlers = {
      newMail: compose,
      search: openSearch,
      sidebar: focusSidebar,
      nextBox: () => cycleMailbox(1),
      previousBox: () => cycleMailbox(-1),
    };
    // ⌘A keeps selecting text in a field or in the open mail.
    if (!inReader && !isEditable(document.activeElement)) handlers.selectAll = chooseAll;
    SIDEBAR_BOXES.forEach((mailbox, at) => {
      handlers[`box${at + 1}`] = () => setMailPlace({ account: null, mailbox });
    });
    if (inReader) {
      const step = (by: number) => () => {
        const next = items()[selected() + by];
        if (next) void read(next, false);
      };
      handlers.next = step(1);
      handlers.previous = step(-1);
    }
    if (thread) handlers.select = () => toggleChosen(thread);
    if (threads.length > 0) {
      for (const action of threadActions(threads).flat()) handlers[action.id] = action.run;
      handlers.markRead = () => void setRead(threads, true);
      handlers.markUnread = () => void setRead(threads, false);
    }
    return handlers;
  };
  provideMailKeys({
    contains: (element) => root?.contains(element) === true,
    inFocusedPane: () => props.focused,
    handlers: keyHandlers,
  });

  /** Esc clears the ticked threads first, then closes the reader. */
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || isEditable(event.target)) return;
    if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    // Keys from a dialog or menu bubble here through their portal: only ours count.
    if (!(event.target instanceof Node) || !root?.contains(event.target)) return;
    if (chosen().length > 0) {
      clearChosen();
    } else if (openedId()) {
      setOpenedId(null);
      focusList();
    } else if (searching()) {
      closeSearch();
    } else {
      return;
    }
    event.preventDefault();
  };

  /** ⌘/Ctrl+click ticks a thread, Shift+click ticks a range once one is ticked; a plain click
   * reads. Shift+click with nothing ticked keeps opening the thread in another split. */
  const onRowClick = (event: MouseEvent, thread: ThreadView) => {
    if (IS_MAC ? event.metaKey : event.ctrlKey) {
      event.stopPropagation();
      toggleChosen(thread);
    } else if (event.shiftKey && chosen().length > 0) {
      event.stopPropagation();
      chooseRange(thread);
    } else if (!event.shiftKey) {
      void read(thread, false);
    }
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
    stopSearch();
    focusList();
  };
  const closeSplit = () =>
    updateLayout((current) => closeFocused(focusPane(current, props.paneIndex)));
  const scopeTo = (account: string | null) => {
    const mailbox = box() === "folder" ? "inbox" : box();
    setMailPlace({ account, mailbox });
  };

  const bulkActions = () => {
    const threads = chosen();
    const byId = new Map(
      threadActions(threads)
        .flat()
        .map((action) => [action.id, action]),
    );
    byId.set("markRead", {
      id: "markRead",
      label: t("Mark as read"),
      run: () => void setRead(threads, true),
    });
    byId.set("markUnread", {
      id: "markUnread",
      label: t("Mark as unread"),
      run: () => void setRead(threads, false),
    });
    return BULK_ICONS.flatMap(([id, icon]) => {
      const action = byId.get(id);
      return action ? [{ ...action, icon }] : [];
    });
  };

  const selectionBar = (
    <div
      role="toolbar"
      aria-label={t("Selected threads")}
      class="flex shrink-0 items-center gap-2 border-b border-border px-3"
      classList={{ "h-11": !split(), "h-14": split() }}
    >
      <input
        type="checkbox"
        class={checkbox}
        aria-label={t("Select all")}
        title={t("Select all")}
        tabIndex={-1}
        checked={chosen().length === items().length}
        ref={(input) =>
          createEffect(() => {
            input.indeterminate = chosen().length < items().length;
          })
        }
        onMouseDown={(event) => event.preventDefault()}
        onChange={(event) => (event.currentTarget.checked ? chooseAll() : clearChosen())}
      />
      <span class="truncate text-body font-semibold tabular-nums">
        {t("{count} selected", { count: chosen().length })}
      </span>
      <span class="ml-auto flex shrink-0 items-center gap-0.5">
        <For each={bulkActions()}>
          {(action) => (
            <button
              type="button"
              aria-label={action.label}
              title={action.label}
              onClick={action.run}
              class={`${iconButton} size-6`}
            >
              <Dynamic component={action.icon} size={13} />
            </button>
          )}
        </For>
        <button
          type="button"
          aria-label={t("Clear the selection")}
          title={t("Clear the selection")}
          onClick={() => {
            clearChosen();
            focusList();
          }}
          class={`${iconButton} size-6`}
        >
          <X size={13} />
        </button>
      </span>
    </div>
  );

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
        <Show when={items().length > 0}>
          <input
            type="checkbox"
            class={checkbox}
            aria-label={t("Select all")}
            title={t("Select all")}
            tabIndex={-1}
            checked={false}
            onMouseDown={(event) => event.preventDefault()}
            onChange={chooseAll}
          />
        </Show>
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
            aria-label={t("Search mail")}
            title={t("Search mail")}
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
                    <DropdownMenu.Item class={menuItem} onSelect={chooseAll}>
                      {t("Select all")}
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

  const resultsEnd = () => (
    <MailSearchEnd
      server={server}
      storedMore={(ready(threads)?.length ?? 0) >= limit()}
      onShowMore={() => setLimit(limit() + THREAD_PAGE)}
    />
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
        <Show when={chosen().length > 0} fallback={header}>
          {selectionBar}
        </Show>
        <Show when={searching()}>
          <MailSearchBar
            query={query()}
            onQuery={setQuery}
            onClose={closeSearch}
            folders={ready(folders) ?? []}
            accounts={mailAccounts()}
            ref={(input) => {
              searchInput = input;
            }}
          />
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
                      class="flex h-full flex-col justify-center outline-none"
                    >
                      <EmptyState
                        tint="mail"
                        class={inResults() ? "h-auto!" : ""}
                        title={
                          inResults()
                            ? t("No mail matches.")
                            : box() === "signal" || box() === "inbox"
                              ? t("Inbox zero. Nothing to process.")
                              : t("Nothing here.")
                        }
                      />
                      <Show when={inResults()}>{resultsEnd()}</Show>
                    </div>
                  </Show>
                </Show>
              }
              footer={
                <Show
                  when={inResults()}
                  fallback={
                    <MailLoadOlder
                      place={place()}
                      shown={ready(threads)?.length ?? 0}
                      limit={limit()}
                      onShowMore={() => setLimit(limit() + THREAD_PAGE)}
                    />
                  }
                >
                  {resultsEnd()}
                </Show>
              }
              renderRow={(thread) => (
                // biome-ignore lint/a11y: the listbox owns keys; a click reads like Enter does
                <div
                  data-thread-id={thread.id}
                  class="group/thread flex w-full min-w-0 items-center self-stretch"
                  onClick={(event) => onRowClick(event, thread)}
                >
                  <ThreadRow
                    thread={thread}
                    starred={isStarred(thread)}
                    withAvatar={split()}
                    chosen={chosenIds().has(thread.id)}
                    choosing={chosen().length > 0}
                    onChoose={(event) => {
                      event.stopPropagation();
                      if (event.shiftKey) chooseRange(thread);
                      else toggleChosen(thread);
                      focusList();
                    }}
                  />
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
                    <For each={threadActions([thread()])}>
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
                place={placeTitle(placeOf(thread()))}
                snoozedUntil={thread().snoozed_until}
                archived={["archive", "spam", "trash"].includes(boxOf([thread()]))}
                trashed={boxOf([thread()]) === "trash"}
                onArchive={() => {
                  if (boxOf([thread()]) !== "drafts") void archiveKey([thread()]);
                }}
                onTrash={() => void trash([thread()])}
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
        threads={moving()}
        folders={ready(folders) ?? []}
        placeOf={placeOf}
        onClose={() => setMoving([])}
        onMove={(threads, target, folder) =>
          void moveTo(
            threads,
            target,
            counted(t("Moved to {folder}", { folder }), (count) =>
              t("{count} threads moved to {folder}", { count, folder }),
            ),
          )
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
  /** Ticked for the selection bar's actions. */
  chosen: boolean;
  /** Some thread is ticked: every row shows its box. */
  choosing: boolean;
  onChoose: (event: MouseEvent) => void;
}): JSX.Element {
  const boxShown = () => props.chosen || props.choosing;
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
      {/* The avatar's place holds the tick box, on hover or while threads are ticked. */}
      <span class="relative flex size-9 shrink-0 items-center justify-center">
        <span class={boxShown() ? "invisible" : "group-hover/thread:invisible"}>
          <Avatar
            name={senderName()}
            colorKey={props.thread.sender ?? senderName()}
            src={senderPhoto(props.thread.sender)}
            size={36}
          />
        </span>
        <input
          type="checkbox"
          class={`${checkbox} absolute ${boxShown() ? "" : "invisible group-hover/thread:visible"}`}
          aria-label={t("Select")}
          title={t("Select")}
          tabIndex={-1}
          checked={props.chosen}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => props.onChoose(event)}
        />
      </span>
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
