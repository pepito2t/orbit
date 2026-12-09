import Plus from "lucide-solid/icons/plus";
import { createResource, type JSX } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { shortcutFor } from "../keymap/overrides";
import { KeyPill } from "../ui/KeyHints";
import { List } from "../ui/List";
import { agentsChat, agentVersion, newAgentsChat, setAgentsChat } from "./agents";
import { dataVersion, displayTitle, loadState, ready } from "./blocks";
import { focusPaneElement, openBlock } from "./state";
import { chatGroup } from "./time-groups";

/** The Agents sidebar: a new chat, then past chats grouped by date, as in chat apps. */
export function AgentsSidebar(): JSX.Element {
  const [chats, { refetch }] = createResource(
    () => ({ data: dataVersion(), agents: agentVersion() }),
    () => commands.listBlocks("agent_chat", 200),
  );
  const list = () => ready(chats) ?? [];

  return (
    <>
      <button
        type="button"
        onClick={newAgentsChat}
        class="flex h-8 items-center gap-2 rounded-md border border-border bg-elev-2 px-2 text-text hover:border-muted"
      >
        <Plus size={15} class="text-muted" />
        <span class="flex-1 text-left">{t("New conversation")}</span>
        <KeyPill keys={[shortcutFor("create", "c")]} class="opacity-60" />
      </button>
      <div class="-mx-2 min-h-0 flex-1">
        <List
          items={list()}
          {...loadState(chats, refetch)}
          label={t("Conversations")}
          rowHeight={28}
          selectedIndex={list().findIndex((chat) => chat.id === agentsChat())}
          followSelection
          onSelect={(index) => setAgentsChat(list()[index]?.id ?? null)}
          onOpen={(index, inNewPane) => {
            const chat = list()[index];
            if (chat && inNewPane) openBlock(chat.id, true);
            else focusPaneElement();
          }}
          sectionOf={(chat) => chatGroup(new Date(chat.updated_at))}
          empty={<p class="px-4 text-xs text-muted">{t("No conversations.")}</p>}
          renderRow={(chat) => <span class="truncate text-sm">{displayTitle(chat)}</span>}
        />
      </div>
    </>
  );
}
