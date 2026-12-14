import ChevronRight from "lucide-solid/icons/chevron-right";
import FileText from "lucide-solid/icons/file-text";
import PanelLeft from "lucide-solid/icons/panel-left";
import Plus from "lucide-solid/icons/plus";
import Sheet from "lucide-solid/icons/sheet";
import SquareCheck from "lucide-solid/icons/square-check";
import SquareKanban from "lucide-solid/icons/square-kanban";
import { createResource, For, type JSX, Show } from "solid-js";
import { type BlockKind, commands } from "../bindings";
import { t } from "../i18n";
import { createSheet } from "../sheet/new-sheet";
import { Avatar } from "../ui/Avatar";
import { FoldButton } from "../ui/FoldButton";
import { iconButton, listRow, primaryButton, secondaryButton } from "../ui/inputs";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { SectionHeader } from "../ui/SectionHeader";
import { AgentSidebar } from "./AgentView";
import { dataVersion, displayTitle, ready } from "./blocks";
import { CalendarSidebar } from "./CalendarSidebar";
import { DriveSidebar } from "./DriveSidebar";
import { GitSidebar, GitSidebarTitle, gitSidebarTitle } from "./GitSidebar";
import { type ModuleId, navigate } from "./layout";
import { MailSidebar } from "./MailSidebar";
import { MessagesTitle } from "./MessagesTitle";
import { isMessages } from "./messages";
import { isNotes, moduleMeta } from "./modules";
import { type Messenger, setNewChatFor } from "./NewChatDialog";
import { NotesFolderNotice } from "./NotesFolderNotice";
import { NotesTree } from "./NotesTree";
import { persistedSet } from "./persisted-set";
import { activeRoute, openBlock, setCreateKind, setSidebarOpen, updateLayout } from "./state";
import { TelegramSidebar } from "./TelegramSidebar";
import { RowIcon } from "./tasks";
import {
  type AccountBoards,
  accountName,
  boardsByAccount,
  loadTrello,
  openTrelloSettings,
  setTaskBoard,
  trelloVersion,
} from "./trello";
import { WhatsAppSidebar } from "./WhatsAppSidebar";

const RECENT_LIMIT = 12;
const SIDEBAR_WIDTH = { initial: 240, min: 180, max: 420 };
/** Chat lists are wider: a name, the last message and the time share each row. */
const CHAT_SIDEBAR_WIDTH = { ...SIDEBAR_WIDTH, initial: 316 };

interface RecentItem {
  id: string;
  kind: BlockKind;
  title: string;
}

/** Only Search recalls recent blocks on its own; Notes lists them under each of its parts. */
const hasRecents = (module: ModuleId): boolean => module === "search";

function loadRecents(module: ModuleId): Promise<RecentItem[]> {
  return commands.listBlocks(moduleMeta(module).kind, RECENT_LIMIT);
}

