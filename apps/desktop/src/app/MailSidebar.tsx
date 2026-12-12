import Archive from "lucide-solid/icons/archive";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Clock from "lucide-solid/icons/clock";
import Folder from "lucide-solid/icons/folder";
import Inbox from "lucide-solid/icons/inbox";
import Megaphone from "lucide-solid/icons/megaphone";
import Pencil from "lucide-solid/icons/pencil";
import Send from "lucide-solid/icons/send";
import ShieldAlert from "lucide-solid/icons/shield-exclamation-point";
import Star from "lucide-solid/icons/star";
import Trash from "lucide-solid/icons/trash";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  type JSX,
  Match,
  Show,
  Switch,
} from "solid-js";
import { commands, type Mailbox } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { primaryButton } from "../ui/inputs";
import { List } from "../ui/List";
import { dataVersion, ready } from "./blocks";
import {
  collapsedRows,
  composeNew,
  type Fold,
  MAIL_SIDEBAR_LABEL,
  type MailEntry,
  type MailPlace,
  mailEntries,
  placeKey,
  placeOfPane,
  setCollapsed,
  setPlaceOfPane,
  setSidebarFocusWanted,
  sidebarFocusWanted,
  toggleCollapsed,
} from "./mail";
import { focusPaneElement, layout } from "./state";

const ICONS: Record<Mailbox, typeof Inbox> = {
  inbox: Inbox,
  signal: Star,
  noise: Megaphone,
  archive: Archive,
  sent: Send,
  drafts: Pencil,
  spam: ShieldAlert,
  trash: Trash,
  folder: Folder,
  snoozed: Clock,
};

/** ← / h collapse the row under the cursor, → / l expand it. */
const FOLD_KEYS: Record<string, boolean> = {
  ArrowLeft: true,
  h: true,
  ArrowRight: false,
  l: false,
};

/** What a row folds, if anything. */
function foldOf(entry: MailEntry): Fold | undefined {
  return entry.kind === "account" ? undefined : entry.fold;
}

function sectionOf(entry: MailEntry): string | undefined {
  if (entry.kind === "account") return t("Accounts");
  return entry.kind === "group" || entry.section === "labels" ? t("Labels") : undefined;
}

/**
 * The Mail sidebar, for the focused split: the boxes of one account or of all of them, the
 * accounts (one picks the scope), then the scope's own folders as a tree.
 */
export function MailSidebar(): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.mailAccounts());
  const [counts] = createResource(dataVersion, () => commands.mailUnreadCounts());
  const [folders] = createResource(dataVersion, () => commands.mailFolders());
  const place = () => placeOfPane(layout.focused);
  const setPlace = (next: MailPlace) => setPlaceOfPane(layout.focused, next);
  const entries = createMemo(() =>
    mailEntries(
      ready(accounts) ?? [],
      ready(counts) ?? [],
      collapsedRows(),
      ready(folders) ?? [],
      place().account,
    ),
  );
  /** The boxes of this account, or of every account when it is the scope already. */
  const scopeTo = (account: string, scoped: boolean) => {
    const mailbox = place().mailbox === "folder" ? "inbox" : place().mailbox;
    setPlace({ account: scoped ? null : account, mailbox });
  };
  // An account or folder-group row holds the cursor without changing what the list shows.
  const [cursorRow, setCursorRow] = createSignal<string | null>(null);
  const selected = () => {
    const keys = entries().map((entry) => entry.key);
    const cursor = cursorRow();
    const at = cursor ? keys.indexOf(cursor) : keys.indexOf(placeKey(place()));
    return Math.max(0, at);
  };

  const select = (index: number) => {
    const entry = entries()[index];
    if (!entry) return;
    if (entry.kind !== "mailbox") {
      setCursorRow(entry.key);
      return;
    }
    setCursorRow(null);
    setPlace(entry.place);
  };

  let container: HTMLDivElement | undefined;
  createEffect(() => {
    if (!sidebarFocusWanted() || entries().length === 0) return;
    setSidebarFocusWanted(false);
    queueMicrotask(() => container?.querySelector<HTMLElement>("[role='listbox']")?.focus());
  });

  const open = (index: number) => {
    const entry = entries()[index];
    if (!entry) return;
    if (entry.kind === "account") scopeTo(entry.account.id, entry.scoped);
    else if (entry.kind === "group") toggleCollapsed(entry.fold.key);
    else focusPaneElement();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const collapse = FOLD_KEYS[event.key];
    if (collapse === undefined || event.metaKey || event.ctrlKey || event.altKey) return;
    const entry = entries()[selected()];
    const fold = entry && foldOf(entry);
    if (!fold) return;
    event.preventDefault();
    setCollapsed(fold.key, collapse);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => composeNew(place().account ?? undefined)}
        class={`${primaryButton} w-full`}
      >
        {t("New mail")}
      </button>
      {/* biome-ignore lint/a11y: the listbox inside owns focus; ←/→ bubble up from it */}
      <div ref={container} class="-mx-2 min-h-0 flex-1" onKeyDown={onKeyDown}>
        <List
          items={entries()}
          label={t(MAIL_SIDEBAR_LABEL)}
          rowHeight={30}
          selectedIndex={selected()}
          followSelection
          onSelect={select}
          onOpen={open}
          sectionOf={sectionOf}
          renderRow={(entry) => (
            // biome-ignore lint/a11y: the listbox owns keys; a clicked mailbox hands them to its threads
            <div
              class="w-full min-w-0"
              onClick={() => {
                if (entry.kind === "mailbox") focusPaneElement();
                else if (entry.kind === "account") scopeTo(entry.account.id, entry.scoped);
              }}
            >
              <SidebarRow entry={entry} />
            </div>
          )}
        />
      </div>
    </>
  );
}

