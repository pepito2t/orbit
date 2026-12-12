import ChevronRight from "lucide-solid/icons/chevron-right";
import Clock from "lucide-solid/icons/clock";
import Folder from "lucide-solid/icons/folder";
import Star from "lucide-solid/icons/star";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  type JSX,
  Match,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { commands, type DriveAccountView, type DriveProblem } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { List } from "../ui/List";
import { dataVersion, ready } from "./blocks";
import {
  browseDrive,
  DRIVE_ROOT,
  type DriveFolder,
  type DriveSectionName,
  driveAccount,
  driveFolders,
  driveSearch,
  driveSection,
  storageSize,
} from "./drive";
import { GoogleButton } from "./MailAccounts";
import { persistedSet } from "./persisted-set";
import { focusPaneElement, showError, showToast } from "./state";

const COLLAPSED_KEY = "orbit.drive.collapsed";
const INDENT_PX = 14;

type Entry =
  | { kind: "account"; key: string; account: DriveAccountView; collapsed: boolean }
  | { kind: "problem"; key: string; problem: DriveProblem }
  | { kind: "place"; key: string; accountId: string; section: DriveSectionName }
  | {
      kind: "folder";
      key: string;
      folder: DriveFolder;
      /** From "My Drive" down to this folder. */
      path: DriveFolder[];
      depth: number;
      expanded: boolean;
      /** Whether it may have subfolders: unknown until it has been opened once. */
      foldable: boolean;
    };

const folderKey = (accountId: string, id: string) => `${accountId}:${id}`;

// Subfolders already read, kept for the session: only what is opened is ever asked for.
const [subfolders, setSubfolders] = createSignal<ReadonlyMap<string, DriveFolder[]>>(new Map());
const [problems, setProblems] = createSignal<ReadonlyMap<string, DriveProblem>>(new Map());
const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
const loading = new Set<string>();
const seeded = new Set<string>();

async function loadSubfolders(accountId: string, id: string): Promise<void> {
  const key = folderKey(accountId, id);
  if (loading.has(key)) return;
  loading.add(key);
  try {
    const answer = await commands.driveFiles(accountId, "folders", id);
    const problem = answer.problems[0];
    setProblems((now) => {
      const next = new Map(now);
      if (problem) next.set(accountId, problem);
      else next.delete(accountId);
      return next;
    });
    if (!problem)
      setSubfolders((now) =>
        new Map(now).set(
          key,
          answer.files.map((file) => ({ accountId, id: file.id, name: file.name })),
        ),
      );
  } catch (failure) {
    showError(failure, t("Couldn't load this folder."));
  } finally {
    loading.delete(key);
  }
}

function expand(accountId: string, id: string): void {
  const key = folderKey(accountId, id);
  setExpanded((now) => new Set(now).add(key));
  if (!untrack(subfolders).has(key)) void loadSubfolders(accountId, id);
}

function toggleExpanded(accountId: string, id: string): void {
  const key = folderKey(accountId, id);
  if (expanded().has(key))
    setExpanded((now) => {
      const next = new Set(now);
      next.delete(key);
      return next;
    });
  else expand(accountId, id);
}

/** The Drive sidebar: one collapsible group per account, with Recent, Starred and "My Drive" as a lazy tree. */
export function DriveSidebar(): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.driveAccounts());
  const enabled = () => (ready(accounts) ?? []).filter((account) => account.enabled);
  const [collapsed, toggleCollapsed] = persistedSet(COLLAPSED_KEY);
  const [cursorKey, setCursorKey] = createSignal<string | null>(null);

  // "My Drive" opens by itself, and is asked again after a reconnect or a failed first read.
  createEffect(() => {
    dataVersion();
    for (const account of enabled()) {
      const id = account.account_id;
      if (!seeded.has(id)) {
        seeded.add(id);
        expand(id, DRIVE_ROOT);
      } else if (!untrack(subfolders).has(folderKey(id, DRIVE_ROOT)))
        void loadSubfolders(id, DRIVE_ROOT);
    }
  });

  // Opening a folder from the list opens the tree down to it.
  createEffect(() => {
    for (const folder of driveFolders().slice(0, -1)) expand(folder.accountId, folder.id);
  });

  const entries = createMemo<Entry[]>(() => {
    const list: Entry[] = [];
    for (const account of enabled()) {
      const id = account.account_id;
      const closed = collapsed().has(id);
      list.push({ kind: "account", key: id, account, collapsed: closed });
      if (closed) continue;
      const problem = problems().get(id);
      if (problem) list.push({ kind: "problem", key: `${id}:problem`, problem });
      for (const section of ["recent", "starred"] as const)
        list.push({ kind: "place", key: `${id}:${section}`, accountId: id, section });
      const addFolder = (folder: DriveFolder, path: DriveFolder[], depth: number) => {
        const key = folderKey(id, folder.id);
        const children = subfolders().get(key);
        const open = expanded().has(key);
        list.push({
          kind: "folder",
          key,
          folder,
          path,
          depth,
          expanded: open,
          foldable: children === undefined || children.length > 0,
        });
        if (open) for (const child of children ?? []) addFolder(child, [...path, child], depth + 1);
      };
      const root = { accountId: id, id: DRIVE_ROOT, name: t("My Drive") };
      addFolder(root, [root], 0);
    }
    return list;
  });

  const here = (): string | null => {
    const folder = driveFolders().at(-1);
    if (folder) return folderKey(folder.accountId, folder.id);
    const account = driveAccount();
    return account && !driveSearch() ? `${account}:${driveSection()}` : null;
  };
  createEffect(() => {
    here();
    setCursorKey(null);
  });
  const selected = () =>
    Math.max(
      0,
      entries().findIndex((entry) => entry.key === (cursorKey() ?? here())),
    );

  const go = (entry: Entry) => {
    if (entry.kind === "account") toggleCollapsed(entry.account.account_id);
    else if (entry.kind === "place") browseDrive(entry.accountId, entry.section, []);
    else if (entry.kind === "folder") {
      browseDrive(entry.folder.accountId, driveSection(), entry.path);
      expand(entry.folder.accountId, entry.folder.id);
    }
  };

  return (
    <>
      <div class="-mx-2 min-h-0 flex-1">
        <List
          items={entries()}
          label={t("Drive folders")}
          rowHeight={28}
          selectedIndex={selected()}
          onSelect={(index) => setCursorKey(entries()[index]?.key ?? null)}
          onOpen={(index) => {
            const entry = entries()[index];
            if (!entry) return;
            go(entry);
            if (entry.kind !== "account") focusPaneElement();
          }}
          renderRow={(entry) => <SidebarRow entry={entry} onGo={() => go(entry)} />}
        />
      </div>
      <StorageMeter
        accountId={driveFolders().at(-1)?.accountId ?? driveAccount() ?? enabled()[0]?.account_id}
      />
    </>
  );
}