export function Sidebar(props: { module: ModuleId }): JSX.Element {
  const meta = () => moduleMeta(props.module);
  const title = () =>
    isNotes(props.module)
      ? t("Notes")
      : props.module === "forges"
        ? gitSidebarTitle()
        : meta().label;
  const [moduleWidth, setModuleWidth] = createColumnWidth("sidebar", SIDEBAR_WIDTH);
  const [chatWidth, setChatWidth] = createColumnWidth("sidebar.chats", CHAT_SIDEBAR_WIDTH);
  const width = () => (isMessages(props.module) ? chatWidth() : moduleWidth());
  const chatModule = (): Messenger | null => (isMessages(props.module) ? props.module : null);
  const setWidth = (next: number) =>
    isMessages(props.module) ? setChatWidth(next) : setModuleWidth(next);
  const [recent] = createResource(
    () => hasRecents(props.module) && { module: props.module, version: dataVersion() },
    ({ module }) => loadRecents(module),
  );

  return (
    <aside
      data-sidebar
      aria-label={t("Sidebar {module}", { module: title() })}
      style={{ width: `${width()}px` }}
      class="relative flex shrink-0 flex-col gap-3 border-r border-border px-2 py-3 airy:border-r-0"
    >
      <div
        class="flex items-center justify-between"
        classList={{
          "px-0.5": !chatModule(),
          "-mx-2 -mt-3 h-11 shrink-0 border-b border-border px-3": Boolean(chatModule()),
        }}
      >
        <Show
          when={props.module === "forges"}
          fallback={
            <Show when={chatModule()} fallback={<h2 class="text-body font-semibold">{title()}</h2>}>
              {(messenger) => <MessagesTitle current={messenger()} />}
            </Show>
          }
        >
          <GitSidebarTitle />
        </Show>
        <span class="flex items-center gap-1">
          <button
            type="button"
            aria-label={t("Hide the sidebar")}
            title={t("Hide the sidebar")}
            onClick={() => setSidebarOpen(false)}
            class={`${iconButton} size-6`}
          >
            <PanelLeft size={14} />
          </button>
          <Show when={chatModule()}>
            {(messenger) => (
              <button
                type="button"
                aria-label={t("New chat")}
                title={t("New chat")}
                onClick={() => setNewChatFor(messenger())}
                class={`${iconButton} size-6`}
              >
                <Plus size={14} />
              </button>
            )}
          </Show>
        </span>
      </div>

      <Show when={!isNotes(props.module) && meta().creates}>
        {(kind) => (
          <button
            type="button"
            onClick={() => setCreateKind(kind())}
            class={`${primaryButton} w-full`}
          >
            <span>{t("New")}</span>
          </button>
        )}
      </Show>

      <Show when={isNotes(props.module)}>
        <NotesSections module={props.module} />
      </Show>

      <Show when={props.module === "forges"}>
        <GitSidebar />
      </Show>

      <Show when={props.module === "mail"}>
        <MailSidebar />
      </Show>

      <Show when={props.module === "telegram"}>
        <TelegramSidebar />
      </Show>

      <Show when={props.module === "whatsapp"}>
        <WhatsAppSidebar />
      </Show>

      <Show when={props.module === "drive"}>
        <DriveSidebar />
      </Show>

      <Show when={props.module === "calendar"}>
        <CalendarSidebar />
      </Show>

      <Show when={props.module === "agent"}>
        <AgentSidebar />
      </Show>

      <Show when={hasRecents(props.module)}>
        <section class="flex min-h-0 flex-col gap-0.5">
          <SectionHeader title={t("Recent")} plain class="px-2 pb-1" />
          <RecentList blocks={ready(recent)} empty={meta().emptyHint} />
        </section>
      </Show>
      <ResizeHandle
        width={width()}
        onChange={setWidth}
        {...(isMessages(props.module) ? CHAT_SIDEBAR_WIDTH : SIDEBAR_WIDTH)}
      />
    </aside>
  );
}

