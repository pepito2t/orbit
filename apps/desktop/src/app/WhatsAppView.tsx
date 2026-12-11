import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import Paperclip from "lucide-solid/icons/paperclip";
import SendHorizontal from "lucide-solid/icons/send-horizontal";
import {
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import {
  commands,
  type HandedFile,
  type WhatsAppChat,
  type WhatsAppHistoryEnd,
  type WhatsAppMessage,
} from "../bindings";
import { intlLocale, t } from "../i18n";
import { iconButton, NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { AttachmentPreview, createPendingFiles } from "./AttachmentPreview";
import { ready } from "./blocks";
import { dropHover, dropZone } from "./drop";
import { errorMessage } from "./errors";
import { focusPaneIfIdle, setSidebarOpen, showError, sidebarOpen } from "./state";
import { WhatsAppAvatar } from "./WhatsAppAvatar";
import {
  at,
  mediaLabel,
  useWhatsAppChats,
  whatsappChat,
  whatsappMessagesVersion,
  whatsappTypingLabel,
} from "./whatsapp";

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

function Bubble(props: { message: WhatsAppMessage; group: boolean }): JSX.Element {
  const time = () =>
    new Intl.DateTimeFormat(intlLocale(), { hour: "2-digit", minute: "2-digit" }).format(
      at(props.message.at),
    );
  return (
    <div
      class="flex max-w-[75%] flex-col gap-0.5 rounded-2xl px-3 py-1.5"
      classList={{
        "self-end bg-accent/15": props.message.outgoing,
        "self-start bg-elev-2": !props.message.outgoing,
      }}
    >
      <Show when={props.group && props.message.sender}>
        <span class="text-xs font-medium text-accent">{props.message.sender}</span>
      </Show>
      <Show when={props.message.media}>
        {(media) => <span class="text-xs text-muted italic">{mediaLabel(media())}</span>}
      </Show>
      <Show when={props.message.text}>
        <p class="break-words whitespace-pre-wrap">{props.message.text}</p>
      </Show>
      <span class="self-end text-[0.625rem] text-muted">{time()}</span>
    </div>
  );
}

function Composer(props: {
  chat: string;
  name: string;
  dropTarget: () => HTMLElement | undefined;
}): JSX.Element {
  const [text, setText] = createSignal("");
  const [sending, setSending] = createSignal(false);
  const files = createPendingFiles();
  /** Each file goes in turn; the composer's text is the first one's caption. */
  const sendFiles = async (handed: HandedFile[]) => {
    files.close();
    if (sending()) return;
    setSending(true);
    try {
      let caption = text().trim();
      for (const file of handed) {
        await commands.whatsappSendFile(props.chat, file.path, caption);
        if (caption) {
          caption = "";
          setText("");
        }
      }
    } catch (failure) {
      showError(failure, t("Couldn't send the file."));
    } finally {
      setSending(false);
    }
  };
  onMount(() => {
    const target = props.dropTarget();
    if (target) dropZone(target, (paths) => void files.review(commands.droppedFiles(paths)));
  });
  const send = async () => {
    const message = text().trim();
    if (!message || sending()) return;
    setSending(true);
    try {
      await commands.whatsappSend(props.chat, message);
      setText("");
    } catch (failure) {
      showError(failure, t("Couldn't send the message."));
    } finally {
      setSending(false);
    }
  };
  return (
    <div class="flex items-end gap-2 border-t border-border p-2">
      <button
        type="button"
        aria-label={t("Send a photo or file")}
        title={t("Send a photo or file")}
        disabled={sending()}
        onClick={() => void files.review(commands.pickFiles())}
        class={`${iconButton} size-8 shrink-0`}
      >
        <Paperclip size={15} />
      </button>
      <textarea
        {...NO_TEXT_ASSIST}
        aria-label={t("Message")}
        placeholder={t("Write a message…")}
        rows={1}
        value={text()}
        onInput={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
        class="block max-h-40 min-h-8 flex-1 resize-none rounded-md border border-border bg-bg px-2.5 py-1.5 text-text placeholder:text-muted focus:border-accent focus:outline-none"
      />
      <button
        type="button"
        aria-label={t("Send")}
        title={t("Send")}
        disabled={!text().trim() || sending()}
        onClick={() => void send()}
        class="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-contrast disabled:bg-elev-2 disabled:text-muted"
      >
        <SendHorizontal size={15} />
      </button>
      <AttachmentPreview
        files={files.pending()}
        chatName={props.name}
        caption={text().trim()}
        onSend={(handed) => void sendFiles(handed)}
        onCancel={files.close}
      />
    </div>
  );
}

/** How close to the top, in pixels, scrolling starts loading older messages. */
const OLDER_THRESHOLD = 40;

/** The top of a chat: loading older messages, why there are none, or a button to ask. */
function OlderRow(props: {
  loading: boolean;
  end: WhatsAppHistoryEnd | null;
  onLoad: () => void;
}): JSX.Element {
  return (
    <div class="flex flex-col items-center gap-1 py-1 text-xs text-muted">
      <Switch>
        <Match when={props.loading}>
          <span role="status">{t("Loading older messages…")}</span>
        </Match>
        <Match when={props.end === "start"}>
          <span>{t("Start of the conversation")}</span>
        </Match>
        <Match when={true}>
          <Show when={props.end === "offline"}>
            <span role="status">{t("Your phone needs to be online to fetch older messages.")}</span>
          </Show>
          <button type="button" class={smallButton} onClick={() => props.onLoad()}>
            {t("Load older messages")}
          </button>
        </Match>
      </Switch>
    </div>
  );
}

function ChatPane(props: { chat: WhatsAppChat }): JSX.Element {
  let scroller: HTMLDivElement | undefined;
  let pane: HTMLElement | undefined;
  // A memo: the chat list reloads with new objects, and only a new id should reload messages.
  const id = createMemo(() => props.chat.id);
  const [messages] = createResource(
    () => ({ chat: id(), version: whatsappMessagesVersion() }),
    ({ chat }) => commands.whatsappMessages(chat),
  );
  /** Where the reader is, from the bottom; null while they follow the latest messages. */
  let fromBottom: number | null = null;
  const [older, setOlder] = createSignal<WhatsAppMessage[]>([]);
  const [loadingOlder, setLoadingOlder] = createSignal(false);
  const [end, setEnd] = createSignal<WhatsAppHistoryEnd | null>(null);
  createEffect(
    on(
      id,
      () => {
        fromBottom = null;
        setOlder([]);
        setEnd(null);
      },
      { defer: true },
    ),
  );
  /** Older pages, then the latest messages; a message in both shows once. */
  const shown = createMemo(() => {
    const latest = ready(messages) ?? [];
    const known = new Set(latest.map((message) => message.id));
    return [...older().filter((message) => !known.has(message.id)), ...latest];
  });
  const loadOlder = async () => {
    if (loadingOlder() || end() === "start") return;
    const chat = id();
    setLoadingOlder(true);
    try {
      const page = await commands.whatsappOlder(chat, shown()[0]?.id ?? null);
      if (chat !== id()) return;
      // Kept from the bottom: what was on screen stays put while older messages go above it.
      const kept = scroller ? scroller.scrollHeight - scroller.scrollTop : 0;
      batch(() => {
        setOlder((current) => [...page.messages, ...current]);
        setEnd(page.end);
        setLoadingOlder(false);
      });
      if (scroller) scroller.scrollTop = scroller.scrollHeight - kept;
    } catch (failure) {
      showError(failure, t("Couldn't load older messages."));
    } finally {
      setLoadingOlder(false);
    }
  };
  const group = () => props.chat.group;
  // Read only while the user can see it: WhatsApp tells the sender.
  const [windowFocused, setWindowFocused] = createSignal(document.hasFocus());
  onMount(() => {
    const focus = () => setWindowFocused(true);
    const blur = () => setWindowFocused(false);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    onCleanup(() => {
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    });
  });

  createEffect(
    on(
      () => ready(messages),
      (loaded) => {
        if (loaded) {
          queueMicrotask(() => {
            if (!scroller) return;
            scroller.scrollTop =
              fromBottom === null ? scroller.scrollHeight : scroller.scrollHeight - fromBottom;
          });
        }
      },
    ),
  );

  // Online in this chat only while it is on screen: its typing shows, and the phone keeps
  // notifying otherwise.
  const watch = (chat: string | null) =>
    commands
      .whatsappWatch(chat)
      .catch((error: unknown) => console.warn("cannot follow the WhatsApp chat", error));
  createEffect(() => void watch(windowFocused() ? id() : null));
  onCleanup(() => void watch(null));

  createEffect(() => {
    if (props.chat.unread > 0 && windowFocused()) {
      commands
        .whatsappMarkRead(id())
        .catch((error: unknown) => console.warn("cannot mark the chat read", error));
    }
  });

  return (
    <section
      ref={pane}
      aria-label={props.chat.name}
      class="flex h-full min-w-0 flex-col"
      classList={{ "ring-2 ring-accent ring-inset": dropHover() !== null && dropHover() === pane }}
    >
      <header class="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-4">
        <ShowSidebarButton />
        <WhatsAppAvatar chat={props.chat} size={26} />
        <h2 class="truncate font-medium">{props.chat.name}</h2>
      </header>
      <div
        ref={scroller}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          const following = scrollHeight - scrollTop - clientHeight <= OLDER_THRESHOLD;
          fromBottom = following ? null : scrollHeight - scrollTop;
          if (ready(messages) && scrollTop <= OLDER_THRESHOLD) void loadOlder();
        }}
        class="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-4"
      >
        <Show when={messages.error}>
          <p role="alert" class="m-auto text-muted">
            {errorMessage(messages.error, t("Couldn't load the messages."))}
          </p>
        </Show>
        <Show when={ready(messages)}>
          <OlderRow loading={loadingOlder()} end={end()} onLoad={() => void loadOlder()} />
        </Show>
        <Show when={ready(messages) && shown().length === 0 && !loadingOlder()}>
          <p class="m-auto text-center text-muted">{t("No messages on this computer yet.")}</p>
        </Show>
        <For each={shown()}>{(message) => <Bubble message={message} group={group()} />}</For>
      </div>
      <p aria-live="polite" class="h-5 shrink-0 truncate px-4 text-xs text-muted italic">
        {whatsappTypingLabel(props.chat) ?? ""}
      </p>
      <Composer chat={id()} name={props.chat.name} dropTarget={() => pane} />
    </section>
  );
}

/** The WhatsApp module: the open chat; the chat list lives in the sidebar. */
export function WhatsAppView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const { status, signedIn, chats } = useWhatsAppChats();
  const open = () => (ready(chats) ?? []).find((chat) => chat.id === whatsappChat());

  createEffect(() => {
    if (chats.state === "ready" && props.focused) {
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
    }
  });

  return (
    <Show
      when={signedIn()}
      fallback={
        <Show when={status.state === "ready"}>
          <div class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-muted">
            <p>{t("Link your WhatsApp account to read and answer your chats here.")}</p>
            <button type="button" class={smallButton} onClick={() => openApps("whatsapp")}>
              {t("Link WhatsApp")}
            </button>
          </div>
        </Show>
      }
    >
      <Show
        when={open()}
        fallback={
          <div class="flex h-full flex-col">
            <div class="flex h-12 shrink-0 items-center px-4">
              <ShowSidebarButton />
            </div>
            <p class="m-auto p-6 text-muted">{t("Pick a chat to read it.")}</p>
          </div>
        }
      >
        {(chat) => <ChatPane chat={chat()} />}
      </Show>
    </Show>
  );
}
