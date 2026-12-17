import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ArrowDown from "lucide-solid/icons/arrow-down";
import BellOff from "lucide-solid/icons/bell-off";
import ChartBarBig from "lucide-solid/icons/chart-bar-big";
import Check from "lucide-solid/icons/check";
import CheckCheck from "lucide-solid/icons/check-check";
import Contact from "lucide-solid/icons/contact";
import Ellipsis from "lucide-solid/icons/ellipsis";
import File from "lucide-solid/icons/file";
import Headphones from "lucide-solid/icons/headphones";
import Image from "lucide-solid/icons/image";
import MapPin from "lucide-solid/icons/map-pin";
import Mic from "lucide-solid/icons/mic";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import Paperclip from "lucide-solid/icons/paperclip";
import Phone from "lucide-solid/icons/phone";
import Search from "lucide-solid/icons/search";
import Send from "lucide-solid/icons/send";
import Sticker from "lucide-solid/icons/sticker";
import Video from "lucide-solid/icons/video";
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
  onMount,
  Show,
} from "solid-js";
import { commands, type HandedFile, type TelegramMedia } from "../bindings";
import { intlLocale, t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { EmptyState } from "../ui/Feedback";
import { iconButton, menuContent, menuItem, NO_TEXT_ASSIST, rowStates } from "../ui/inputs";
import { MessageBubble } from "../ui/MessageBubble";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { AttachmentPreview, createPendingFiles } from "./AttachmentPreview";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { openExternal } from "./links";
import { downloadMedia, type FetchMedia, type LoadMedia, MediaContent } from "./MediaContent";
import { MessageActions, QuoteCard, ReactionRow, ReplyLabel } from "./MessageActions";
import {
  chatTime,
  clockTime,
  type Delivery,
  draft,
  type LinkPreview,
  linkParts,
  matchParts,
  nextReaction,
  previewPrefix,
  QUICK_REACTIONS,
  quoteAuthor,
  recentSenders,
  saveDraft,
  type ThreadItem,
  type ThreadMessage,
  type ThreadQuote,
  threadItems,
} from "./messaging";
import { setSidebarOpen, showError, sidebarOpen } from "./state";
import { at, mediaLabel } from "./telegram";
import { VoiceRecorder } from "./VoiceRecorder";

/** Within this many pixels of an end, the thread counts as being there. */
const EDGE_PX = 40;
/** How long an answered message stays marked after a click on its quote. */
const HIGHLIGHT_MS = 1500;
/** A search inside a chat waits for the typing to pause. */
const SEARCH_DELAY_MS = 250;

const asQuote = (message: ThreadMessage): ThreadQuote => ({
  id: message.id,
  mine: message.outgoing,
  sender: message.sender,
  text: message.text,
  media: message.media,
});

const MEDIA_ICONS: Partial<Record<TelegramMedia, typeof File>> = {
  photo: Image,
  video: Video,
  audio: Headphones,
  voice: Mic,
  sticker: Sticker,
  file: File,
  location: MapPin,
  contact: Contact,
  poll: ChartBarBig,
};

function ShowSidebarButton(): JSX.Element {
  return (
    <Show when={!sidebarOpen()}>
      <button
        type="button"
        aria-label={t("Show the sidebar")}
        title={t("Show the sidebar")}
        onClick={() => setSidebarOpen(true)}
        class={`${iconButton} size-6`}
      >
        <PanelLeftOpen size={13} />
      </button>
    </Show>
  );
}

/** Tracks whether Orbit's window has the focus: chats are read only while the user can see them. */
export function useWindowFocused(): () => boolean {
  const [focused, setFocused] = createSignal(document.hasFocus());
  onMount(() => {
    const focus = () => setFocused(true);
    const blur = () => setFocused(false);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    onCleanup(() => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    });
  });
  return focused;
}

/** A centered message where a chat would be: signed out, no chat picked. */
export function ChatPlaceholder(props: {
  title: string;
  message?: string;
  action?: { label: string; run: () => void };
}): JSX.Element {
  return (
    <div class="flex h-full flex-col">
      <div class="flex h-13 shrink-0 items-center px-4">
        <ShowSidebarButton />
      </div>
      <EmptyState
        title={props.title}
        message={props.message}
        action={props.action}
        tint="accent"
        class="min-h-0 flex-1"
      />
    </div>
  );
}

function MediaChip(props: { media: TelegramMedia }): JSX.Element {
  const Icon = MEDIA_ICONS[props.media] ?? File;
  return (
    <span class="flex items-center gap-1.5">
      <Icon size={14} aria-hidden="true" class="shrink-0 opacity-70" />
      <span>{mediaLabel(props.media)}</span>
    </span>
  );
}

function MessageText(props: { text: string }): JSX.Element {
  return (
    <p class="break-words whitespace-pre-wrap">
      <For each={linkParts(props.text)}>
        {(part) =>
          "href" in part ? (
            <a
              href={part.href}
              class="underline"
              onClick={(event) => {
                event.preventDefault();
                openExternal(part.href);
              }}
            >
              {part.text}
            </a>
          ) : (
            part.text
          )
        }
      </For>
    </p>
  );
}