function RecentList(props: {
  blocks: RecentItem[] | undefined;
  empty: string;
  icon?: (block: RecentItem) => JSX.Element;
  onOpen?: (block: RecentItem) => void;
}): JSX.Element {
  return (
    <Show
      when={(props.blocks ?? []).length > 0}
      fallback={<p class="px-2 text-xs text-muted">{props.empty}</p>}
    >
      <ul class="flex flex-col gap-px overflow-y-auto">
        <For each={props.blocks}>
          {(block) => (
            <li>
              <button
                type="button"
                onClick={() => (props.onOpen ? props.onOpen(block) : openBlock(block.id, false))}
                class={`${listRow} h-7 px-2 text-text`}
              >
                {props.icon ? (
                  props.icon(block)
                ) : (
                  <RowIcon id={block.id} kind={block.kind} size={14} />
                )}
                <span class="truncate">{displayTitle(block)}</span>
              </button>
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}

const newButton = `${secondaryButton} min-w-0 flex-1`;

const [foldedSections, toggleSection] = persistedSet("orbit.notes.folded-sections");

/** A part of Notes: its name opens it, the chevron folds what the sidebar lists under it. */
function NotesEntry(props: {
  module: "tasks" | "docs";
  current: boolean;
  icon: JSX.Element;
  children: JSX.Element;
}): JSX.Element {
  const label = () => moduleMeta(props.module).label;
  const open = () => !foldedSections().has(props.module);
  return (
    <section class="flex min-h-0 flex-col gap-0.5">
      <div class="flex items-center gap-0.5">
        <button
          type="button"
          aria-expanded={open()}
          aria-label={
            open() ? t("Fold {name}", { name: label() }) : t("Unfold {name}", { name: label() })
          }
          onClick={() => toggleSection(props.module)}
          class={`${iconButton} size-6 shrink-0`}
        >
          <ChevronRight
            size={12}
            class="transition-transform"
            classList={{ "rotate-90": open() }}
          />
        </button>
        <button
          type="button"
          aria-current={props.current ? "page" : undefined}
          onClick={() =>
            updateLayout((layout) => navigate(layout, { type: "module", module: props.module }))
          }
          class={`${listRow} h-7 flex-1 px-1.5 text-text`}
        >
          {props.icon}
          <span class="flex-1 truncate">{label()}</span>
        </button>
      </div>
      <Show when={open()}>
        <div class="flex min-h-0 flex-col">{props.children}</div>
      </Show>
    </section>
  );
}

const [collapsedTrello, toggleTrello] = persistedSet("orbit.trello.collapsed-accounts");

/** One account's boards by workspace, under the account's row when several are connected. */
function TrelloSection(props: { section: AccountBoards }): JSX.Element {
  const open = () => !props.section.account || !collapsedTrello().has(props.section.account.id);
  const empty = () => props.section.groups.length === 0;
  return (
    <section
      aria-label={props.section.account ? accountName(props.section.account) : undefined}
      class="flex flex-col"
    >
      <Show when={props.section.account}>
        {(account) => (
          <div class="flex h-8 items-center gap-2 px-2 text-row">
            <Avatar name={accountName(account())} src={account().avatar_url} size={20} />
            <span class="flex min-w-0 flex-1 flex-col leading-tight">
              <span class="truncate">{accountName(account())}</span>
              <Show when={account().username}>
                <span class="truncate text-[0.6875rem] text-muted">@{account().username}</span>
              </Show>
            </span>
            <Show when={account().revoked}>
              <button
                type="button"
                onClick={openTrelloSettings}
                class="text-meta text-danger hover:underline"
              >
                {t("Reconnect")}
              </button>
            </Show>
            <FoldButton collapsed={!open()} onToggle={() => toggleTrello(account().id)} />
          </div>
        )}
      </Show>
      <Show when={open()}>
        <Show when={!empty()} fallback={<RecentList blocks={[]} empty={t("No Trello boards.")} />}>
          <For each={props.section.groups}>
            {(group) => (
              <section aria-label={group.label} class="flex flex-col">
                <SectionHeader plain as="div" title={group.label} class="px-2 pt-1.5 pb-0.5" />
                <RecentList
                  blocks={group.boards.map((board) => ({
                    id: board.id,
                    kind: "task",
                    title: board.name,
                  }))}
                  empty=""
                  icon={() => <SquareKanban size={14} class="shrink-0 text-kind-task" />}
                  onOpen={(item) => {
                    const board = group.boards.find((entry) => entry.id === item.id);
                    setTaskBoard(board?.account ?? null, item.id);
                    updateLayout((layout) => navigate(layout, { type: "module", module: "tasks" }));
                  }}
                />
              </section>
            )}
          </For>
        </Show>
      </Show>
    </section>
  );
}

/** Notes: Tasks with the Trello boards, then Docs with the vaults and recent docs. */
function NotesSections(props: { module: ModuleId }): JSX.Element {
  const [trello] = createResource(trelloVersion, loadTrello);
  const [recentDocs] = createResource(dataVersion, () => commands.listBlocks("doc", RECENT_LIMIT));
  const [favorites] = createResource(dataVersion, () => commands.listFavorites());
  // A doc or a file open in the content shows no selected part: only the part's own view is "current".
  const onPart = (part: ModuleId) => props.module === part && activeRoute()?.type === "module";

  return (
    <>
      <div class="flex gap-1">
        <button type="button" onClick={() => setCreateKind("task")} class={newButton}>
          <span class="truncate">{t("New card")}</span>
        </button>
        <button type="button" onClick={() => setCreateKind("doc")} class={newButton}>
          <span class="truncate">{t("New doc")}</span>
        </button>
        <button
          type="button"
          onClick={() => void createSheet()}
          class={`${iconButton} size-8 shrink-0 border border-border bg-elev-2`}
          title={t("New sheet")}
          aria-label={t("New sheet")}
        >
          <Sheet size={14} />
        </button>
      </div>
      <nav aria-label={t("Notes")} class="flex min-h-0 flex-col gap-1 overflow-y-auto">
        <NotesEntry
          module="tasks"
          current={onPart("tasks")}
          icon={<SquareCheck size={14} class="text-kind-task" />}
        >
          <Show
            when={ready(trello)}
            fallback={<RecentList blocks={[]} empty={t("No Trello boards.")} />}
          >
            {(data) => (
              <For each={boardsByAccount(data().accounts, data().boards)}>
                {(section) => <TrelloSection section={section} />}
              </For>
            )}
          </Show>
        </NotesEntry>
        <NotesEntry
          module="docs"
          current={onPart("docs")}
          icon={<FileText size={14} class="text-kind-doc" />}
        >
          <NotesTree
            fallback={
              <RecentList blocks={ready(recentDocs)} empty={moduleMeta("docs").emptyHint} />
            }
          />
        </NotesEntry>
        <Show when={(ready(favorites) ?? []).length > 0}>
          <section aria-label={t("Favourites")} class="flex flex-col gap-0.5">
            <SectionHeader plain as="div" title={t("Favourites")} class="px-1.5 pt-2" />
            <RecentList blocks={ready(favorites)?.map((entry) => entry.block)} empty="" />
          </section>
        </Show>
      </nav>
      <NotesFolderNotice />
    </>
  );
}