function SidebarRow(props: { entry: MailEntry }): JSX.Element {
  return (
    <div class="flex w-full min-w-0 items-center gap-2 text-row">
      <Switch>
        <Match when={props.entry.kind === "account" && props.entry}>
          {(entry) => (
            <>
              <Avatar name={entry().account.name} src={entry().account.avatar} size={20} />
              <span
                class="flex min-w-0 flex-col leading-tight"
                title={
                  entry().scoped
                    ? t("Show every account")
                    : t("Show only {account}", { account: entry().account.email })
                }
              >
                <span class="truncate" classList={{ "font-semibold text-accent": entry().scoped }}>
                  {entry().account.name || entry().account.email}
                </span>
                <span class="truncate text-[0.6875rem] text-muted">{entry().account.email}</span>
              </span>
              <Count value={entry().unread} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "mailbox" && props.entry}>
          {(entry) => {
            const Icon = ICONS[entry().place.mailbox];
            const folder = () => entry().place.mailbox === "folder";
            return (
              <>
                <Show when={entry().section === "labels"}>
                  <Indent depth={entry().depth} fold={entry().fold} />
                </Show>
                <Icon size={14} class="shrink-0 text-muted" />
                <span class="truncate">{folder() ? entry().label : t(entry().label)}</span>
                <Count value={entry().unread} />
              </>
            );
          }}
        </Match>
        <Match when={props.entry.kind === "group" && props.entry}>
          {(entry) => (
            <>
              <Indent depth={entry().depth} fold={entry().fold} />
              <Folder size={14} class="shrink-0 text-muted" />
              <span class="truncate text-muted">{entry().label}</span>
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}

/** Room for the folder depth, with the fold chevron of a parent folder at its end. */
function Indent(props: { depth: number; fold?: Fold }): JSX.Element {
  return (
    <span class="flex shrink-0 justify-end" style={{ width: `${(props.depth + 1) * 0.75}rem` }}>
      <Show when={props.fold}>
        {(fold) => (
          <button
            type="button"
            tabIndex={-1}
            aria-label={fold().collapsed ? t("Expand") : t("Collapse")}
            onClick={(event) => {
              event.stopPropagation();
              toggleCollapsed(fold().key);
            }}
            class="flex size-3 items-center justify-center text-muted hover:text-text"
          >
            <Show when={fold().collapsed} fallback={<ChevronDown size={12} />}>
              <ChevronRight size={12} />
            </Show>
          </button>
        )}
      </Show>
    </span>
  );
}

function Count(props: { value: number }): JSX.Element {
  return (
    <Show when={props.value > 0}>
      <span class="ml-auto shrink-0 font-mono text-mono text-muted tabular-nums in-data-selected:text-accent">
        {props.value}
      </span>
    </Show>
  );
}