function PreviewCard(props: { preview: LinkPreview }): JSX.Element {
  return (
    <a
      href={props.preview.url}
      onClick={(event) => {
        event.preventDefault();
        openExternal(props.preview.url);
      }}
      class="flex flex-col gap-0.5 overflow-hidden rounded-tile border border-border bg-elev-1 text-row text-text no-underline"
    >
      <Show when={props.preview.thumbnail}>
        {(thumbnail) => (
          <img
            src={`data:image/jpeg;base64,${thumbnail()}`}
            alt=""
            class="max-h-40 w-full object-cover"
          />
        )}
      </Show>
      <span class="flex flex-col gap-0.5 px-2 py-1.5">
        <Show when={props.preview.title}>
          {(title) => <span class="line-clamp-2 font-medium">{title()}</span>}
        </Show>
        <Show when={props.preview.description}>
          {(description) => <span class="line-clamp-3 text-meta text-muted">{description()}</span>}
        </Show>
      </span>
    </a>
  );
}

const DELIVERY_LABELS: Record<Delivery, string> = {
  sent: "Message sent",
  delivered: "Message delivered",
  read: "Message read",
};

/** `plain` takes the surrounding colour, e.g. inside my accent bubble. */
function DeliveryTicks(props: { status: Delivery; plain?: boolean }): JSX.Element {
  const label = () => t(DELIVERY_LABELS[props.status]);
  return (
    <span
      role="img"
      aria-label={label()}
      title={label()}
      class="flex"
      classList={{
        "text-read-tick": !props.plain && props.status === "read",
        "text-muted": !props.plain && props.status !== "read",
      }}
    >
      <Show when={props.status === "sent"} fallback={<CheckCheck size={13} aria-hidden="true" />}>
        <Check size={13} aria-hidden="true" />
      </Show>
    </span>
  );
}

/** An entry of a chat's "···" menu. */
export interface ChatAction {
  label: string;
  run: () => void;
  disabled?: boolean;
}

/** How a messenger lays out its bubbles: WhatsApp quotes above, Telegram's time inside. */
export interface BubbleStyle {
  timeInside?: boolean;
  quoteAbove?: boolean;
}

function Bubble(props: {
  item: Extract<ThreadItem<ThreadMessage>, { kind: "message" }>;
  group: boolean;
  bubbleStyle: BubbleStyle;
  quoteAuthor: string | null;
  highlighted: boolean;
  onShowQuote?: () => void;
  onReply: () => void;
  onReact: (emoji: string) => void;
  onDownload: () => Promise<void>;
  loadMedia?: LoadMedia;
  fetchMedia?: FetchMedia;
}): JSX.Element {
  const message = () => props.item.message;
  const actions = () => (
    <MessageActions
      onReply={props.onReply}
      onReact={props.onReact}
      // A document's card has its own Download button.
      onDownload={
        props.fetchMedia && message().file && message().media !== "file"
          ? props.onDownload
          : undefined
      }
    />
  );
  const mine = () => message().outgoing;
  const theirsInGroup = () => props.group && !mine();
  const sender = () => message().sender ?? "";
  const fullTime = () =>
    new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeStyle: "short" }).format(
      at(message().at),
    );
  return (
    <Show
      when={message().media !== "service"}
      fallback={
        <p class="my-2 self-center px-6 text-center text-meta text-muted">
          {message().text || mediaLabel("service")}
        </p>
      }
    >
      <div
        data-row-key={String(message().id)}
        class="group flex items-end gap-2"
        classList={{
          "justify-end pl-10": mine(),
          "pr-10": !mine(),
          "mt-4": props.item.first,
          "mt-1.5": !props.item.first,
        }}
      >
        <Show when={theirsInGroup()}>
          <div class="mb-5 w-5.5 shrink-0">
            <Show when={props.item.last}>
              <Avatar name={sender()} size={22} tint="neutral" />
            </Show>
          </div>
        </Show>
        <Show when={mine()}>{actions()}</Show>
        <div
          class="flex min-w-0 max-w-[min(25rem,100%)] flex-col"
          classList={{ "items-end": mine(), "w-full": !mine() && !message().media }}
        >
          <Show when={theirsInGroup() && props.item.first && sender()}>
            <span class="mb-0.5 truncate px-1 text-meta font-semibold text-kind-person">
              {sender()}
            </span>
          </Show>
          <Show when={props.bubbleStyle.quoteAbove && message().reply}>
            {(quote) => (
              <span class="mb-1 flex min-w-0 max-w-full">
                <QuoteCard
                  quote={quote()}
                  author={props.quoteAuthor}
                  neutral
                  onShow={props.onShowQuote}
                />
              </span>
            )}
          </Show>
          <MessageBubble
            mine={mine()}
            timeInside={props.bubbleStyle.timeInside}
            first={props.item.first}
            last={props.item.last}
            title={fullTime()}
            time={clockTime(at(message().at))}
            highlighted={props.highlighted}
            status={
              <Show when={mine() && message().status}>
                {(status) => (
                  <DeliveryTicks status={status()} plain={props.bubbleStyle.timeInside} />
                )}
              </Show>
            }
            below={
              <Show when={message().reactions?.length}>
                <ReactionRow reactions={message().reactions ?? []} onToggle={props.onReact} />
              </Show>
            }
          >
            <Show when={!props.bubbleStyle.quoteAbove && message().reply}>
              {(quote) => (
                <QuoteCard quote={quote()} author={props.quoteAuthor} onShow={props.onShowQuote} />
              )}
            </Show>
            <Show when={message().media}>
              {(media) => (
                <Show when={props.loadMedia} fallback={<MediaChip media={media()} />}>
                  {(load) => (
                    <MediaContent
                      message={message()}
                      load={load()}
                      fetch={props.fetchMedia}
                      fallback={<MediaChip media={media()} />}
                    />
                  )}
                </Show>
              )}
            </Show>
            <Show when={message().text}>
              <MessageText text={message().text} />
            </Show>
            <Show when={message().preview}>{(preview) => <PreviewCard preview={preview()} />}</Show>
          </MessageBubble>
        </div>
        <Show when={!mine()}>{actions()}</Show>
      </div>
    </Show>
  );
}

