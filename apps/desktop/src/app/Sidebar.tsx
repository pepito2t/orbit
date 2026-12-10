import ChevronRight from "lucide-solid/icons/chevron-right";
import FileText from "lucide-solid/icons/file-text";
import PanelLeftClose from "lucide-solid/icons/panel-left-close";
import Plus from "lucide-solid/icons/plus";
import SquareCheck from "lucide-solid/icons/square-check";
import { createResource, For, type JSX, Show } from "solid-js";
import { type BlockKind, commands } from "../bindings";
import { t } from "../i18n";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { dataVersion, displayTitle, ready } from "./blocks";
import { CalendarSidebar } from "./CalendarSidebar";
import { DriveSidebar } from "./DriveSidebar";
import { GitSidebar } from "./GitSidebar";
import { type ModuleId, navigate } from "./layout";
import { MailSidebar } from "./MailSidebar";
import { isNotes, moduleMeta } from "./modules";
import { NotesFolderNotice } from "./NotesFolderNotice";
import { NotesTree } from "./NotesTree";
import { persistedSet } from "./persisted-set";
import { openBlock, setCreateKind, setSidebarOpen, updateLayout } from "./state";
import type { BlockSummary } from "./summaries";
import { TelegramSidebar } from "./TelegramSidebar";
import { RowIcon } from "./tasks";
import { WhatsAppSidebar } from "./WhatsAppSidebar";

const RECENT_LIMIT = 12;
const SIDEBAR_WIDTH = { initial: 240, min: 180, max: 420 };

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

const isOpen = (task: BlockSummary) => task.status !== "done" && task.status !== "cancelled";

export function Sidebar(props: { module: ModuleId }): JSX.Element {
  const meta = () => moduleMeta(props.module);
  const title = () => (isNotes(props.module) ? t("Notes") : meta().label);
  const [width, setWidth] = createColumnWidth("sidebar", SIDEBAR_WIDTH);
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
      <div class="flex items-center justify-between px-2">
        <h2 class="text-sm font-semibold">{title()}</h2>
        <span class="flex items-center gap-1">
          <button
            type="button"
            aria-label={t("Hide the sidebar")}
            title={t("Hide the sidebar")}
            onClick={() => setSidebarOpen(false)}
            class="flex size-6 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
          >
            <PanelLeftClose size={13} />
          </button>
        </span>
      </div>

      <Show when={!isNotes(props.module) && meta().creates}>
        {(kind) => (
          <button
            type="button"
            onClick={() => setCreateKind(kind())}
            class="flex h-8 items-center gap-2 rounded-md border border-border bg-elev-2 px-2 text-text hover:border-muted"
          >
            <Plus size={15} class="text-muted" />
            <span class="flex-1 text-left">{t("New")}</span>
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

      <Show when={hasRecents(props.module)}>
        <section class="flex min-h-0 flex-col gap-0.5">
          <h3 class="px-2 pb-1 text-xs font-medium text-muted">{t("Recent")}</h3>
          <RecentList blocks={ready(recent)} empty={meta().emptyHint} />
        </section>
      </Show>
      <ResizeHandle width={width()} onChange={setWidth} {...SIDEBAR_WIDTH} />
    </aside>
  );
}

function RecentList(props: { blocks: RecentItem[] | undefined; empty: string }): JSX.Element {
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
  );
}

const newButton =
  "flex h-8 flex-1 items-center gap-1.5 rounded-md border border-border bg-elev-2 px-2 text-text hover:border-muted";

const [foldedSections, toggleSection] = persistedSet("orbit.notes.folded-sections");

/** A part of Notes: its name opens it, the chevron folds what the sidebar lists under it. */
function NotesEntry(props: {
  module: "tasks" | "docs";
  current: boolean;
  icon: JSX.Element;
  count?: number;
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
          class="flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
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
          class="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left font-medium text-muted hover:bg-elev-2 hover:text-text aria-[current=page]:bg-elev-2 aria-[current=page]:text-text"
        >
          {props.icon}
          <span class="flex-1 truncate">{label()}</span>
          <Show when={props.count}>
            <span class="text-xs text-muted">{props.count}</span>
          </Show>
        </button>
      </div>
      <Show when={open()}>
        <div class="flex min-h-0 flex-col pl-3">{props.children}</div>
      </Show>
    </section>
  );
}

/** Notes: Tasks with its open count and recent tasks, then Docs with the vaults and recent docs. */
function NotesSections(props: { module: ModuleId }): JSX.Element {
  const [tasks] = createResource(dataVersion, () => commands.listTaskSummaries());
  const [recentTasks] = createResource(dataVersion, () =>
    commands.listBlocks("task", RECENT_LIMIT),
  );
  const [recentDocs] = createResource(dataVersion, () => commands.listBlocks("doc", RECENT_LIMIT));
  const openCount = () => (ready(tasks) ?? []).filter(isOpen).length;

  return (
    <>
      <div class="flex gap-1">
        <button type="button" onClick={() => setCreateKind("task")} class={newButton}>
          <Plus size={15} class="text-muted" />
          <span class="truncate">{t("New task")}</span>
        </button>
        <button type="button" onClick={() => setCreateKind("doc")} class={newButton}>
          <Plus size={15} class="text-muted" />
          <span class="truncate">{t("New doc")}</span>
        </button>
      </div>
      <nav aria-label={t("Notes")} class="flex min-h-0 flex-col gap-1 overflow-y-auto">
        <NotesEntry
          module="tasks"
          current={props.module === "tasks"}
          icon={<SquareCheck size={14} />}
          count={openCount()}
        >
          <RecentList blocks={ready(recentTasks)} empty={moduleMeta("tasks").emptyHint} />
        </NotesEntry>
        <NotesEntry module="docs" current={props.module === "docs"} icon={<FileText size={14} />}>
          <NotesTree
            fallback={
              <RecentList blocks={ready(recentDocs)} empty={moduleMeta("docs").emptyHint} />
            }
          />
        </NotesEntry>
      </nav>
      <NotesFolderNotice />
    </>
  );
}
