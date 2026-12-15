import Clock from "lucide-solid/icons/clock";
import Folder from "lucide-solid/icons/folder";
import HardDrive from "lucide-solid/icons/hard-drive";
import Star from "lucide-solid/icons/star";
import Users from "lucide-solid/icons/users";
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
import { Dynamic } from "solid-js/web";
import { commands, type DriveAccountView, type DriveProblem } from "../bindings";
import { t } from "../i18n";
import { scaledPixels } from "../theme/appearance";
import { Avatar } from "../ui/Avatar";
import { FoldButton } from "../ui/FoldButton";
import { List } from "../ui/List";
import { SectionHeader } from "../ui/SectionHeader";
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
  setDriveAccount,
  setDriveFolders,
  setDriveSearch,
  setDriveSection,
  storageSize,
} from "./drive";
import { GoogleButton } from "./MailAccounts";
import { persistedSet } from "./persisted-set";
import { focusPaneElement, showError, showToast } from "./state";

type Place = "mydrive" | DriveSectionName;

const PLACES: { place: Place; label: string; icon: Icon }[] = [
  { place: "mydrive", label: "My Drive", icon: HardDrive },
  { place: "shared", label: "Shared with me", icon: Users },
  { place: "recent", label: "Recent", icon: Clock },
  { place: "starred", label: "Starred", icon: Star },
];

type Icon = (props: { size?: number; class?: string }) => JSX.Element;

type Entry =
  | { kind: "account"; key: string; account: DriveAccountView; collapsed: boolean }
  | { kind: "problem"; key: string; problem: DriveProblem; nested: boolean }
  | { kind: "folder"; key: string; folder: DriveFolder; nested: boolean };

const ROW_HEIGHT = 28;
const ACCOUNT_ROW_HEIGHT = 32;

const folderKey = (accountId: string, id: string) => `${accountId}:${id}`;

const [collapsedAccounts, toggleAccount] = persistedSet("orbit.drive.collapsed-accounts");

// Top folders already read, kept for the session; asked again after a reconnect.
const [subfolders, setSubfolders] = createSignal<ReadonlyMap<string, DriveFolder[]>>(new Map());
const [problems, setProblems] = createSignal<ReadonlyMap<string, DriveProblem>>(new Map());
const loading = new Set<string>();

async function loadTopFolders(accountId: string): Promise<void> {
  if (loading.has(accountId)) return;
  loading.add(accountId);
  try {
    const answer = await commands.driveFiles(accountId, "folders", DRIVE_ROOT);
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
          accountId,
          answer.files.map((file) => ({ accountId, id: file.id, name: file.name })),
        ),
      );
  } catch (failure) {
    showError(failure, t("Couldn't load this folder."));
  } finally {
    loading.delete(accountId);
  }
}

const myDrive = (accountId: string): DriveFolder => ({
  accountId,
  id: DRIVE_ROOT,
  name: t("My Drive"),
});

/** Where the view is, as a place: anywhere in My Drive, or a section with no folder open. */
function currentPlace(): Place | null {
  const folders = driveFolders();
  if (folders[0]?.id === DRIVE_ROOT) return "mydrive";
  return folders.length === 0 && !driveSearch() ? driveSection() : null;
}

/**
 * The Drive sidebar: My Drive, Shared, Recent and Starred, then the top folders (under each
 * account when there are several), then storage.
 */
