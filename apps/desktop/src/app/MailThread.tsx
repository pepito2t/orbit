import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Archive from "lucide-solid/icons/archive";
import ChevronDown from "lucide-solid/icons/chevron-down";
import Clock from "lucide-solid/icons/clock";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Inbox from "lucide-solid/icons/inbox";
import Reply from "lucide-solid/icons/reply";
import Star from "lucide-solid/icons/star";
import Trash from "lucide-solid/icons/trash";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { Portal } from "solid-js/web";
import { type AddressView, commands, type MailView } from "../bindings";
import { intlLocale, t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { card, iconButton, menuContent, menuItem } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { back } from "./layout";
import { linkify } from "./linkify";
import { MailAttachment } from "./MailAttachment";
import { MailHtml } from "./MailHtml";
import { focusInlineReply, MailInlineReply } from "./MailInlineReply";
import { MailInvite } from "./MailInvite";
import { QuoteToggle } from "./MailQuoteToggle";
import { type EditedRule, MailRuleDialog, ruleFromThread } from "./MailRules";
import { MailUnsubscribe } from "./MailUnsubscribe";
import {
  formatAddress,
  forwardOf,
  forwardTarget,
  myAddresses,
  openMailLink,
  personName,
  replyTarget,
  replyTo,
  setComposing,
  setSnoozing,
  threadMessages,
} from "./mail";
import { provideMailKeys } from "./mail-keys";
import { splitQuotedText } from "./mail-quote";
import { chatTime } from "./messaging";
import { senderPhoto } from "./sender-photos";
import { activeRoute, pushUndo, showError, showToast, updateLayout } from "./state";
import { createCard } from "./trello";

/** Replies to the thread's last received message, or its last one: in its reply box when the
 * thread is open, else in the composer. */
export async function replyToThread(id: string, all: boolean): Promise<void> {
  if (focusInlineReply(id, all)) return;
  try {
    const [messages, accounts] = await Promise.all([
      commands.mailThread(id),
      commands.mailAccounts(),
    ]);
    const message = replyTarget(messages);
    if (message) setComposing(replyTo(message, all, myAddresses(accounts, messages)));
  } catch (failure) {
    console.error("replying to a mail thread failed", failure);
    showToast(t("Couldn't read this thread."), "error");
  }
}

/** Forwards the thread's last message, its files included. */
export async function forwardThread(id: string): Promise<void> {
  try {
    const message = forwardTarget(await commands.mailThread(id));
    if (message) setComposing(forwardOf(message));
  } catch (failure) {
    console.error("forwarding a mail thread failed", failure);
    showToast(t("Couldn't read this thread."), "error");
  }
}

/** A Trello card in the default list, its description linking back to the conversation. */
export async function threadToCard(id: string): Promise<void> {
  try {
    const thread = await commands.getBlock(id);
    if (!thread) return;
    await createCard(thread.title, `[${thread.title}](orbit://block/${id})`);
  } catch (failure) {
    showError(failure, t("Couldn't read this thread."));
  }
}

/** From this many messages on, the older ones a reader has seen start closed. */
const LONG_THREAD = 4;

/** Reading marks messages seen: that alone must not rebuild them. */
const sameMessage = (a: MailView, b: MailView) =>
  JSON.stringify({ ...a, seen: true }) === JSON.stringify({ ...b, seen: true });

/** The HTML frames of the print sheet, once loaded; printed anyway if one never does. */
function printFramesLoaded(): Promise<unknown> {
  const frames = [...document.querySelectorAll("[data-print-sheet] iframe")];
  const loaded = frames.map(
    (frame) => new Promise((done) => frame.addEventListener("load", done, { once: true })),
  );
  return Promise.race([Promise.all(loaded), new Promise((late) => setTimeout(late, 3000))]);
}

/**
 * A mail conversation, in its block page or Mail's reading pane. Opening it marks it read.
 * `onGone` runs once it leaves the box (archived, trashed); without it, trashing goes back.
 * `trashed`: already in the trash, so it can't be trashed again.
 * `onArchive` / `onTrash` replace the default actions (Mail's list knows the folder it shows).
 */
export function MailThread(props: {
  id: string;
  /** In Mail's reading pane: the subject heads it, the header and the reply box stay in view. */
  title?: string;
  /** The box the conversation is read from, shown beside the subject. */
  place?: string;
  /** When the conversation is snoozed until, if it is. */
  snoozedUntil?: string | null;
  archived: boolean;
  trashed?: boolean;
  onGone?: () => void;
  onArchive?: () => void;
  onTrash?: () => void;
  onClose?: () => void;
}): JSX.Element {
  const pinned = () => props.title !== undefined;
  const [messages] = createResource(
    () => ({ id: props.id, version: dataVersion() }),
    ({ id }) => threadMessages(id),
  );

  /** Whether each message was open when first seen: reading it, or a newer one, doesn't close it. */
  const startsOpen = new Map<string, boolean>();
  /** Newest first. A refetch keeps unchanged messages as they are, so their HTML frames don't reload and the scroll stays put. */
  const newestFirst = createMemo<MailView[]>((previous) => {
    const kept = new Map(previous.map((message) => [message.id, message]));
    const list = [...(ready(messages) ?? [])].reverse().map((message) => {
      const old = kept.get(message.id);
      return old && sameMessage(old, message) ? old : message;
    });
    const newest = list.find((message) => !message.draft);
    for (const message of list) {
      if (startsOpen.has(message.id)) continue;
      const unread = !message.seen && !message.outgoing;
      startsOpen.set(
        message.id,
        list.length < LONG_THREAD || message === newest || message.draft || unread,
      );
    }
    return list;
  }, []);
  const [toggled, setToggled] = createSignal<Record<string, boolean>>({});
  const isOpen = (id: string) => toggled()[id] ?? startsOpen.get(id) ?? true;

  const [accounts] = createResource(() => commands.mailAccounts());
  const mine = createMemo(() => myAddresses(ready(accounts) ?? [], ready(messages) ?? []));

  let opened: string | null = null;
  createEffect(() => {
    if (messages.state === "ready" && opened !== props.id) {
      opened = props.id;
      commands
        .openMailThread(props.id)
        .then(notifyDataChanged)
        .catch((error: unknown) => console.warn("open_mail_thread failed", error));
    }
  });

  const [printing, setPrinting] = createSignal(false);
  const print = async () => {
    if (!ready(messages)) return;
    // A fresh sheet each time: its frames must load again for the wait below to end.
    setPrinting(false);
    setPrinting(true);
    await printFramesLoaded();
    // The thread may have been left meanwhile.
    if (document.querySelector("[data-print-sheet]")) window.print();
  };
  onMount(() => {
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done);
    onCleanup(() => window.removeEventListener("afterprint", done));
  });

  const reply = (all: boolean) => void replyToThread(props.id, all);

  const archive = async () => {
    if (props.onArchive) {
      props.onArchive();
      return;
    }
    const archived = !props.archived;
    try {
      await commands.archiveMailThread(props.id, archived);
      notifyDataChanged();
      pushUndo({
        label: archived ? t("Thread archived") : t("Thread moved back to the inbox"),
        undo: () => commands.archiveMailThread(props.id, !archived).then(notifyDataChanged),
      });
      props.onGone?.();
    } catch (failure) {
      console.error("archive_mail_thread failed", failure);
      showToast(t("Couldn't archive."), "error");
    }
  };

  const starred = () => (ready(messages) ?? []).some((message) => message.starred);
  /** Everyone who wrote in the thread, once each, in order of appearance. */
  const people = () => {
    const seen = new Map<string, MailView["from"]>();
    for (const message of ready(messages) ?? []) {
      seen.set(message.from.address.toLowerCase(), message.from);
    }
    return [...seen.values()];
  };
  const labels = () => [...new Set((ready(messages) ?? []).flatMap((message) => message.labels))];

  const toggleStar = async () => {
    try {
      await commands.starMailThread(props.id, !starred());
      notifyDataChanged();
    } catch (failure) {
      console.error("star_mail_thread failed", failure);
      showToast(t("Couldn't change the star."), "error");
    }
  };

  const trash = async () => {
    if (props.onTrash) {
      props.onTrash();
      return;
    }
    try {
      await commands.trashMailThread(props.id);
      notifyDataChanged();
      pushUndo({
        label: t("Thread moved to trash"),
        undo: () => commands.untrashMailThread(props.id).then(notifyDataChanged),
      });
      if (props.onGone) props.onGone();
      else updateLayout(back);
    } catch (failure) {
      console.error("trash_mail_thread failed", failure);
      showToast(t("Couldn't delete."), "error");
    }
  };

  const archiveLabel = () => (props.archived ? t("Move back to inbox") : t("Archive"));
  const toCard = () => threadToCard(props.id);

  const [newRule, setNewRule] = createSignal<EditedRule | null>(null);
  const senderRule = () => ruleFromThread(ready(messages) ?? []);

  // Opening the conversation read it; only a key here makes it unread again.
  const [unread, setUnread] = createSignal(false);
  const setRead = async (seen: boolean) => {
    try {
      await commands.setMailThreadSeen(props.id, seen);
      setUnread(!seen);
      notifyDataChanged();
    } catch (failure) {
      console.error("set_mail_thread_seen failed", failure);
      showToast(t("Couldn't change the read state."), "error");
    }
  };

  // Mail's reading pane hands its keys to the list's, which knows the folder shown.
  let section: HTMLElement | undefined;
  if (!pinned()) {
    // Focus starts on the page title, outside this section: the whole page takes the keys.
    const page = () => section?.closest("article") ?? section;
    provideMailKeys({
      contains: (element) => page()?.contains(element) === true,
      inFocusedPane: () => {
        const route = activeRoute();
        return route?.type === "block" && route.id === props.id;
      },
      handlers: () => ({
        reply: () => reply(false),
        replyAll: () => reply(true),
        forward: () => void forwardThread(props.id),
        star: () => void toggleStar(),
        card: () => void toCard(),
        archive: () => void archive(),
        snooze,
        toggleRead: () => void setRead(unread()),
        markRead: () => void setRead(true),
        markUnread: () => void setRead(false),
        ...(props.trashed ? {} : { trash: () => void trash() }),
      }),
    });
  }

  function snooze(): void {
    setSnoozing([{ id: props.id, snoozed_until: props.snoozedUntil }]);
  }
  const starButton = (
    <button
      type="button"
      aria-label={starred() ? t("Remove star") : t("Star")}
      title={starred() ? t("Remove star") : t("Star")}
      aria-pressed={starred()}
      onClick={() => void toggleStar()}
      class={`${iconButton} size-7 shrink-0`}
    >
      <Star size={15} classList={{ "fill-current text-warning": starred() }} />
    </button>
  );

  return (
    <section
      ref={section}
      aria-label={t("Thread")}
      class="flex flex-col"
      classList={{ "flex-1": pinned(), "gap-4": !pinned() }}
    >
      <header
        class="flex flex-col gap-2"
        classList={{ "sticky top-0 z-10 border-b border-border bg-bg px-5 pt-4 pb-3": pinned() }}
      >
        <Show when={props.title}>
          {(title) => (
            <div class="flex min-w-0 items-start gap-2">
              <h2 class="min-w-0 flex-1 text-title font-semibold">{title()}</h2>
              <ul aria-label={t("Labels")} class="flex shrink-0 flex-wrap items-center gap-1.5">
                <For each={labels()}>
                  {(label) => (
                    <li>
                      <Chip>{label}</Chip>
                    </li>
                  )}
                </For>
                <Show when={props.place}>
                  {(place) => (
                    <li class="inline-flex h-5.5 items-center rounded-full border border-border px-2 text-meta text-muted">
                      {place()}
                    </li>
                  )}
                </Show>
              </ul>
              {starButton}
            </div>
          )}
        </Show>
        <div class="flex min-w-0 items-center gap-2">
          <Show when={people().length > 0}>
            <span class="flex shrink-0 -space-x-1.5">
              <For each={people().slice(0, 3)}>
                {(person) => (
                  <span class="rounded-full ring-2 ring-[var(--bg)]">
                    <Avatar name={personName(person)} src={senderPhoto(person.address)} size={20} />
                  </span>
                )}
              </For>
            </span>
            <span class="min-w-0 flex-1 truncate text-meta text-muted">
              {people().map(personName).join(", ")}
            </span>
          </Show>
          <div role="toolbar" aria-label={t("Actions")} class="ml-auto flex items-center gap-0.5">
            <button
              type="button"
              aria-label={archiveLabel()}
              title={archiveLabel()}
              onClick={() => void archive()}
              class={`${iconButton} size-7`}
            >
              <Show when={props.archived} fallback={<Archive size={14} />}>
                <Inbox size={14} />
              </Show>
            </button>
            <Show when={!props.trashed}>
              <button
                type="button"
                aria-label={t("Trash")}
                title={t("Trash")}
                onClick={() => void trash()}
                class={`${iconButton} size-7`}
              >
                <Trash size={14} />
              </button>
            </Show>
            <button
              type="button"
              aria-label={t("Snooze")}
              title={t("Snooze")}
              onClick={snooze}
              class={`${iconButton} size-7`}
            >
              <Clock size={14} />
            </button>
            <button
              type="button"
              class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-key px-2 text-meta text-muted hover:bg-hover hover:text-text"
              onClick={() => reply(false)}
            >
              <Reply size={14} />
              {t("Reply")}
            </button>
            <DropdownMenu modal={false}>
              <DropdownMenu.Trigger
                aria-label={t("More actions")}
                title={t("More actions")}
                class={`${iconButton} size-7`}
              >
                <Ellipsis size={15} />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class={menuContent}>
                  <DropdownMenu.Item class={menuItem} onSelect={() => reply(true)}>
                    {t("Reply all")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item class={menuItem} onSelect={() => void forwardThread(props.id)}>
                    {t("Forward (mail)")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item class={menuItem} onSelect={() => void print()}>
                    {t("Print")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item class={menuItem} onSelect={() => void toCard()}>
                    {t("Create Trello card")}
                  </DropdownMenu.Item>
                  <Show when={senderRule()}>
                    {(rule) => (
                      <DropdownMenu.Item class={menuItem} onSelect={() => setNewRule(rule())}>
                        {t("Create a rule for this sender…")}
                      </DropdownMenu.Item>
                    )}
                  </Show>
                  <Show when={props.onClose}>
                    {(close) => (
                      <DropdownMenu.Item class={menuItem} onSelect={() => close()()}>
                        {t("Close")}
                      </DropdownMenu.Item>
                    )}
                  </Show>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
            <Show when={!pinned()}>{starButton}</Show>
          </div>
        </div>
        <Show when={!pinned() && labels().length > 0}>
          <ul aria-label={t("Labels")} class="flex flex-wrap gap-1.5">
            <For each={labels()}>
              {(label) => (
                <li>
                  <Chip>{label}</Chip>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </header>
      <div class="flex flex-col gap-4" classList={{ "px-5 py-4": pinned() }}>
        <Show when={messages.error}>
          <ErrorState
            message={errorMessage(messages.error, t("Couldn't read this thread."))}
            onRetry={notifyDataChanged}
          />
        </Show>
        <Show when={messages.state === "pending"}>
          <SkeletonText label={t("Thread")} lines={6} />
        </Show>
        <For each={newestFirst()}>
          {(message) => (
            <MailMessage
              message={message}
              mine={mine()}
              open={isOpen(message.id)}
              onToggle={() => setToggled((all) => ({ ...all, [message.id]: !isOpen(message.id) }))}
            />
          )}
        </For>
      </div>
      <Show when={ready(messages)}>
        {(loaded) => (
          <>
            <div classList={{ "sticky bottom-0 mt-auto bg-bg px-5 pt-2 pb-4": pinned() }}>
              <MailInlineReply threadId={props.id} messages={loaded()} />
            </div>
            <Show when={printing()}>
              <PrintSheet messages={loaded()} mine={mine()} />
            </Show>
          </>
        )}
      </Show>
      <MailRuleDialog edited={newRule()} onClose={() => setNewRule(null)} />
    </section>
  );
}

/**
 * What `window.print()` prints: the app is hidden for print and this sheet, in light colours,
 * shows. Until then it is laid out off screen, not hidden: a frame without a layout has no height.
 */
function PrintSheet(props: { messages: MailView[]; mine: string[] }): JSX.Element {
  return (
    <Portal>
      <div
        data-theme="light"
        data-print-sheet
        class="fixed top-0 left-[-200vw] w-[180mm] bg-bg p-4 text-text print:static"
      >
        <h1 class="mb-4 text-display">{props.messages[0]?.subject}</h1>
        <div class="flex flex-col gap-4">
          <For each={props.messages}>
            {(message) => <MailMessage message={message} mine={props.mine} open printing />}
          </For>
        </div>
      </div>
    </Portal>
  );
}

function MailMessage(props: {
  message: MailView;
  /** The user's own addresses, lowercased. */
  mine: string[];
  open: boolean;
  onToggle?: () => void;
  printing?: boolean;
}): JSX.Element {
  const [detailed, setDetailed] = createSignal(false);
  const names = (people: AddressView[]) =>
    people
      .map((person) =>
        props.mine.includes(person.address.toLowerCase()) ? t("me") : personName(person),
      )
      .join(", ");
  const recipients = () => {
    const to = t("to {recipients}", { recipients: names(props.message.to) || "—" });
    return props.message.cc.length > 0 ? `${to}, Cc ${names(props.message.cc)}` : to;
  };
  const snippet = () =>
    splitQuotedText(props.message.body, props.message.subject)
      .text.slice(0, 300)
      .replace(/\s+/g, " ");
  const sentAt = () => new Date(props.message.sent_at);
  const time = () => (
    <time
      class="ml-auto shrink-0 font-mono text-mono text-muted"
      datetime={props.message.sent_at}
      title={sentAt().toLocaleString(intlLocale())}
    >
      {chatTime(sentAt())}
    </time>
  );
  return (
    <article class="flex flex-col gap-2">
      <header class="flex min-w-0 items-center gap-2">
        <button
          type="button"
          aria-expanded={props.open}
          title={props.open ? t("Collapse message") : t("Show message")}
          onClick={() => props.onToggle?.()}
          class="flex items-center gap-2 rounded-key text-left"
          classList={{ "shrink-0": props.open, "min-w-0 flex-1 hover:bg-hover": !props.open }}
        >
          <Avatar
            name={personName(props.message.from)}
            src={senderPhoto(props.message.from.address)}
            size={24}
          />
          <span class="shrink-0 font-semibold">
            {props.message.outgoing ? t("You") : personName(props.message.from)}
          </span>
          <Show when={!props.open}>
            <span class="truncate text-meta text-muted">{snippet()}</span>
            {time()}
          </Show>
        </button>
        <Show when={props.open}>
          <Show when={props.message.draft}>
            <Chip>{t("Draft")}</Chip>
          </Show>
          <span class="truncate text-meta text-muted">{props.message.from.address}</span>
          <button
            type="button"
            aria-expanded={detailed()}
            title={detailed() ? t("Hide addresses") : t("Show addresses")}
            onClick={() => setDetailed(!detailed())}
            class="flex min-w-0 items-center gap-1 rounded-key text-meta text-muted hover:text-text"
          >
            <span class="truncate">{recipients()}</span>
            <ChevronDown
              size={12}
              aria-hidden="true"
              class="shrink-0"
              classList={{ "rotate-180": detailed() }}
            />
          </button>
          {time()}
          <MailUnsubscribe message={props.message} />
        </Show>
      </header>
      <Show when={props.open}>
        <Show when={detailed() || props.printing}>
          <MessageAddresses message={props.message} />
        </Show>
        <MessageContent message={props.message} printing={props.printing} />
      </Show>
    </article>
  );
}

/** Everyone a message names, with full addresses. */
function MessageAddresses(props: { message: MailView }): JSX.Element {
  const rows = () =>
    [
      { label: t("From"), people: [props.message.from] },
      { label: t("Reply to"), people: props.message.reply_to },
      { label: t("To"), people: props.message.to },
      { label: "Cc", people: props.message.cc },
    ].filter((row) => row.people.length > 0);
  return (
    <dl class="grid select-text grid-cols-[auto_1fr] gap-x-3 gap-y-1 pl-8 text-meta">
      <For each={rows()}>
        {(row) => (
          <>
            <dt class="text-muted">{row.label}</dt>
            <dd class="min-w-0 break-words">{row.people.map(formatAddress).join(", ")}</dd>
          </>
        )}
      </For>
    </dl>
  );
}

function MessageContent(props: { message: MailView; printing?: boolean }): JSX.Element {
  return (
    <div
      class={`flex flex-col gap-3 p-4 ${
        props.message.outgoing ? "rounded-card bg-accent-soft" : card
      }`}
    >
      <Show
        when={!props.message.truncated}
        fallback={
          <p class="text-muted">
            {t("Message too large to download here: open it in your mail client.")}
          </p>
        }
      >
        <MailInvite message={props.message} />
        <Show
          when={props.message.html}
          fallback={
            <PlainText
              body={props.message.body}
              subject={props.message.subject}
              printing={props.printing}
            />
          }
        >
          {(html) => (
            <MailHtml html={html()} subject={props.message.subject} printing={props.printing} />
          )}
        </Show>
      </Show>
      <Show when={props.message.attachments.length > 0}>
        <ul aria-label={t("Attachments")} class="flex flex-wrap gap-2">
          <For each={props.message.attachments}>
            {(attachment, index) => (
              <MailAttachment
                attachment={attachment}
                messageId={props.message.id}
                index={index()}
              />
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}

function PlainText(props: { body: string; subject: string; printing?: boolean }): JSX.Element {
  const parts = createMemo(() =>
    props.printing ? { text: props.body, quoted: "" } : splitQuotedText(props.body, props.subject),
  );
  const [quoteShown, setQuoteShown] = createSignal(false);
  return (
    <>
      <LinkedText text={parts().text} />
      <Show when={parts().quoted}>
        <QuoteToggle shown={quoteShown()} onToggle={setQuoteShown} />
        <Show when={quoteShown()}>
          <LinkedText text={parts().quoted} />
        </Show>
      </Show>
    </>
  );
}

function LinkedText(props: { text: string }): JSX.Element {
  return (
    <div class="whitespace-pre-wrap break-words leading-relaxed">
      <For each={linkify(props.text)}>
        {(part) => (part.href ? <MailLink {...part} /> : part.text)}
      </For>
    </div>
  );
}

function MailLink(props: { text: string; href?: string }): JSX.Element {
  return (
    <a
      href={props.href}
      class="text-accent hover:underline"
      onClick={(event) => {
        event.preventDefault();
        if (props.href) openMailLink(props.href);
      }}
    >
      {props.text}
    </a>
  );
}
