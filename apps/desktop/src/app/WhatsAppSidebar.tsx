import { type JSX, Show } from "solid-js";
import type { WhatsAppChat } from "../bindings";
import { t } from "../i18n";
import { List } from "../ui/List";
import { loadState, ready } from "./blocks";
import { relativeTime } from "./time-groups";
import { WhatsAppAvatar } from "./WhatsAppAvatar";
import {
  at,
  setWhatsAppChat,
  useWhatsAppChats,
  whatsappChat,
  whatsappPreview,
  whatsappTypingLabel,
} from "./whatsapp";

function ChatRow(props: { chat: WhatsAppChat }): JSX.Element {
  return (
    <div class="flex w-full min-w-0 items-center gap-2.5">
      <WhatsAppAvatar chat={props.chat} size={32} />
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="flex items-center gap-2">
          <span class="truncate font-medium">{props.chat.name}</span>
          <Show when={props.chat.last}>
            {(last) => (
              <span class="ml-auto shrink-0 text-xs text-muted">{relativeTime(at(last().at))}</span>
            )}
          </Show>
        </div>
        <div class="flex items-center gap-2">
          <Show
            when={whatsappTypingLabel(props.chat)}
            fallback={
              <span class="truncate text-xs text-muted">
                {props.chat.last ? whatsappPreview(props.chat.last) : ""}
              </span>
            }
          >
            {(label) => <span class="truncate text-xs text-accent italic">{label()}</span>}
          </Show>
          <Show when={props.chat.unread > 0}>
            <span
              class="ml-auto flex min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[0.625rem] leading-4 font-medium"
              classList={{
                "bg-accent text-accent-contrast": !props.chat.muted,
                "bg-elev-2 text-muted": props.chat.muted,
              }}
            >
              {props.chat.unread > 99 ? "99+" : props.chat.unread}
            </span>
          </Show>
        </div>
      </div>
    </div>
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