function ThreadSkeleton(): JSX.Element {
  return (
    <div
      role="status"
      aria-label={t("Loading {label}", { label: t("Messages") })}
      class="mt-auto flex flex-col gap-2"
    >
      <For each={["w-2/5", "w-1/3", "w-1/2", "w-1/4", "w-2/5"]}>
        {(width, index) => (
          <span
            class={`h-8 animate-pulse rounded-card bg-hover motion-reduce:animate-none ${width}`}
            classList={{ "self-end": index() % 3 === 1 }}
          />
        )}
      </For>
    </div>
  );
}

/**
 * The messages of a chat, newest at the bottom. It follows new messages while the reader is at
 * the bottom, keeps their place otherwise, and then offers a way back down.
 */
function Thread(props: {
  chatKey: string;
  chatName: string;
  messages: readonly ThreadMessage[] | undefined;
  error: unknown;
  group: boolean;
  bubbleStyle: BubbleStyle;
  typing: string | null;
  typist: string | null;
  empty: string;
  top?: JSX.Element;
  onNearTop?: () => void;
  onReply: (message: ThreadMessage) => void;
  onReact: (message: ThreadMessage, emoji: string) => void;
  loadMedia?: LoadMedia;
  fetchMedia?: FetchMedia;
  /** A message to scroll to and mark, e.g. a search result; a new object each time. */
  reveal?: { id: string } | null;
}): JSX.Element {
  let scroller: HTMLDivElement | undefined;
  /** Where the reader is, from the bottom; null while they follow the latest messages. */
  let fromBottom: number | null = null;
  const [following, setFollowing] = createSignal(true);
  /** The newest message when the reader left the bottom, to count what came since. */
  const [seen, setSeen] = createSignal<string | number | null>(null);
  const items = createMemo(() => threadItems(props.messages ?? []));
  // Rows follow keys, not item objects: those are rebuilt each minute and on every refetch,
  // and remounting a bubble would drop the reader's text selection.
  const byKey = createMemo(() => new Map(items().map((item) => [item.key, item])));
  const keys = createMemo(() => items().map((item) => item.key));
  const byId = createMemo(
    () => new Map((props.messages ?? []).map((message) => [String(message.id), message])),
  );
  const [highlighted, setHighlighted] = createSignal<string | null>(null);

  /** Scrolls to a loaded message and marks it for a moment. */
  const show = (id: string) => {
    const rows = scroller?.querySelectorAll<HTMLElement>("[data-row-key]") ?? [];
    const row = [...rows].find((element) => element.dataset.rowKey === id);
    row?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    setHighlighted(id);
    setTimeout(() => setHighlighted((current) => (current === id ? null : current)), HIGHLIGHT_MS);
  };

  createEffect(
    on(
      () => props.reveal,
      (target) => {
        if (target) show(target.id);
      },
      { defer: true },
    ),
  );

  const download = async (message: ThreadMessage) => {
    if (!props.fetchMedia) return;
    try {
      await downloadMedia(message, props.fetchMedia);
    } catch (failure) {
      showError(failure, t("Couldn't download the file."));
    }
  };

  const menuFor = (key: string): RowMenuItem[][] => {
    const message = byId().get(key);
    if (!message || message.media === "service") return [];
    return [
      [
        { label: t("Reply"), run: () => props.onReply(message) },
        ...(props.fetchMedia && message.file
          ? [{ label: t("Download"), run: () => void download(message) }]
          : []),
      ],
      QUICK_REACTIONS.map((emoji) => ({
        label: t("React with {emoji}", { emoji }),
        run: () => props.onReact(message, emoji),
      })),
    ];
  };
  const unseen = createMemo(() => {
    const list = props.messages ?? [];
    const index = list.findIndex((message) => message.id === seen());
    return index < 0 ? 0 : list.slice(index + 1).filter((message) => !message.outgoing).length;
  });

  const follow = () => {
    fromBottom = null;
    setFollowing(true);
    setSeen(null);
  };
  createEffect(on(() => props.chatKey, follow, { defer: true }));

  createEffect(
    on(
      () => props.messages,
      (list, previous) => {
        if (!list) return;
        const newest = list.at(-1);
        // My own message just sent: show it, wherever the reader was.
        if (newest?.outgoing && newest.id !== previous?.at(-1)?.id) follow();
        queueMicrotask(() => {
          if (!scroller) return;
          scroller.scrollTop =
            fromBottom === null ? scroller.scrollHeight : scroller.scrollHeight - fromBottom;
        });
      },
    ),
  );

  const onScroll = () => {
    if (!scroller) return;
    const { scrollHeight, scrollTop, clientHeight } = scroller;
    const atBottom = scrollHeight - scrollTop - clientHeight <= EDGE_PX;
    fromBottom = atBottom ? null : scrollHeight - scrollTop;
    setFollowing(atBottom);
    if (atBottom) setSeen(null);
    else if (seen() === null) setSeen(props.messages?.at(-1)?.id ?? null);
    if (props.messages && scrollTop <= EDGE_PX) props.onNearTop?.();
  };

  const jump = () => {
    follow();
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  };

  // A growing composer shrinks the thread: keep the latest message in view instead of
  // leaving the reader "scrolled up" with the jump button over the last bubble.
  onMount(() => {
    if (!scroller) return;
    const observer = new ResizeObserver(() => {
      if (following() && scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(scroller);
    onCleanup(() => observer.disconnect());
  });

  return (
    <div class="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} onScroll={onScroll} class="min-h-0 flex-1 overflow-y-auto">
        <div class="flex min-h-full w-full flex-col px-7 pt-2 pb-4">
          <Show when={props.error}>
            <p role="alert" class="m-auto text-muted">
              {errorMessage(props.error, t("Couldn't load the messages."))}
            </p>
          </Show>
          <Show when={!props.messages && !props.error}>
            <ThreadSkeleton />
          </Show>
          <Show when={props.messages}>
            {props.top}
            <Show when={props.messages?.length === 0}>
              <p class="m-auto text-center text-muted">{props.empty}</p>
            </Show>
            <RowMenu itemsFor={menuFor} class="mt-auto flex flex-col">
              <For each={keys()}>
                {(key) => {
                  const item = () => byKey().get(key);
                  const day = () => {
                    const current = item();
                    return current?.kind === "day" ? current : undefined;
                  };
                  const bubble = () => {
                    const current = item();
                    return current?.kind === "message" ? current : undefined;
                  };
                  return (
                    <>
                      <Show when={day()}>
                        {(current) => (
                          <div class="sticky top-0 z-10 mt-3 flex justify-center py-1">
                            <h3 class="rounded-full border border-border bg-elev-2 px-2.5 py-0.5 text-meta font-medium text-muted">
                              {current().label}
                            </h3>
                          </div>
                        )}
                      </Show>
                      <Show when={bubble()}>
                        {(current) => {
                          const message = () => current().message;
                          const original = () => {
                            const quote = message().reply;
                            return quote ? byId().get(String(quote.id)) : undefined;
                          };
                          const author = () => {
                            const quote = message().reply;
                            return quote
                              ? quoteAuthor(quote, original(), props.chatName, props.group)
                              : null;
                          };
                          return (
                            <Bubble
                              item={current()}
                              group={props.group}
                              bubbleStyle={props.bubbleStyle}
                              quoteAuthor={author()}
                              highlighted={highlighted() === key}
                              onShowQuote={
                                original() ? () => show(String(original()?.id)) : undefined
                              }
                              onReply={() => props.onReply(message())}
                              onReact={(emoji) => props.onReact(message(), emoji)}
                              onDownload={() => download(message())}
                              loadMedia={props.loadMedia}
                              fetchMedia={props.fetchMedia}
                            />
                          );
                        }}
                      </Show>
                    </>
                  );
                }}
              </For>
            </RowMenu>
          </Show>
          <div aria-live="polite">
            <Show when={props.typing}>
              {(label) => (
                <p
                  class="mt-3 flex items-center gap-2 text-meta text-muted"
                  classList={{ "pl-7.5": props.group }}
                >
                  <Show when={props.typist}>{(name) => <Avatar name={name()} size={16} />}</Show>
                  <span class="truncate">{label()}</span>
                </p>
              )}
            </Show>
          </div>
        </div>
      </div>
      <Show when={!following()}>
        <button
          type="button"
          aria-label={t("Jump to the latest messages")}
          title={t("Jump to the latest messages")}
          onClick={jump}
          class="absolute right-6 bottom-3 flex size-9 animate-pop-in items-center justify-center rounded-full border border-border bg-elev-2 text-muted shadow-menu hover:bg-hover hover:text-text"
        >
          <ArrowDown size={16} />
          <Show when={unseen() > 0}>
            <span class="absolute -top-1.5 -right-1.5 flex min-w-4 items-center justify-center rounded-full bg-accent px-1 font-mono text-[0.625rem] leading-4 font-medium text-accent-contrast">
              {unseen() > 99 ? "99+" : unseen()}
            </span>
          </Show>
        </button>
      </Show>
    </div>
  );
}

function Composer(props: {
  chatKey: string;
  chatName: string;
  attachLabel: string;
  dropTarget: () => HTMLElement | undefined;
  reply: ThreadQuote | null;
  replyAuthor: string | null;
  onCancelReply: () => void;
  onSend: (text: string) => Promise<unknown>;
  onSendFile: (path: string, caption: string) => Promise<unknown>;
  onSendVoice: (pcm: string) => Promise<unknown>;
}): JSX.Element {
  let field: HTMLTextAreaElement | undefined;
  const [text, setText] = createSignal(draft(props.chatKey));
  const [sending, setSending] = createSignal(false);
  const files = createPendingFiles();

  // Kept here: the chat's props are gone by the time the composer is cleaned up.
  let current = props.chatKey;
  createEffect(
    on(
      () => props.chatKey,
      (chat) => {
        if (chat === current) return;
        saveDraft(current, text());
        current = chat;
        setText(draft(chat));
      },
    ),
  );
  onCleanup(() => saveDraft(current, text()));
  createEffect(
    on(
      () => props.reply,
      (reply) => {
        if (reply) field?.focus();
      },
    ),
  );
  createEffect(() => {
    text();
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  });

  onMount(() => {
    const target = props.dropTarget();
    if (target) dropZone(target, (paths) => void files.review(commands.droppedFiles(paths)));
  });

  /** Takes what was sent out of the chat's field, keeping what was typed since. */
  const clearSent = (chat: string, sent: string) => {
    const rest = (typed: string) =>
      typed.trimStart().startsWith(sent) ? typed.trimStart().slice(sent.length).trimStart() : typed;
    if (chat === current) setText(rest);
    else saveDraft(chat, rest(draft(chat)));
  };

  /** Each file goes in turn; the composer's text is the first one's caption. */
  const sendFiles = async (handed: HandedFile[]) => {
    if (sending()) return;
    files.close();
    setSending(true);
    // The files go to this chat, also when another one opens meanwhile.
    const { chatKey, onSendFile } = props;
    try {
      let caption = text().trim();
      for (const file of handed) {
        await onSendFile(file.path, caption);
        if (caption) clearSent(chatKey, caption);
        caption = "";
      }
    } catch (failure) {
      showError(failure, t("Couldn't send the file."));
    } finally {
      setSending(false);
    }
  };

  const send = async () => {
    const message = text().trim();
    if (!message || sending()) return;
    setSending(true);
    const { chatKey } = props;
    try {
      await props.onSend(message);
      clearSent(chatKey, message);
    } catch (failure) {
      showError(failure, t("Couldn't send the message."));
    } finally {
      setSending(false);
    }
  };

  return (
    <div class="w-full shrink-0 px-4 pb-4">
      <div class="flex flex-col rounded-card border border-border bg-elev-2 p-1.5 shadow-card focus-within:border-accent">
        <div class="flex flex-col gap-1">
          <textarea
            {...NO_TEXT_ASSIST}
            ref={field}
            aria-label={t("Message")}
            placeholder={t("Write a message…")}
            rows={1}
            value={text()}
            onInput={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                event.preventDefault();
                void send();
              } else if (event.key === "Escape" && props.reply) {
                event.preventDefault();
                event.stopPropagation();
                props.onCancelReply();
              }
            }}
            class="block max-h-40 min-h-8 w-full resize-none bg-transparent px-1.5 py-1 text-body text-text placeholder:text-muted focus:outline-none"
          />
          <div class="flex min-w-0 items-center gap-1">
            <VoiceRecorder
              chatKey={props.chatKey}
              disabled={sending()}
              onSend={props.onSendVoice}
              send={
                <div class="ml-auto flex min-w-0 items-center gap-1.5">
                  <Show when={props.reply}>
                    {(reply) => (
                      <div class="flex h-7 min-w-0 shrink items-center gap-0.5 pl-1.5">
                        <ReplyLabel
                          quote={reply()}
                          author={props.replyAuthor}
                          onCancel={props.onCancelReply}
                        />
                      </div>
                    )}
                  </Show>
                  <button
                    type="button"
                    aria-label={t("Send")}
                    title={t("Send")}
                    disabled={!text().trim() || sending()}
                    onClick={() => void send()}
                    class="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-accent-contrast enabled:hover:bg-accent-hover"
                  >
                    <Send size={14} />
                  </button>
                </div>
              }
            >
              <button
                type="button"
                aria-label={props.attachLabel}
                title={props.attachLabel}
                disabled={sending()}
                onClick={() => void files.review(commands.pickFiles())}
                class={`${iconButton} size-7 shrink-0`}
              >
                <Paperclip size={15} />
              </button>
              <button
                type="button"
                aria-label={t("Send a photo or video")}
                title={t("Send a photo or video")}
                disabled={sending()}
                onClick={() => void files.review(commands.pickPhotos())}
                class={`${iconButton} size-7 shrink-0`}
              >
                <Image size={15} />
              </button>
            </VoiceRecorder>
          </div>
        </div>
      </div>
      <AttachmentPreview
        files={files.pending()}
        chatName={props.chatName}
        caption={text().trim()}
        sending={sending()}
        onSend={(handed) => void sendFiles(handed)}
        onCancel={files.close}
      />
    </div>
  );
}

function SearchResultRow(props: {
  message: ThreadMessage;
  query: string;
  author: string;
  onPick?: () => void;
}): JSX.Element {
  const text = () =>
    props.message.text || (props.message.media ? mediaLabel(props.message.media) : "");
  const content = (
    <>
      <span class="flex w-full items-center gap-2 text-meta">
        <span class="truncate font-medium text-text">{props.author}</span>
        <span class="ml-auto shrink-0 font-mono text-mono text-muted">
          {chatTime(at(props.message.at))}
        </span>
      </span>
      <span class="line-clamp-2 w-full text-row text-muted">
        <For each={matchParts(text(), props.query)}>
          {(part) =>
            part.match ? (
              <mark class="rounded-sm bg-accent/25 px-0.5 text-text">{part.text}</mark>
            ) : (
              part.text
            )
          }
        </For>
      </span>
    </>
  );
  return (
    <li>
      <Show
        when={props.onPick}
        fallback={<div class="flex flex-col items-start gap-0.5 px-3 py-2">{content}</div>}
      >
        {(pick) => (
          <button
            type="button"
            onClick={() => pick()()}
            class={`${rowStates} flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left`}
          >
            {content}
          </button>
        )}
      </Show>
    </li>
  );
}

/**
 * A search inside the open chat. A result already in the thread jumps there; an older one is
 * shown here, since the thread holds only the latest messages.
 */
function ChatSearch(props: {
  chatName: string;
  search: (query: string) => Promise<readonly ThreadMessage[]>;
  isLoaded: (id: string) => boolean;
  onPick: (id: string) => void;
  onClose: () => void;
}): JSX.Element {
  const [query, setQuery] = createSignal("");
  const [asked, setAsked] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(query, (text) => {
      clearTimeout(timer);
      timer = setTimeout(() => setAsked(text.trim()), SEARCH_DELAY_MS);
    }),
  );
  onCleanup(() => clearTimeout(timer));
  const [results] = createResource(asked, (text) => props.search(text));
  const author = (message: ThreadMessage) =>
    message.outgoing ? t("You") : (message.sender ?? props.chatName);
  return (
    <div class="relative shrink-0 border-b border-border px-4 py-1.5">
      <div class="flex items-center gap-2">
        <Search size={14} aria-hidden="true" class="shrink-0 text-muted" />
        <input
          {...NO_TEXT_ASSIST}
          ref={(input) => queueMicrotask(() => input.focus())}
          type="search"
          aria-label={t("Search in this chat")}
          placeholder={t("Search in this chat")}
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              props.onClose();
            }
          }}
          class="h-7 min-w-0 flex-1 bg-transparent text-body text-text placeholder:text-muted focus:outline-none [&::-webkit-search-cancel-button]:appearance-none"
        />
        <Show when={asked() && !results.error && results()}>
          {(found) => (
            <span role="status" class="shrink-0 font-mono text-mono text-muted">
              {found().length}
            </span>
          )}
        </Show>
        <button
          type="button"
          aria-label={t("Close the search")}
          title={t("Close the search")}
          onClick={() => props.onClose()}
          class={`${iconButton} size-7 shrink-0`}
        >
          <X size={14} />
        </button>
      </div>
      <Show when={asked()}>
        <div class="absolute inset-x-4 top-full z-20 mt-1 max-h-96 overflow-y-auto rounded-tile border border-border bg-elev-2 p-1 shadow-menu">
          <Show
            when={!results.error}
            fallback={
              <p role="alert" class="px-3 py-2 text-meta text-muted">
                {errorMessage(results.error, t("Couldn't search the chat."))}
              </p>
            }
          >
            <Show
              when={!results.loading}
              fallback={
                <p role="status" class="px-3 py-2 text-meta text-muted">
                  {t("Searching…")}
                </p>
              }
            >
              <Show
                when={results()?.length}
                fallback={<p class="px-3 py-2 text-meta text-muted">{t("No message matches.")}</p>}
              >
                <ul aria-label={t("Search results")}>
                  <For each={results()}>
                    {(message) => (
                      <SearchResultRow
                        message={message}
                        query={asked()}
                        author={author(message)}
                        onPick={
                          props.isLoaded(String(message.id))
                            ? () => props.onPick(String(message.id))
                            : undefined
                        }
                      />
                    )}
                  </For>
                </ul>
              </Show>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** An open chat: who it is with, its messages, and the composer; files dropped on it get sent. */
