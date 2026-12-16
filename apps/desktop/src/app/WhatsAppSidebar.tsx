import Archive from "lucide-solid/icons/archive";
import ArrowLeft from "lucide-solid/icons/arrow-left";
import { createSignal, type JSX, Show } from "solid-js";
import type { WhatsAppChat } from "../bindings";
import { t } from "../i18n";
import { List } from "../ui/List";
import { RowMenu } from "../ui/RowMenu";
import { loadState, ready } from "./blocks";
import { ChatListRow, ChatListSearch } from "./MessageThread";
import { chatMatches } from "./messaging";
import { NewChatDialog } from "./NewChatDialog";
import { WhatsAppAvatar } from "./WhatsAppAvatar";
import {
  archiveLabel,
  archiveWhatsAppChat,
  setWhatsAppChat,
  useWhatsAppChats,
  whatsappChat,
  whatsappPreview,
  whatsappTypingLabel,
} from "./whatsapp";

function ChatRow(props: { chat: WhatsAppChat }): JSX.Element {
  return (
    <div data-row-key={props.chat.id} class="flex h-full w-full min-w-0 items-center">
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
    </div>
  );
}

/** Above the chats: opens the archived ones, then leads back. Its count is, as in WhatsApp, how
 * many archived chats have unread messages. */
function ArchivedRow(props: { open: boolean; unread: number; onToggle: () => void }): JSX.Element {
  const label = () => {
    if (props.open) return t("Back to all chats");
    return props.unread > 0
      ? t("Archived, unread chats: {count}", { count: props.unread })
      : t("Archived");
  };
  return (
    <button
      type="button"
      aria-label={label()}
      title={label()}
      onClick={() => props.onToggle()}
      class="flex h-9 shrink-0 items-center gap-2.5 rounded-key px-2 text-left text-row font-medium text-text hover:bg-hover"
    >
      <span class="flex w-8 shrink-0 justify-center text-muted">
        <Show when={props.open} fallback={<Archive size={15} aria-hidden="true" />}>
          <ArrowLeft size={15} aria-hidden="true" />
        </Show>
      </span>
      {t("Archived")}
      <Show when={!props.open && props.unread > 0}>
        <span class="ml-auto font-mono text-mono text-accent">{props.unread}</span>
      </Show>
    </button>
  );
}

/** The WhatsApp sidebar: the chat list. */
export function WhatsAppSidebar(): JSX.Element {
  const { signedIn, chats, refetch } = useWhatsAppChats();
  const [query, setQuery] = createSignal("");
  const [browsing, setBrowsing] = createSignal(false);
  const all = () => ready(chats) ?? [];
  const archived = () => all().filter((chat) => chat.archived);
  const current = () => all().filter((chat) => !chat.archived);
  const searching = () => query().trim() !== "";
  const inArchive = () => browsing() && archived().length > 0;
  const items = () =>
    searching()
      ? [...current(), ...archived()].filter((chat) => chatMatches(chat.name, query()))
      : inArchive()
        ? archived()
        : current();
  const menuFor = (id: string) => {
    const chat = all().find((chat) => chat.id === id);
    return chat ? [[{ label: archiveLabel(chat), run: () => void archiveWhatsAppChat(chat) }]] : [];
  };
  const select = (index: number) => setWhatsAppChat(items()[index]?.id ?? null);
  return (
    <Show when={signedIn()}>
      <ChatListSearch
        value={query()}
        onInput={setQuery}
        placeholder={t("Search or start a chat")}
      />
      <NewChatDialog messenger="whatsapp" />
      <Show when={archived().length > 0 && !searching()}>
        <ArchivedRow
          open={inArchive()}
          unread={archived().filter((chat) => chat.unread > 0).length}
          onToggle={() => setBrowsing(!inArchive())}
        />
      </Show>
      <RowMenu class="-mx-2 min-h-0 flex-1" itemsFor={menuFor}>
        <List
          items={items()}
          {...loadState(chats, refetch)}
          label={t("Chats")}
          rowHeight={52}
          sectionOf={(chat) => (searching() && chat.archived ? t("Archived") : undefined)}
          selectedIndex={items().findIndex((chat) => chat.id === whatsappChat())}
          onSelect={select}
          onOpen={select}
          renderRow={(chat) => <ChatRow chat={chat} />}
          empty={
            <Show when={chats.state === "ready"}>
              <p class="p-6 text-center text-muted">
                {searching() ? t("No chat matches.") : t("No chats yet.")}
              </p>
            </Show>
          }
        />
      </RowMenu>
    </Show>
  );
}
