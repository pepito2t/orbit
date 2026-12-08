import Archive from "lucide-solid/icons/archive";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Inbox from "lucide-solid/icons/inbox";
import Megaphone from "lucide-solid/icons/megaphone";
import Send from "lucide-solid/icons/send";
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
import { List } from "../ui/List";
import { dataVersion, ready } from "./blocks";
import {
  collapsedAccounts,
  MAIL_SIDEBAR_LABEL,
  type MailEntry,
  mailEntries,
  mailPlace,
  placeKey,
  setMailPlace,
  setSidebarFocusWanted,
  sidebarFocusWanted,
  toggleAccountCollapsed,
} from "./mail";
import { focusPaneElement } from "./state";

const ICONS: Record<Mailbox, typeof Inbox> = {
  inbox: Inbox,
  signal: Star,
  noise: Megaphone,
  archive: Archive,
  sent: Send,
  trash: Trash,
};

/** The Mail sidebar: every account's inboxes together, then one collapsible group per account. */
export function MailSidebar(): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.mailAccounts());
  const [counts] = createResource(dataVersion, () => commands.mailUnreadCounts());
  const entries = createMemo(() =>
    mailEntries(ready(accounts) ?? [], ready(counts) ?? [], collapsedAccounts()),
  );
  // An account row holds the cursor without changing what the list shows.
  const [onAccount, setOnAccount] = createSignal<string | null>(null);
  const selected = () => {
    const keys = entries().map((entry) => entry.key);
    const cursor = onAccount();
    const at = cursor ? keys.indexOf(cursor) : keys.indexOf(placeKey(mailPlace()));
    return Math.max(0, at);
  };

  const select = (index: number) => {
    const entry = entries()[index];
    if (!entry) return;
    if (entry.kind === "account") {
      setOnAccount(entry.key);
      return;
    }
    setOnAccount(null);
    setMailPlace(entry.place);
  };

  let container: HTMLDivElement | undefined;
  createEffect(() => {
    if (!sidebarFocusWanted() || entries().length === 0) return;
    setSidebarFocusWanted(false);
    queueMicrotask(() => container?.querySelector<HTMLElement>("[role='listbox']")?.focus());
  });

  const open = (index: number) => {
    const entry = entries()[index];
    if (entry?.kind === "account") toggleAccountCollapsed(entry.account.id);
    else focusPaneElement();
  };

  return (
    <div ref={container} class="-mx-2 min-h-0 flex-1">
      <List
        items={entries()}
        label={t(MAIL_SIDEBAR_LABEL)}
        rowHeight={28}
        selectedIndex={selected()}
        followSelection
        onSelect={select}
        onOpen={open}
        sectionOf={(entry) =>
          entry.kind === "mailbox" && entry.all ? t("All accounts") : t("Accounts")
        }
        renderRow={(entry) => <SidebarRow entry={entry} />}
      />
    </div>
  );
}

function SidebarRow(props: { entry: MailEntry }): JSX.Element {
  return (
    <div class="flex w-full min-w-0 items-center gap-2 text-sm">
      <Switch>
        <Match when={props.entry.kind === "account" && props.entry}>
          {(entry) => (
            <>
              <button
                type="button"
                tabIndex={-1}
                aria-label={entry().collapsed ? t("Expand") : t("Collapse")}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleAccountCollapsed(entry().account.id);
                }}
                class="-ml-1 flex size-4 shrink-0 items-center justify-center text-muted hover:text-text"
              >
                <Show when={entry().collapsed} fallback={<ChevronDown size={12} />}>
                  <ChevronRight size={12} />
                </Show>
              </button>
              <Avatar name={entry().account.name} src={entry().account.avatar} size={18} />
              <span class="truncate font-medium" title={entry().account.email}>
                {entry().account.email}
              </span>
              <Count value={entry().unread} />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "mailbox" && props.entry}>
          {(entry) => {
            const Icon = ICONS[entry().place.mailbox];
            return (
              <>
                <span class="w-3 shrink-0" classList={{ hidden: entry().all }} />
                <Icon size={14} class="shrink-0 text-muted" />
                <span class="truncate">{t(entry().label)}</span>
                <Count value={entry().unread} />
              </>
            );
          }}
        </Match>
      </Switch>
    </div>
  );
}

function Count(props: { value: number }): JSX.Element {
  return (
    <Show when={props.value > 0}>
      <span class="ml-auto shrink-0 text-xs text-muted tabular-nums">{props.value}</span>
    </Show>
  );
}
