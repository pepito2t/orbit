import PanelLeftClose from "lucide-solid/icons/panel-left-close";
import Plus from "lucide-solid/icons/plus";
import { createResource, For, type JSX, Show } from "solid-js";
import { type BlockKind, commands } from "../bindings";
import { t } from "../i18n";
import { formatBinding } from "../keymap/keymap";
import { shortcutFor } from "../keymap/overrides";
import { KeyPill } from "../ui/KeyHints";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { AgentsSidebar } from "./AgentsSidebar";
import { dataVersion, displayTitle, ready } from "./blocks";
import { CalendarSidebar } from "./CalendarSidebar";
import { DriveSidebar } from "./DriveSidebar";
import { GitSidebar } from "./GitSidebar";
import type { ModuleId } from "./layout";
import { MailSidebar } from "./MailSidebar";
import { moduleMeta } from "./modules";
import { NotesFolderNotice } from "./NotesFolderNotice";
import { openBlock, setCreateKind, setSidebarOpen } from "./state";
import { RowIcon } from "./tasks";
import { VaultList } from "./VaultList";

const RECENT_LIMIT = 12;
const SIDEBAR_WIDTH = { initial: 240, min: 180, max: 420 };

interface RecentItem {
  id: string;
  kind: BlockKind;
  title: string;
}

/** Home lists everything already, Mail and Agents have their own lists; modules without blocks have nothing to recall. */
const hasRecents = (module: ModuleId): boolean =>
  module === "search" ||
  (module !== "home" &&
    module !== "mail" &&
    module !== "agents" &&
    moduleMeta(module).kind !== null);

function loadRecents(module: ModuleId): Promise<RecentItem[]> {
  return commands.listBlocks(moduleMeta(module).kind, RECENT_LIMIT);
}

export function Sidebar(props: { module: ModuleId }): JSX.Element {
  const meta = () => moduleMeta(props.module);
  const [width, setWidth] = createColumnWidth("sidebar", SIDEBAR_WIDTH);
  const [recent] = createResource(
    () => hasRecents(props.module) && { module: props.module, version: dataVersion() },
    ({ module }) => loadRecents(module),
  );

  return (
    <aside
      data-sidebar
      aria-label={t("Sidebar {module}", { module: meta().label })}
      style={{ width: `${width()}px` }}
      class="relative flex shrink-0 flex-col gap-3 border-r border-border px-2 py-3 airy:border-r-0"
    >
      <div class="flex items-center justify-between px-2">
        <h2 class="text-sm font-semibold">{meta().label}</h2>
        <span class="flex items-center gap-1">
          <KeyPill keys={[shortcutFor(`go.${props.module}`, meta().goKeys)]} class="opacity-60" />
          <button
            type="button"
            aria-label={t("Hide the sidebar")}
            title={`${t("Hide the sidebar")} (${formatBinding(shortcutFor("sidebar.toggle", "mod+b"))[0]?.join("")})`}
            onClick={() => setSidebarOpen(false)}
            class="flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
          >
            <PanelLeftClose size={13} />
          </button>
        </span>
      </div>

      <Show when={meta().creates}>
        {(kind) => (
          <button
            type="button"
            onClick={() => setCreateKind(kind())}
            class="flex h-8 items-center gap-2 rounded-md border border-border bg-elev-2 px-2 text-text hover:border-muted"
          >
            <Plus size={15} class="text-muted" />
            <span class="flex-1 text-left">{t("New")}</span>
            <KeyPill keys={[shortcutFor("create", "c")]} class="opacity-60" />
          </button>
        )}
      </Show>

      <Show when={props.module === "docs"}>
        <NotesFolderNotice />
        <VaultList />
      </Show>

      <Show when={props.module === "forges"}>
        <GitSidebar />
      </Show>

      <Show when={props.module === "mail"}>
        <MailSidebar />
      </Show>

      <Show when={props.module === "drive"}>
        <DriveSidebar />
      </Show>

      <Show when={props.module === "calendar"}>
        <CalendarSidebar />
      </Show>

      <Show when={props.module === "agents"}>
        <AgentsSidebar />
      </Show>

      <Show when={hasRecents(props.module)}>
        <section class="flex min-h-0 flex-col gap-0.5">
          <h3 class="px-2 pb-1 text-xs font-medium text-muted">{t("Recent")}</h3>
          <Show
            when={(ready(recent) ?? []).length > 0}
            fallback={<p class="px-2 text-xs text-muted">{meta().emptyHint}</p>}
          >
            <ul class="flex flex-col gap-px overflow-y-auto">
              <For each={ready(recent)}>
                {(block) => (
                  <li>
                    <button
                      type="button"
                      onClick={() => openBlock(block.id, false)}
                      class="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-muted hover:bg-elev-2 hover:text-text"
                    >
                      <RowIcon id={block.id} kind={block.kind} size={14} />
                      <span class="truncate">{displayTitle(block)}</span>
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
      </Show>
      <ResizeHandle width={width()} onChange={setWidth} {...SIDEBAR_WIDTH} />
    </aside>
  );
}