export function DriveSidebar(): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.driveAccounts());
  const enabled = () => (ready(accounts) ?? []).filter((account) => account.enabled);
  /** The accounts the view shows: the one picked, else all. */
  const scoped = () => {
    const picked = enabled().filter((account) => account.account_id === driveAccount());
    return picked.length > 0 ? picked : enabled();
  };
  // Keyboard cursors; without one, a list marks where the view is, or nothing.
  const [placeCursor, setPlaceCursor] = createSignal<number | null>(null);
  const [folderCursor, setFolderCursor] = createSignal<string | null>(null);

  createEffect(() => {
    dataVersion();
    for (const account of enabled())
      if (!untrack(subfolders).has(account.account_id)) void loadTopFolders(account.account_id);
  });

  const several = () => enabled().length > 1;
  const entries = createMemo<Entry[]>(() => {
    const list: Entry[] = [];
    const nested = several();
    for (const account of enabled()) {
      const id = account.account_id;
      const collapsed = collapsedAccounts().has(id);
      if (nested) list.push({ kind: "account", key: `${id}:account`, account, collapsed });
      if (collapsed && nested) continue;
      const problem = problems().get(id);
      if (problem) list.push({ kind: "problem", key: `${id}:problem`, problem, nested });
      for (const folder of subfolders().get(id) ?? [])
        list.push({ kind: "folder", key: folderKey(id, folder.id), folder, nested });
    }
    return list;
  });
  const rowHeightOf = (entry: Entry) =>
    entry.kind === "account" ? ACCOUNT_ROW_HEIGHT : ROW_HEIGHT;

  const openPlace = (place: Place) => {
    if (place === "mydrive") {
      const account = scoped()[0]?.account_id;
      if (account) browseDrive(account, driveSection(), [myDrive(account)]);
      return;
    }
    setDriveSearch("");
    setDriveFolders([]);
    setDriveSection(place);
  };
  const openFolder = (folder: DriveFolder) =>
    browseDrive(folder.accountId, driveSection(), [myDrive(folder.accountId), folder]);

  createEffect(() => {
    currentPlace();
    driveFolders();
    setPlaceCursor(null);
    setFolderCursor(null);
  });
  const selectedFolder = () => entries().findIndex((entry) => entry.key === folderCursor());
  /** The view shows this account only; picked again, every account. */
  const pickAccount = (id: string) => {
    setDriveFolders([]);
    setDriveAccount(driveAccount() === id ? null : id);
  };
  const placeIndex = () =>
    placeCursor() ?? PLACES.findIndex((entry) => entry.place === currentPlace());

  return (
    <>
      <div
        class="-mx-2 shrink-0"
        style={{ height: `${scaledPixels(ROW_HEIGHT) * PLACES.length}px` }}
      >
        <List
          items={PLACES}
          label={t("Drive places")}
          rowHeight={ROW_HEIGHT}
          selectedIndex={placeIndex()}
          onSelect={setPlaceCursor}
          onOpen={(index) => {
            const entry = PLACES[index];
            if (!entry) return;
            openPlace(entry.place);
            focusPaneElement();
          }}
          renderRow={(entry) => (
            // biome-ignore lint/a11y/useKeyWithClickEvents: the list owns the keys (Enter)
            // biome-ignore lint/a11y/noStaticElementInteractions: the row is a listbox option
            <div
              class="flex h-full w-full min-w-0 items-center gap-2 text-row"
              onClick={() => openPlace(entry.place)}
            >
              <Dynamic component={entry.icon} size={14} class="shrink-0 text-muted" />
              <span class="truncate">{t(entry.label)}</span>
            </div>
          )}
        />
      </div>
      <Show when={entries().length > 0}>
        <SectionHeader plain title={several() ? t("Accounts") : t("Folders")} class="h-5 px-1" />
        <div
          class="-mx-2 -mt-4 min-h-0 shrink"
          style={{
            height: `${entries().reduce((sum, entry) => sum + scaledPixels(rowHeightOf(entry)), 0)}px`,
          }}
        >
          <List
            items={entries()}
            label={t("Drive folders")}
            rowHeight={ROW_HEIGHT}
            rowHeightOf={rowHeightOf}
            selectedIndex={selectedFolder()}
            onSelect={(index) => setFolderCursor(entries()[index]?.key ?? null)}
            onOpen={(index) => {
              const entry = entries()[index];
              if (entry?.kind === "account") pickAccount(entry.account.account_id);
              if (entry?.kind !== "folder") return;
              openFolder(entry.folder);
              focusPaneElement();
            }}
            renderRow={(entry) => (
              <SidebarRow
                entry={entry}
                picked={entry.kind === "account" && driveAccount() === entry.account.account_id}
                onGo={() => {
                  if (entry.kind === "folder") openFolder(entry.folder);
                  if (entry.kind === "account") pickAccount(entry.account.account_id);
                }}
              />
            )}
          />
        </div>
      </Show>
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
        <div class="flex flex-col gap-1.5 px-1">
          <SectionHeader plain title={t("Storage")} class="h-5" />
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

function SidebarRow(props: { entry: Entry; picked: boolean; onGo: () => void }): JSX.Element {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the list owns the keys (Enter)
    // biome-ignore lint/a11y/noStaticElementInteractions: the row is a listbox option
    <div
      class="flex h-full w-full min-w-0 items-center gap-2 text-row text-muted in-data-selected:text-text"
      classList={{ "pl-4": props.entry.kind !== "account" && props.entry.nested }}
      onClick={props.onGo}
    >
      <Switch>
        <Match when={props.entry.kind === "account" && props.entry}>
          {(entry) => (
            <>
              <Avatar
                name={entry().account.name || entry().account.email}
                src={entry().account.avatar}
                size={20}
              />
              <span
                class="flex min-w-0 flex-1 flex-col leading-tight"
                title={entry().account.email}
              >
                <span
                  class="truncate"
                  classList={{
                    "font-semibold text-accent": props.picked,
                    "text-text": !props.picked,
                  }}
                >
                  {entry().account.name || entry().account.email}
                </span>
                <span class="truncate text-[0.6875rem] text-muted">{entry().account.email}</span>
              </span>
              <FoldButton
                collapsed={entry().collapsed}
                onToggle={() => toggleAccount(entry().account.account_id)}
              />
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "problem" && props.entry}>
          {(entry) => (
            <>
              <span class="min-w-0 flex-1 truncate text-meta text-danger" role="alert">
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
        <Match when={props.entry.kind === "folder" && props.entry}>
          {(entry) => (
            <>
              <Folder size={14} class="shrink-0 text-muted in-data-selected:text-accent" />
              <span class="min-w-0 flex-1 truncate" title={entry().folder.name}>
                {entry().folder.name}
              </span>
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}
