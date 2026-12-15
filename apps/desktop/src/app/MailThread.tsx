import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Clock from "lucide-solid/icons/clock";
import Download from "lucide-solid/icons/download";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Printer from "lucide-solid/icons/printer";
import Reply from "lucide-solid/icons/reply";
import Star from "lucide-solid/icons/star";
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
import { Dynamic, Portal } from "solid-js/web";
import { type AttachmentView, commands, type MailView } from "../bindings";
import { intlLocale, t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { card, iconButton, menuContent, menuItem } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { DRIVE_KINDS, type DriveKind } from "./drive";
import { fileSize } from "./drop";
import { errorMessage } from "./errors";
import { back } from "./layout";
import { linkify } from "./linkify";
import { MailHtml } from "./MailHtml";
import { MailInlineReply } from "./MailInlineReply";
import { MailUnsubscribe } from "./MailUnsubscribe";
import {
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
import { chatTime } from "./messaging";
import { senderPhoto } from "./sender-photos";
import { activeRoute, pushUndo, showError, showToast, updateLayout } from "./state";
import { createCard } from "./trello";

/** Replies to the thread's last received message, or its last one. */
export async function replyToThread(id: string, all: boolean): Promise<void> {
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

const toolbarButton =
  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-key px-2 text-meta text-muted hover:bg-hover hover:text-text";

function ToolbarButton(props: {
  label: string;
  onClick: () => void;
  children: JSX.Element;
}): JSX.Element {
  return (
    <button type="button" class={toolbarButton} onClick={props.onClick}>
      {props.children}
      {props.label}
    </button>
  );
}

const EXTENSION_KINDS: Record<string, DriveKind> = {
  csv: "sheet",
  numbers: "sheet",
  ods: "sheet",
  xls: "sheet",
  xlsx: "sheet",
  doc: "doc",
  docx: "doc",
  md: "doc",
  odt: "doc",
  pages: "doc",
  rtf: "doc",
  txt: "doc",
  key: "slides",
  odp: "slides",
  ppt: "slides",
  pptx: "slides",
  pdf: "pdf",
  gif: "image",
  heic: "image",
  jpeg: "image",
  jpg: "image",
  png: "image",
  svg: "image",
  webp: "image",
};

/** What a mail attachment is, from its file name. */
export function attachmentKind(name: string): DriveKind {
  const extension = name.includes(".") ? name.split(".").pop()?.toLowerCase() : undefined;
  return (extension && EXTENSION_KINDS[extension]) || "other";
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

  /** Newest first. A refetch keeps unchanged messages as they are, so their HTML frames don't reload and the scroll stays put. */
  const newestFirst = createMemo<MailView[]>((previous) => {
    const kept = new Map(previous.map((message) => [message.id, message]));
    return [...(ready(messages) ?? [])].reverse().map((message) => {
      const old = kept.get(message.id);
      return old && JSON.stringify(old) === JSON.stringify(message) ? old : message;
    });
  }, []);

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
  const print = () => {
    setPrinting(true);
    window.print();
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

  const toCard = () => threadToCard(props.id);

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
            <ToolbarButton label={t("Snooze")} onClick={snooze}>
              <Clock size={14} />
            </ToolbarButton>
            <ToolbarButton label={t("Reply")} onClick={() => reply(false)}>
              <Reply size={14} />
            </ToolbarButton>
            <ToolbarButton label={t("Print")} onClick={print}>
              <Printer size={14} />
            </ToolbarButton>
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
                  <DropdownMenu.Item class={menuItem} onSelect={() => void archive()}>
                    {props.archived ? t("Move back to inbox") : t("Archive")}
                  </DropdownMenu.Item>
                  <Show when={!props.trashed}>
                    <DropdownMenu.Item class={menuItem} onSelect={() => void trash()}>
                      {t("Trash")}
                    </DropdownMenu.Item>
                  </Show>
                  <DropdownMenu.Item class={menuItem} onSelect={() => void toCard()}>
                    {t("Create Trello card")}
                  </DropdownMenu.Item>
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
        <For each={newestFirst()}>{(message) => <MailMessage message={message} />}</For>
      </div>
      <Show when={ready(messages)}>
        {(loaded) => (
          <>
            <div classList={{ "sticky bottom-0 mt-auto bg-bg px-5 pt-2 pb-4": pinned() }}>
              <MailInlineReply threadId={props.id} messages={loaded()} />
            </div>
            <Show when={printing()}>
              <PrintSheet messages={loaded()} />
            </Show>
          </>
        )}
      </Show>
    </section>
  );
}

/** What `window.print()` prints: the app is hidden for print and this sheet, in light colours, shows. */
function PrintSheet(props: { messages: MailView[] }): JSX.Element {
  return (
    <Portal>
      <div data-theme="light" data-print-sheet class="hidden bg-bg p-4 text-text print:block">
        <h1 class="mb-4 text-display">{props.messages[0]?.subject}</h1>
        <div class="flex flex-col gap-4">
          <For each={props.messages}>{(message) => <MailMessage message={message} />}</For>
        </div>
      </div>
    </Portal>
  );
}

function MailMessage(props: { message: MailView }): JSX.Element {
  const recipients = () =>
    [...props.message.to, ...props.message.cc].map(personName).join(", ") || "—";
  return (
    <article class="flex flex-col gap-2">
      <header class="flex min-w-0 items-center gap-2">
        <Avatar
          name={personName(props.message.from)}
          src={senderPhoto(props.message.from.address)}
          size={24}
        />
        <span class="shrink-0 font-semibold">
          {props.message.outgoing ? t("You") : personName(props.message.from)}
        </span>
        <Show when={props.message.draft}>
          <Chip>{t("Draft")}</Chip>
        </Show>
        <span
          class="truncate text-meta text-muted"
          title={t("to {recipients}", { recipients: recipients() })}
        >
          {props.message.from.address}
        </span>
        <time
          class="ml-auto shrink-0 font-mono text-mono text-muted"
          datetime={props.message.sent_at}
          title={new Date(props.message.sent_at).toLocaleString(intlLocale())}
        >
          {chatTime(new Date(props.message.sent_at))}
        </time>
        <MailUnsubscribe message={props.message} />
      </header>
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
          <Show
            when={props.message.html}
            fallback={
              <div class="whitespace-pre-wrap break-words leading-relaxed">
                <For each={linkify(props.message.body)}>
                  {(part) => (part.href ? <MailLink {...part} /> : part.text)}
                </For>
              </div>
            }
          >
            {(html) => <MailHtml html={html()} subject={props.message.subject} />}
          </Show>
        </Show>
        <Show when={props.message.attachments.length > 0}>
          <ul aria-label={t("Attachments")} class="flex flex-wrap gap-2">
            <For each={props.message.attachments}>
              {(attachment, index) => (
                <AttachmentCard
                  attachment={attachment}
                  messageId={props.message.id}
                  index={index()}
                />
              )}
            </For>
          </ul>
        </Show>
      </div>
    </article>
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

function AttachmentCard(props: {
  attachment: AttachmentView;
  messageId: string;
  index: number;
}): JSX.Element {
  const kind = () => DRIVE_KINDS[attachmentKind(props.attachment.name)];
  const [saving, setSaving] = createSignal(false);
  const download = async () => {
    setSaving(true);
    try {
      await commands.downloadMailAttachment(props.messageId, props.index);
      showToast(t("Saved to Downloads"), "success");
    } catch (failure) {
      showError(failure, t("Couldn't download the attachment."));
    } finally {
      setSaving(false);
    }
  };
  const meta = () =>
    [props.attachment.size != null ? fileSize(props.attachment.size) : null, t(kind().label)]
      .filter(Boolean)
      .join(" · ");
  return (
    <li class="flex h-11 w-65 max-w-full items-center gap-2.5 rounded-tile border border-border bg-elev-2 px-3">
      <Dynamic component={kind().icon} size={16} class={`shrink-0 ${kind().color}`} />
      <span class="flex min-w-0 flex-col leading-tight">
        <span class="truncate text-meta font-medium">{props.attachment.name}</span>
        <span class="truncate text-[0.6875rem] text-muted">{meta()}</span>
      </span>
      <button
        type="button"
        aria-label={t("Download {name}", { name: props.attachment.name })}
        title={t("Download")}
        disabled={saving()}
        onClick={() => void download()}
        class={`${iconButton} ml-auto size-7 shrink-0`}
      >
        <Download size={14} />
      </button>
    </li>
  );
}
