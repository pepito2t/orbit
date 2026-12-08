import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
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
import {
  commands,
  type Mailbox,
  type MailCategory,
  type MailTarget,
  type ThreadView,
} from "../bindings";
import { t } from "../i18n";
import { formatBinding } from "../keymap/keymap";
import { Avatar } from "../ui/Avatar";
import { KeyHints, KeyPill } from "../ui/KeyHints";
import { List } from "../ui/List";
import { openApps } from "./AppsSettings";
import { reportSelection } from "./agents";
import { dataVersion, loadState, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { MailMoveDialog } from "./MailMoveDialog";
import { MailThread } from "./MailThread";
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
} from "./mail";
import {
  focusPaneIfIdle,
  openBlock,
  pushUndo,
  setSidebarOpen,
  showToast,
  sidebarOpen,
} from "./state";
import { relativeTime, timeGroup } from "./time-groups";

/** Keys of the mail list; listed in the help screen. */
export const MAIL_KEYS = [
  {
    keys: ["1", "2", "3"],
    get title() {
      return t("Important / Other / Archived, every account");
    },
  },
  {
    keys: ["b"],
    get title() {
      return t("Mailboxes and folders (← / → fold)");
    },
  },
  {
    keys: ["e"],
    get title() {
      return t("Archive (back to the inbox from Spam and Trash)");
    },
  },
  {
    keys: ["v"],
    get title() {
      return t("Move to a folder…");
    },
  },
  {
    keys: ["!"],
    get title() {
      return t("Spam / not spam");
    },
  },
  {
    keys: ["u"],
    get title() {
      return t("Mark read / unread");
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
      return t("Next / previous mailbox");
    },
  },
];

const NUMBER_KEYS: Record<string, Mailbox> = { "1": "signal", "2": "noise", "3": "archive" };

const iconButton =
  "flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text";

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
    if (inNewPane || !aside || getComputedStyle(aside).display === "none") {
      openBlock(thread.id, inNewPane, props.paneIndex);
      return;
    }
    setSelectedId(thread.id);
    setOpenedId(thread.id);
    queueMicrotask(() => reader?.focus());
  };

  /** The read thread left the box: select its neighbour, as archiving from the list does. */
  // The list may be reloading when the reader closes: the focus waits for it.
  const [listFocusWanted, setListFocusWanted] = createSignal(false);
  createEffect(() => {
    if (!listFocusWanted() || threads.state !== "ready") return;
    setListFocusWanted(false);
    queueMicrotask(focusList);
  });

  /** The list already moved its selection on: only the reader closes. */
  const closeReader = () => {
    setOpenedId(null);
    setListFocusWanted(true);
  };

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
    // Already in the trash: nothing more to delete.
    const movable = thread && box() !== "trash" ? thread : undefined;
    const numbered = NUMBER_KEYS[event.key];
    if (numbered) {
      setMailPlace({ account: null, mailbox: numbered });
    } else if (event.key === "b") {
      focusSidebar();
    } else if (event.key === "e" && thread) {
      void archiveKey(thread);
    } else if (event.key === "v" && thread) {
      setMoving(thread);
    } else if (event.key === "!" && thread) {
      void spamKey(thread);
    } else if (event.key === "u" && thread) {
      void toggleRead(thread);
    } else if (event.key === "m" && thread) {
      void refile(thread);
    } else if (event.key === "s" && thread) {
      void toggleStar(thread);
    } else if ((event.key === "#" || event.key === "Backspace") && movable) {
      void trash(movable);
    } else if (event.key === "c") {
      setComposing({
        accountId: activeAccount() ?? undefined,
        to: "",
        cc: "",
        subject: "",
        replyTo: null,
      });
    } else if (event.key === "]" || event.key === "[") {
      cycleMailbox(event.key === "]" ? 1 : -1);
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
        class="group/hints relative flex min-w-0 flex-1 flex-col border-r border-border @3xl:max-w-lg"
      >
        <div class="flex h-10 items-center gap-2 border-b border-border px-3">
          <Show when={!sidebarOpen()}>
            <button
              type="button"
              aria-label={t("Show the sidebar")}
              title={`${t("Show the sidebar")} (${formatBinding("mod+b")[0]?.join("")})`}
              onClick={focusSidebar}
              class={iconButton}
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
            class={`ml-auto shrink-0 ${iconButton}`}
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
                class="w-full min-w-0"
                onClick={(event) => !event.shiftKey && void read(thread, false)}
              >
                <ThreadRow thread={thread} starred={isStarred(thread)} />
              </div>
            )}
          />
        </div>
        <Show when={items().length > 0}>
          <KeyHints
            hints={[
              { keys: ["e"], label: t("archive") },
              { keys: ["s"], label: t("star") },
              { keys: ["#"], label: t("trash") },
              { keys: ["v"], label: t("move to") },
              { keys: ["!"], label: box() === "spam" ? t("not spam") : t("spam") },
              { keys: ["u"], label: t("read / unread") },
              { keys: ["m"], label: t("move") },
              { keys: ["c"], label: t("compose") },
              { keys: ["b"], label: t("mailboxes") },
            ]}
          />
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
                <MailThread
                  id={thread().id}
                  archived={["archive", "spam", "trash"].includes(box())}
                  trashed={box() === "trash"}
                  onGone={leaveReader}
                  onArchive={() => {
                    if (box() !== "drafts") void archiveKey(thread()).then(closeReader);
                  }}
                  onTrash={() => void trash(thread()).then(closeReader)}
                />
                <p class="flex items-center gap-1.5 text-xs text-muted">
                  <KeyPill keys={["escape"]} label={t("Back to list")} />
                </p>
              </article>
            </Show>
          )}
        </Show>
      </aside>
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
    <div class="group/hints relative flex w-full flex-col gap-4 p-8">
      <div class="text-xs text-muted">{props.thread.account_email}</div>
      <h2 class="text-xl font-semibold tracking-tight">{props.thread.subject}</h2>
      <p class="text-sm text-muted">{props.thread.people.join(", ") || t("Me")}</p>
      <p class="line-clamp-6 leading-relaxed">{props.thread.snippet}</p>
      <KeyHints
        hints={[
          { keys: ["enter"], label: t("read") },
          { keys: ["shift+enter"], label: t("In a new split") },
        ]}
      />
    </div>
  );
}