export function ChatPane(props: {
  chatKey: string;
  name: string;
  avatar: JSX.Element;
  typing: string | null;
  /** Who types, for the avatar beside the typing line; null when unknown. */
  typist?: string | null;
  /** "online", "last seen…": shown under the name; a group shows who wrote lately. */
  presence?: string | null;
  group: boolean;
  /** A group's size, when known. */
  members?: number | null;
  /** More entries for the "···" menu, after Search and the sidebar. */
  actions?: readonly ChatAction[];
  /** The official app that opens this chat, where calls are made; no call buttons without it. */
  callApp?: { name: string; open: () => Promise<unknown> } | null;
  bubbleStyle?: BubbleStyle;
  messages: readonly ThreadMessage[] | undefined;
  error: unknown;
  empty: string;
  top?: JSX.Element;
  onNearTop?: () => void;
  attachLabel: string;
  /** `replyTo` is the answered message's id. */
  onSend: (text: string, replyTo: string | number | null) => Promise<unknown>;
  /** Read once per send, so it must keep to the chat it was made for. */
  onSendFile: (path: string, caption: string) => Promise<unknown>;
  onSendVoice: (pcm: string) => Promise<unknown>;
  /** An empty `emoji` takes the user's reaction back. */
  onReact: (message: ThreadMessage, emoji: string) => Promise<unknown>;
  /** Without it, media show as a word. */
  loadMedia?: LoadMedia;
  /** Without it, media can't be opened or saved from the thread. */
  fetchMedia?: FetchMedia;
  /** The chat's messages holding a text, newest first. */
  onSearch: (query: string) => Promise<readonly ThreadMessage[]>;
}): JSX.Element {
  let pane: HTMLElement | undefined;
  const [replying, setReplying] = createSignal<ThreadQuote | null>(null);
  const [searching, setSearching] = createSignal(false);
  const [reveal, setReveal] = createSignal<{ id: string } | null>(null);
  createEffect(
    on(
      () => props.chatKey,
      () => {
        setReplying(null);
        setSearching(false);
      },
      { defer: true },
    ),
  );
  const subline = () => {
    if (props.presence || !props.group) return props.presence;
    const size = props.members ? t("{count} people", { count: props.members }) : "";
    return [size, recentSenders(props.messages ?? [])].filter(Boolean).join(" · ");
  };
  const menu = (): ChatAction[] => [
    { label: t("Search in this chat"), run: () => setSearching(true) },
    sidebarOpen()
      ? { label: t("Hide the sidebar"), run: () => setSidebarOpen(false) }
      : { label: t("Show the sidebar"), run: () => setSidebarOpen(true) },
    ...(props.actions ?? []),
  ];
  const replyAuthor = () => {
    const quote = replying();
    if (!quote) return null;
    const original = props.messages?.find((message) => message.id === quote.id);
    return quoteAuthor(quote, original, props.name, props.group);
  };
  const send = async (text: string) => {
    await props.onSend(text, replying()?.id ?? null);
    setReplying(null);
  };
  const react = (message: ThreadMessage, emoji: string) => {
    props
      .onReact(message, nextReaction(message, emoji))
      .catch((failure: unknown) => showError(failure, t("Couldn't react to the message.")));
  };
  return (
    <section
      ref={pane}
      aria-label={props.name}
      class="flex h-full min-w-0 flex-col"
      classList={{ "ring-2 ring-accent ring-inset": dropHover() !== null && dropHover() === pane }}
    >
      <header class="flex h-13 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <ShowSidebarButton />
        {props.avatar}
        <div class="flex min-w-0 flex-col">
          <h2 class="truncate text-body leading-tight font-semibold">{props.name}</h2>
          <Show when={subline()}>
            {(label) => <p class="truncate text-meta leading-tight text-muted">{label()}</p>}
          </Show>
        </div>
        <button
          type="button"
          aria-label={t("Search in this chat")}
          title={t("Search in this chat")}
          aria-pressed={searching()}
          onClick={() => setSearching((open) => !open)}
          class={`${iconButton} ml-auto size-7 shrink-0`}
        >
          <Search size={15} />
        </button>
        <Show when={props.callApp}>
          {(app) => {
            const call = () =>
              void app()
                .open()
                .catch((failure: unknown) =>
                  showError(failure, t("Couldn't open {app}.", { app: app().name })),
                );
            return (
              <>
                <button
                  type="button"
                  aria-label={t("Call in {app}", { app: app().name })}
                  title={t("Opens the chat in {app}, to call from there", { app: app().name })}
                  onClick={call}
                  class={`${iconButton} size-7 shrink-0`}
                >
                  <Phone size={15} />
                </button>
                <button
                  type="button"
                  aria-label={t("Video call in {app}", { app: app().name })}
                  title={t("Opens the chat in {app}, to start a video call from there", {
                    app: app().name,
                  })}
                  onClick={call}
                  class={`${iconButton} size-7 shrink-0`}
                >
                  <Video size={15} />
                </button>
              </>
            );
          }}
        </Show>
        <DropdownMenu>
          <DropdownMenu.Trigger
            aria-label={t("More options")}
            title={t("More options")}
            class={`${iconButton} size-7 shrink-0`}
          >
            <Ellipsis size={15} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class={menuContent}>
              <For each={menu()}>
                {(action) => (
                  <DropdownMenu.Item
                    class={menuItem}
                    disabled={action.disabled}
                    onSelect={action.run}
                  >
                    {action.label}
                  </DropdownMenu.Item>
                )}
              </For>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu>
      </header>
      <Show when={searching()}>
        <ChatSearch
          chatName={props.name}
          search={props.onSearch}
          isLoaded={(id) => props.messages?.some((message) => String(message.id) === id) ?? false}
          onPick={(id) => {
            setSearching(false);
            setReveal({ id });
          }}
          onClose={() => setSearching(false)}
        />
      </Show>
      <Thread
        chatKey={props.chatKey}
        chatName={props.name}
        messages={props.messages}
        error={props.error}
        group={props.group}
        bubbleStyle={props.bubbleStyle ?? {}}
        typing={props.typing}
        typist={props.typist ?? null}
        empty={props.empty}
        top={props.top}
        onNearTop={props.onNearTop}
        onReply={(message) => setReplying(asQuote(message))}
        onReact={react}
        loadMedia={props.loadMedia}
        fetchMedia={props.fetchMedia}
        reveal={reveal()}
      />
      <Composer
        chatKey={props.chatKey}
        chatName={props.name}
        attachLabel={props.attachLabel}
        dropTarget={() => pane}
        reply={replying()}
        replyAuthor={replyAuthor()}
        onCancelReply={() => setReplying(null)}
        onSend={send}
        onSendFile={props.onSendFile}
        onSendVoice={props.onSendVoice}
      />
    </section>
  );
}

