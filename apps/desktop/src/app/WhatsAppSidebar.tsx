import { type JSX, Show } from "solid-js";
import type { WhatsAppChat } from "../bindings";
import { t } from "../i18n";
import { List } from "../ui/List";
import { loadState, ready } from "./blocks";
import { ChatListRow } from "./MessageThread";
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
      avatar={<WhatsAppAvatar chat={props.chat} size={36} />}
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
  const items = () => ready(chats) ?? [];
  const select = (index: number) => setWhatsAppChat(items()[index]?.id ?? null);
  return (
    <Show when={signedIn()}>
      <div class="-mx-2 min-h-0 flex-1">
        <List
          items={items()}
          {...loadState(chats, refetch)}
          label={t("Chats")}
          rowHeight={56}
          selectedIndex={items().findIndex((chat) => chat.id === whatsappChat())}
          onSelect={select}
          onOpen={select}
          renderRow={(chat) => <ChatRow chat={chat} />}
          empty={
            <Show when={chats.state === "ready"}>
              <p class="p-6 text-center text-muted">{t("No chats yet.")}</p>
            </Show>
          }
        />
      </div>
    </Show>
  );
}
