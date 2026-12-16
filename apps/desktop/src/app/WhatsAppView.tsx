import {
  batch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  type JSX,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import {
  commands,
  type WhatsAppChat,
  type WhatsAppHistoryEnd,
  type WhatsAppMessage,
} from "../bindings";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { ready } from "./blocks";
import { ChatPane, ChatPlaceholder, useWindowFocused } from "./MessageThread";
import { callApp, presenceLabel, whatsappChatLink } from "./messaging";
import { focusPaneIfIdle, showError } from "./state";
import { WhatsAppAvatar } from "./WhatsAppAvatar";
import {
  archiveLabel,
  archiveWhatsAppChat,
  useWhatsAppChats,
  whatsappChat,
  whatsappMessagesVersion,
  whatsappPresence,
  whatsappTypingLabel,
  whatsappTypist,
} from "./whatsapp";

/** The top of a chat: loading older messages, why there are none, or a button to ask. */
function OlderRow(props: {
  loading: boolean;
  end: WhatsAppHistoryEnd | null;
  onLoad: () => void;
}): JSX.Element {
  return (
    <div class="flex flex-col items-center gap-1.5 py-2 text-meta text-muted">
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

function WhatsAppChatPane(props: { chat: WhatsAppChat }): JSX.Element {
  // A memo: the chat list reloads with new objects, and only a new id should reload messages.
  const id = createMemo(() => props.chat.id);
  const [messages] = createResource(
    () => ({ chat: id(), version: whatsappMessagesVersion() }),
    async ({ chat }) => ({ chat, list: await commands.whatsappMessages(chat) }),
  );
  // The resource keeps the last chat's messages while the next one loads: show those only.
  const latest = createMemo(() => {
    const loaded = ready(messages);
    return loaded?.chat === id() ? loaded.list : undefined;
  });
  const [older, setOlder] = createSignal<WhatsAppMessage[]>([]);
  const [loadingOlder, setLoadingOlder] = createSignal(false);
  const [end, setEnd] = createSignal<WhatsAppHistoryEnd | null>(null);
  createEffect(
    on(
      id,
      () => {
        setOlder([]);
        setEnd(null);
        setLoadingOlder(false);
      },
      { defer: true },
    ),
  );
  // The latest window drops its oldest message for each new one: once older pages are shown,
  // keep what leaves it, or a gap opens between the pages and the window.
  createEffect(
    on(latest, (list, previous) => {
      if (!list || !previous || older().length === 0) return;
      const kept = new Set(list.map((message) => message.id));
      const left = previous.filter((message) => !kept.has(message.id));
      if (left.length === 0) return;
      setOlder((current) => {
        const merged = new Map([...current, ...left].map((message) => [message.id, message]));
        return [...merged.values()].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
      });
    }),
  );
  /** Older pages, then the latest messages; a message in both shows once. */
  const shown = createMemo(() => {
    const list = latest() ?? [];
    const known = new Set(list.map((message) => message.id));
    return [...older().filter((message) => !known.has(message.id)), ...list];
  });
  const loadOlder = async () => {
    if (loadingOlder() || end() === "start") return;
    const chat = id();
    setLoadingOlder(true);
    try {
      const page = await commands.whatsappOlder(chat, shown()[0]?.id ?? null);
      if (chat !== id()) return;
      batch(() => {
        setOlder((current) => [...page.messages, ...current]);
        setEnd(page.end);
      });
    } catch (failure) {
      showError(failure, t("Couldn't load older messages."));
    } finally {
      if (chat === id()) setLoadingOlder(false);
    }
  };
  const presence = () => {
    const current = whatsappPresence(props.chat);
    return current ? presenceLabel(current) : null;
  };
  // Read only while the user can see it: WhatsApp tells the sender.
  const windowFocused = useWindowFocused();

  // Online in this chat only while it is on screen: its typing shows, and the phone keeps
  // notifying otherwise.
  const watch = (chat: string | null) =>
    commands
      .whatsappWatch(chat)
      .catch((error: unknown) => console.warn("cannot follow the WhatsApp chat", error));
  createEffect(() => void watch(windowFocused() ? id() : null));
  onCleanup(() => void watch(null));

  const markRead = () =>
    commands
      .whatsappMarkRead(id())
      .catch((error: unknown) => console.warn("cannot mark the chat read", error));
  createEffect(() => {
    if (props.chat.unread > 0 && windowFocused()) void markRead();
  });

  const sendFileTo = (chat: string) => (path: string, caption: string) =>
    commands.whatsappSendFile(chat, path, caption);

  return (
    <ChatPane
      chatKey={`whatsapp:${id()}`}
      name={props.chat.name}
      avatar={<WhatsAppAvatar chat={props.chat} size={32} />}
      typing={whatsappTypingLabel(props.chat)}
      typist={whatsappTypist(props.chat)}
      members={props.chat.members}
      callApp={callApp("WhatsApp", whatsappChatLink(id()))}
      actions={[
        { label: t("Mark as read"), run: markRead, disabled: props.chat.unread === 0 },
        { label: archiveLabel(props.chat), run: () => void archiveWhatsAppChat(props.chat) },
        { label: t("Account settings…"), run: () => openApps("whatsapp") },
      ]}
      presence={presence()}
      group={props.chat.group}
      bubbleStyle={{ quoteAbove: true }}
      messages={latest() ? shown() : undefined}
      error={messages.error}
      empty={t("No messages on this computer yet.")}
      top={<OlderRow loading={loadingOlder()} end={end()} onLoad={() => void loadOlder()} />}
      onNearTop={() => void loadOlder()}
      attachLabel={t("Send a photo or file")}
      onSend={(text, replyTo) =>
        commands.whatsappSend(id(), text, replyTo === null ? null : String(replyTo))
      }
      onSendFile={sendFileTo(id())}
      onSendVoice={(pcm) => commands.whatsappSendVoice(id(), pcm)}
      onReact={(message, emoji) => commands.whatsappReact(id(), String(message.id), emoji)}
      loadMedia={(message) => commands.whatsappMedia(id(), String(message.id))}
      fetchMedia={(message) => commands.whatsappMediaFile(id(), String(message.id))}
      onSearch={(query) => commands.whatsappSearch(id(), query)}
    />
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
          <ChatPlaceholder
            title={t("Link your WhatsApp account to read and answer your chats here.")}
            action={{ label: t("Link WhatsApp"), run: () => openApps("whatsapp") }}
          />
        </Show>
      }
    >
      <Show when={open()} fallback={<ChatPlaceholder title={t("Pick a chat to read it.")} />}>
        {(chat) => <WhatsAppChatPane chat={chat()} />}
      </Show>
    </Show>
  );
}