/** The chat list's search: it keeps the chats whose name holds the text. */
export function ChatListSearch(props: {
  value: string;
  onInput: (query: string) => void;
  placeholder: string;
}): JSX.Element {
  return (
    <div class="relative shrink-0">
      <Search
        size={13}
        aria-hidden="true"
        class="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted"
      />
      <input
        {...NO_TEXT_ASSIST}
        type="search"
        aria-label={t("Search chats")}
        placeholder={props.placeholder}
        value={props.value}
        onInput={(event) => props.onInput(event.currentTarget.value)}
        class="h-7 w-full rounded-tile border border-border bg-elev-2 pr-2 pl-7.5 text-row text-text placeholder:text-muted focus:border-accent focus:outline-none [&::-webkit-search-cancel-button]:appearance-none"
      />
    </div>
  );
}

/** A row of the chat list: who, the last message or who is typing, when, and what is unread. */
export function ChatListRow(props: {
  name: string;
  avatar: JSX.Element;
  last: ThreadMessage | null | undefined;
  preview: string;
  group: boolean;
  typing: string | null;
  unread: number;
  muted: boolean;
}): JSX.Element {
  const unread = () => props.unread > 0;
  return (
    <div class="flex w-full min-w-0 items-center gap-2.5">
      {props.avatar}
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="flex items-center gap-1.5">
          <span
            class="truncate text-row text-text"
            classList={{ "font-semibold": unread(), "font-medium": !unread() }}
          >
            {props.name}
          </span>
          <Show when={props.last}>
            {(last) => (
              <span
                class="ml-auto shrink-0 font-mono text-mono"
                classList={{ "text-accent": unread(), "text-muted": !unread() }}
              >
                {chatTime(at(last().at))}
              </span>
            )}
          </Show>
        </div>
        <div class="flex items-center gap-2">
          <Show
            when={props.typing}
            fallback={
              <span class="truncate text-meta text-muted">
                <Show when={props.last && previewPrefix(props.last, props.group)}>
                  {(prefix) => <span>{prefix()} </span>}
                </Show>
                <span>{props.preview}</span>
              </span>
            }
          >
            {(label) => <span class="truncate text-meta text-accent">{label()}</span>}
          </Show>
          <span class="ml-auto flex shrink-0 items-center gap-1.5">
            <Show when={props.muted}>
              <BellOff size={11} role="img" aria-label={t("Muted")} class="text-muted" />
            </Show>
            <Show when={unread()}>
              <span class="flex min-w-4 items-center justify-center rounded-full bg-accent px-1 font-mono text-[0.625rem] leading-4 font-medium text-accent-contrast">
                {props.unread > 99 ? "99+" : props.unread}
              </span>
            </Show>
          </span>
        </div>
      </div>
    </div>
  );
}
