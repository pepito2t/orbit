import { createSignal, type JSX, Show } from "solid-js";
import type { TelegramChat } from "../bindings";
import { t } from "../i18n";
import { List } from "../ui/List";
import { loadState, ready } from "./blocks";
import { ChatListRow, ChatListSearch } from "./MessageThread";
import { chatMatches } from "./messaging";
import { NewChatDialog } from "./NewChatDialog";
import { TelegramAvatar } from "./TelegramAvatar";
import {
  messagePreview,
  setTelegramChat,
  telegramChat,
  typingLabel,
  useTelegramChats,
} from "./telegram";

function ChatRow(props: { chat: TelegramChat }): JSX.Element {
  return (
    <ChatListRow
      name={props.chat.name}
      avatar={<TelegramAvatar chat={props.chat} size={32} />}
      last={props.chat.last}
      preview={props.chat.last ? messagePreview(props.chat.last) : ""}
      group={(props.chat.id ?? 0) < 0}
      typing={typingLabel(props.chat)}
      unread={props.chat.unread}
      muted={props.chat.muted}
    />
  );
}

/** The Telegram sidebar: the chat list. */
export function TelegramSidebar(): JSX.Element {
  const { signedIn, chats, refetch } = useTelegramChats();
  const [query, setQuery] = createSignal("");
  const items = () => (ready(chats) ?? []).filter((chat) => chatMatches(chat.name, query()));
  const select = (index: number) => setTelegramChat(items()[index]?.id ?? null);
  return (
    <Show when={signedIn()}>
      <ChatListSearch value={query()} onInput={setQuery} placeholder={t("Search")} />
      <NewChatDialog messenger="telegram" />
      <div class="-mx-2 min-h-0 flex-1">
        <List
          items={items()}
          {...loadState(chats, refetch)}
          label={t("Chats")}
          rowHeight={52}
          selectedIndex={items().findIndex((chat) => chat.id === telegramChat())}
          onSelect={select}
          onOpen={select}
          renderRow={(chat) => <ChatRow chat={chat} />}
          empty={
            <Show when={chats.state === "ready"}>
              <p class="p-6 text-center text-muted">
                {query().trim() ? t("No chat matches.") : t("No chats yet.")}
              </p>
            </Show>
          }
        />
      </div>
    </Show>
  );
}
