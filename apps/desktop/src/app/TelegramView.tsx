import { createEffect, createMemo, createResource, type JSX, Show } from "solid-js";
import { commands, type TelegramChat } from "../bindings";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { ready } from "./blocks";
import { ChatPane, ChatPlaceholder, useWindowFocused } from "./MessageThread";
import { focusPaneIfIdle } from "./state";
import { TelegramAvatar } from "./TelegramAvatar";
import { telegramChat, telegramMessagesVersion, typingLabel, useTelegramChats } from "./telegram";

function TelegramChatPane(props: { chat: TelegramChat }): JSX.Element {
  // A memo: the chat list reloads with new objects, and only a new id should reload messages.
  const id = createMemo(() => props.chat.id ?? 0);
  const [messages] = createResource(
    () => ({ chat: id(), version: telegramMessagesVersion() }),
    async ({ chat }) => ({ chat, list: await commands.telegramMessages(chat) }),
  );
  // The resource keeps the last chat's messages while the next one loads: show those only.
  const shown = () => {
    const loaded = ready(messages);
    return loaded?.chat === id() ? loaded.list : undefined;
  };
  // Read only while the user can see it: Telegram tells the sender.
  const windowFocused = useWindowFocused();

  createEffect(() => {
    if (props.chat.unread > 0 && windowFocused()) {
      commands
        .telegramMarkRead(id())
        .catch((error: unknown) => console.warn("cannot mark the chat read", error));
    }
  });

  return (
    <ChatPane
      chatKey={`telegram:${id()}`}
      name={props.chat.name}
      avatar={<TelegramAvatar chat={props.chat} size={30} />}
      typing={typingLabel(props.chat)}
      group={id() < 0}
      messages={shown()}
      error={messages.error}
      empty={t("No messages yet.")}
      attachLabel={t("Attach a file")}
      onSend={(text, replyTo) =>
        commands.telegramSend(id(), text, replyTo === null ? null : Number(replyTo))
      }
      onSendFile={(path, caption) => commands.telegramSendFile(id(), path, caption)}
      onReact={(message, emoji) => commands.telegramReact(id(), Number(message.id), emoji)}
      loadMedia={(message) => commands.telegramMedia(id(), Number(message.id))}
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
          <ChatPlaceholder>
            <p>{t("Connect your Telegram account to read and answer your chats here.")}</p>
            <button type="button" class={smallButton} onClick={() => openApps("telegram")}>
              {t("Connect Telegram")}
            </button>
          </ChatPlaceholder>
        </Show>
      }
    >
      <Show
        when={open()}
        fallback={
          <ChatPlaceholder>
            <p>{t("Pick a chat to read it.")}</p>
          </ChatPlaceholder>
        }
      >
        {(chat) => <TelegramChatPane chat={chat()} />}
      </Show>
    </Show>
  );
}