/** How much of the account's Google storage is used: asked again whenever Drive's data changes. */
function StorageMeter(props: { accountId: string | undefined }): JSX.Element {
  const [quota] = createResource(
    () => (props.accountId ? { account: props.accountId, version: dataVersion() } : false),
    ({ account }) => commands.driveQuota(account),
  );
  const share = () => {
    const current = ready(quota);
    return current?.limit ? Math.min(100, ((current.used ?? 0) / current.limit) * 100) : null;
  };
  return (
    <Show when={ready(quota)}>
      {(current) => (
        <div class="flex flex-col gap-1.5 border-t border-border px-1 pt-3">
          <span class="text-meta font-semibold tracking-wide text-muted uppercase">
            {t("Storage")}
          </span>
          <Show when={share() !== null}>
            <div
              role="progressbar"
              aria-label={t("Storage used")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(share() ?? 0)}
              class="h-1 overflow-hidden rounded-full bg-hover"
            >
              <div class="h-full bg-accent" style={{ width: `${share()}%` }} />
            </div>
          </Show>
          <span class="text-meta text-muted">
            {current().limit
              ? t("{used} of {limit} used", {
                  used: storageSize(current().used ?? 0),
                  limit: storageSize(current().limit ?? 0),
                })
              : t("{used} used", { used: storageSize(current().used ?? 0) })}
          </span>
        </div>
      )}
    </Show>
  );
}

function SidebarRow(props: { entry: Entry; onGo: () => void }): JSX.Element {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the list owns the keys (Enter)
    // biome-ignore lint/a11y/noStaticElementInteractions: the row is a listbox option
    <div class="flex h-full w-full min-w-0 items-center gap-2 text-row" onClick={props.onGo}>
      <Switch>
        <Match when={props.entry.kind === "account" && props.entry}>
          {(entry) => (
            <>
              <Chevron
                open={!entry().collapsed}
                label={entry().collapsed ? t("Expand") : t("Collapse")}
                onToggle={props.onGo}
              />
              <Avatar name={entry().account.name} src={entry().account.avatar} size={18} />
              <span
                class="truncate text-meta font-medium"
                title={entry().account.name || entry().account.email}
              >
                {entry().account.email}
              </span>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "problem" && props.entry}>
          {(entry) => (
            <>
              <span class="min-w-0 flex-1 truncate pl-4 text-meta text-danger" role="alert">
                {t(entry().problem.message)}
              </span>
              {/* The row's own click would only select it. */}
              {/* biome-ignore lint/a11y/noStaticElementInteractions: stops the click reaching the row */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: the button inside has the keys */}
              <span onClick={(event) => event.stopPropagation()}>
                <GoogleButton
                  label={t("Reconnect")}
                  driveFor={entry().problem.account_id}
                  onError={(message) => message && showToast(message, "error")}
                  small
                />
              </span>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "place" && props.entry}>
          {(entry) => (
            <>
              <span class="w-4 shrink-0" />
              <Show
                when={entry().section === "recent"}
                fallback={<Star size={14} class="shrink-0 text-muted" />}
              >
                <Clock size={14} class="shrink-0 text-muted" />
              </Show>
              <span class="truncate">
                {entry().section === "recent" ? t("Recent") : t("Starred")}
              </span>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "folder" && props.entry}>
          {(entry) => (
            <>
              <span class="shrink-0" style={{ width: `${entry().depth * INDENT_PX}px` }} />
              <Chevron
                open={entry().expanded}
                label={entry().expanded ? t("Collapse") : t("Expand")}
                hidden={!entry().foldable}
                onToggle={() => toggleExpanded(entry().folder.accountId, entry().folder.id)}
              />
              <Folder size={14} class="shrink-0 text-muted" />
              <span class="truncate" title={entry().folder.name}>
                {entry().folder.name}
              </span>
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}

function Chevron(props: {
  open: boolean;
  label: string;
  hidden?: boolean;
  onToggle: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={props.label}
      aria-expanded={props.open}
      onClick={(event) => {
        event.stopPropagation();
        props.onToggle();
      }}
      class="flex size-4 shrink-0 items-center justify-center rounded text-muted hover:text-text"
      classList={{ invisible: props.hidden }}
    >
      <ChevronRight
        size={12}
        class="transition-transform"
        classList={{ "rotate-90": props.open }}
      />
    </button>
  );
}
