import { createEffect, createMemo, createResource, type JSX, Show } from "solid-js";
import { commands, type TelegramChat } from "../bindings";
import { t } from "../i18n";
import { openApps } from "./AppsSettings";
import { ready } from "./blocks";
import { ChatPane, ChatPlaceholder, useWindowFocused } from "./MessageThread";
import { callApp, presenceLabel, telegramChatLink } from "./messaging";
import { focusPaneIfIdle } from "./state";
import { TelegramAvatar } from "./TelegramAvatar";
import {
  telegramChat,
  telegramMessagesVersion,
  telegramPresence,
  typingLabel,
  typist,
  useTelegramChats,
} from "./telegram";

function TelegramChatPane(props: { chat: TelegramChat }): JSX.Element {
  // A memo: the chat list reloads with new objects, and only a new id should reload messages.
  const id = createMemo(() => props.chat.id ?? 0);
  const [messages] = createResource(
    () => ({ chat: id(), version: telegramMessagesVersion() }),
    async ({ chat }) => ({ chat, list: await commands.telegramMessages(chat) }),
  );
  // The resource keeps the last chat's messages while the next one loads: show those only.
  // Telegram says how far the other side read; it has no "delivered".
  const shown = () => {
    const loaded = ready(messages);
    if (loaded?.chat !== id()) return undefined;
    return loaded.list.map((message) =>
      message.outgoing
        ? {
            ...message,
            status: message.id <= props.chat.read_outbox ? ("read" as const) : ("sent" as const),
          }
        : message,
    );
  };
  const presence = () => {
    const current = telegramPresence(props.chat);
    return current ? presenceLabel(current) : null;
  };
  // Read only while the user can see it: Telegram tells the sender.
  const windowFocused = useWindowFocused();

  const markRead = () =>
    commands
      .telegramMarkRead(id())
      .catch((error: unknown) => console.warn("cannot mark the chat read", error));
  createEffect(() => {
    if (props.chat.unread > 0 && windowFocused()) void markRead();
  });

  const sendFileTo = (chat: number) => (path: string, caption: string) =>
    commands.telegramSendFile(chat, path, caption);

  return (
    <ChatPane
      chatKey={`telegram:${id()}`}
      name={props.chat.name}
      avatar={<TelegramAvatar chat={props.chat} size={32} />}
      typing={typingLabel(props.chat)}
      typist={typist(props.chat)}
      members={props.chat.members}
      callApp={callApp("Telegram", telegramChatLink(props.chat))}
      actions={[
        { label: t("Mark as read"), run: markRead, disabled: props.chat.unread === 0 },
        { label: t("Account settings…"), run: () => openApps("telegram") },
      ]}
      presence={presence()}
      group={id() < 0}
      bubbleStyle={{ timeInside: true }}
      messages={shown()}
      error={messages.error}
      empty={t("No messages yet.")}
      attachLabel={t("Attach a file")}
      onSend={(text, replyTo) =>
        commands.telegramSend(id(), text, replyTo === null ? null : Number(replyTo))
      }
      onSendFile={sendFileTo(id())}
      onSendVoice={(pcm) => commands.telegramSendVoice(id(), pcm)}
      onReact={(message, emoji) => commands.telegramReact(id(), Number(message.id), emoji)}
      loadMedia={(message) => commands.telegramMedia(id(), Number(message.id))}
      fetchMedia={(message) => commands.telegramMediaFile(id(), Number(message.id))}
      onSearch={(query) => commands.telegramSearch(id(), query)}
    />
  );
}

/** The Telegram module: the open chat; the chat list lives in the sidebar. */
export function TelegramView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  const { status, signedIn, chats } = useTelegramChats();
  const open = () => (ready(chats) ?? []).find((chat) => chat.id === telegramChat());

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
            title={t("Connect your Telegram account to read and answer your chats here.")}
            action={{ label: t("Connect Telegram"), run: () => openApps("telegram") }}
          />
        </Show>
      }
    >
      <Show when={open()} fallback={<ChatPlaceholder title={t("Pick a chat to read it.")} />}>
        {(chat) => <TelegramChatPane chat={chat()} />}
      </Show>
    </Show>
  );
}
