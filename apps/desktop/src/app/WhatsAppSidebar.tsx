import { createSignal, type JSX, Show } from "solid-js";
import type { WhatsAppChat } from "../bindings";
import { t } from "../i18n";
import { List } from "../ui/List";
import { loadState, ready } from "./blocks";
import { ChatListRow, ChatListSearch } from "./MessageThread";
import { chatMatches } from "./messaging";
import { NewChatDialog } from "./NewChatDialog";
import { WhatsAppAvatar } from "./WhatsAppAvatar";
import {
  setWhatsAppChat,
  useWhatsAppChats,
  whatsappChat,
  whatsappPreview,
  whatsappTypingLabel,
} from "./whatsapp";

function ChatRow(props: { chat: WhatsAppChat }): JSX.Element {
  return (
    <ChatListRow
      name={props.chat.name}
      avatar={<WhatsAppAvatar chat={props.chat} size={32} />}
      last={props.chat.last}
      preview={props.chat.last ? whatsappPreview(props.chat.last) : ""}
      group={props.chat.group}
      typing={whatsappTypingLabel(props.chat)}
      unread={props.chat.unread}
      muted={props.chat.muted}
    />
  );
}

/** The WhatsApp sidebar: the chat list. */
export function WhatsAppSidebar(): JSX.Element {
  const { signedIn, chats, refetch } = useWhatsAppChats();
  const [query, setQuery] = createSignal("");
  const items = () => (ready(chats) ?? []).filter((chat) => chatMatches(chat.name, query()));
  const select = (index: number) => setWhatsAppChat(items()[index]?.id ?? null);
  return (
    <Show when={signedIn()}>
      <ChatListSearch
        value={query()}
        onInput={setQuery}
        placeholder={t("Search or start a chat")}
      />
      <NewChatDialog messenger="whatsapp" />
      <div class="-mx-2 min-h-0 flex-1">
        <List
          items={items()}
          {...loadState(chats, refetch)}
          label={t("Chats")}
          rowHeight={52}
          selectedIndex={items().findIndex((chat) => chat.id === whatsappChat())}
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
