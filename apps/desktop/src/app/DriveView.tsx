import ChevronRight from "lucide-solid/icons/chevron-right";
import ExternalLink from "lucide-solid/icons/external-link";
import Search from "lucide-solid/icons/search";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  Show,
  Switch,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  commands,
  type DriveAccountView,
  type DriveFileView,
  type DriveSection,
} from "../bindings";
import { t } from "../i18n";
import { AccountSwitcher, cycleAccount, type SwitchableAccount } from "../ui/AccountSwitcher";
import { Avatar } from "../ui/Avatar";
import { DETAIL_WIDTH } from "../ui/DetailPane";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { openApps } from "./AppsSettings";
import { dataVersion, loadState, ready } from "./blocks";
import {
  createDebounced,
  DRIVE_KINDS,
  driveAccount,
  driveFolders,
  driveKey,
  driveKind,
  driveRequest,
  driveSearch,
  driveSection,
  parseCsv,
  previewOpen,
  setDriveAccount,
  setDriveFolders,
  setDriveRequest,
  setDriveSearch,
  setDriveSection,
  setPreviewOpen,
} from "./drive";
import { fileSize } from "./drop";
import { errorMessage } from "./errors";
import { openExternal } from "./ForgeView";
import { GoogleButton } from "./MailAccounts";
import { focusPaneIfIdle, showToast } from "./state";
import { relativeTime } from "./time-groups";

const SEARCH_DELAY_MS = 300;
const PREVIEW_DELAY_MS = 150;
const SHEET_ROWS = 50;

export function DriveView(props: { paneIndex: number; focused: boolean }): JSX.Element {
  let searchField: HTMLInputElement | undefined;
  const [accounts] = createResource(dataVersion, () => commands.driveAccounts());
  const enabled = () => (ready(accounts) ?? []).filter((account) => account.enabled);
  const account = driveAccount;
  const setAccount = setDriveAccount;
  const switchable = (): SwitchableAccount[] =>
    enabled().map((entry) => ({
      id: entry.account_id,
      name: entry.name || entry.email,
      detail: entry.email,
      avatar: entry.avatar,
    }));
  const activeAccount = () =>
    switchable().some((entry) => entry.id === account()) ? account() : null;
  const accountOf = (id: string): DriveAccountView | undefined =>
    enabled().find((entry) => entry.account_id === id);

  const section = driveSection;
  const setSection = setDriveSection;
  const search = driveSearch;
  const setSearch = setDriveSearch;
  const query = createDebounced(() => search().trim(), SEARCH_DELAY_MS);
  const folders = driveFolders;
  const setFolders = setDriveFolders;
  const folder = () => folders().at(-1);

  const [listing, { refetch }] = createResource(
    () =>
      enabled().length > 0 && {
        account: folder()?.accountId ?? activeAccount(),
        section: (folder() ? "folder" : query() ? "search" : section()) as DriveSection,
        query: folder()?.id ?? (query() || null),
        version: dataVersion(),
      },
    ({ account, section, query }) => commands.driveFiles(account, section, query),
  );
  const items = () =>
    [...(ready(listing)?.files ?? [])].sort(
      (a, b) =>
        Number(driveKind(b.mime_type) === "folder") - Number(driveKind(a.mime_type) === "folder"),
    );
  const problems = () => ready(listing)?.problems ?? [];

  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);
  const selected = createMemo(() => {
    const index = items().findIndex((file) => driveKey(file) === selectedKey());
    return index === -1 ? 0 : index;
  });
  const current = () => items()[selected()];
  // j held down walks the list; only the row it stops on is previewed.
  const shown = createDebounced(current, PREVIEW_DELAY_MS);

  createEffect(() => {
    const request = driveRequest();
    if (!request) return;
    setFolders([]);
    // The file may be in any account: a filter on another one would hide it.
    setAccount(null);
    setSearch(request.query);
    setSelectedKey(request.key);
    setPreviewOpen(true);
    setDriveRequest(null);
  });

  createEffect(() => {
    if (listing.state === "ready" && props.focused)
      queueMicrotask(() => focusPaneIfIdle(props.paneIndex));
  });

  const focusList = () =>
    document
      .querySelector<HTMLElement>(`[data-pane-index="${props.paneIndex}"] [role="listbox"]`)
      ?.focus();

  const open = (file: DriveFileView | undefined) => {
    if (!file) return;
    if (driveKind(file.mime_type) === "folder") {
      setFolders((stack) => [
        ...stack,
        { accountId: file.account_id, id: file.id, name: file.name },
      ]);
      setSelectedKey(null);
      setPreviewOpen(false);
    } else setPreviewOpen(true);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!(event.target instanceof HTMLElement) || event.target.getAttribute("role") !== "listbox")
      return;
    const file = current();
    if (event.key === "/") searchField?.focus();
    else if (event.key === "Escape" && previewOpen()) setPreviewOpen(false);
    else if (event.key === "o" && file) openInDrive(file);
    else if (event.key === "s") {
      setFolders([]);
      setSearch("");
      setSection((now) => (now === "recent" ? "starred" : "recent"));
    } else if (event.key === "Backspace" && folder()) setFolders((stack) => stack.slice(0, -1));
    else if (event.key === "]" || event.key === "[") {
      setFolders([]);
      setAccount(cycleAccount(switchable(), activeAccount(), event.key === "]" ? 1 : -1));
    } else return;
    event.preventDefault();
  };

  const fileMenu = (key: string): RowMenuItem[][] => {
    const file = items().find((entry) => driveKey(entry) === key);
    if (!file) return [];
    setSelectedKey(key);
    const folder = driveKind(file.mime_type) === "folder";
    return [
      [
        { label: folder ? t("Open folder") : t("Preview"), run: () => open(file) },
        { label: t("Open in Drive"), run: () => openInDrive(file) },
      ],
    ];
  };

  const tab = (value: "recent" | "starred", label: string) => (
    <button
      type="button"
      aria-pressed={!folder() && !query() && section() === value}
      onClick={() => {
        setFolders([]);
        setSearch("");
        setSection(value);
      }}
      class="h-6 rounded-md px-2 text-xs text-muted hover:text-text aria-pressed:bg-elev-2 aria-pressed:text-text"
    >
      {label}
    </button>
  );

  const [paneWidth, setPaneWidth] = createColumnWidth("detail-drive", DETAIL_WIDTH);
  const showAccount = () => activeAccount() === null && enabled().length > 1;

  return (
    <div class="flex h-full min-h-0">
      <section
        aria-label={t("Google Drive")}
        onKeyDown={onKeyDown}
        class="relative flex min-w-72 flex-1 flex-col"
        classList={{ "border-r border-border": previewOpen() }}
      >
        <div class="flex flex-col gap-2 border-b border-border px-3 py-2">
          <div class="flex items-center gap-2">
            <span class="flex items-center gap-1">
              {tab("recent", t("Recent"))}
              {tab("starred", t("Starred"))}
            </span>
            <span class="ml-auto flex items-center">
              <AccountSwitcher
                accounts={switchable()}
                selected={activeAccount()}
                onSelect={(id) => {
                  setFolders([]);
                  setAccount(id);
                }}
                label={t("Google accounts")}
              />
            </span>
          </div>
          <label class="flex h-8 items-center gap-2 rounded-md border border-border bg-bg px-2 focus-within:border-accent">
            <Search size={13} class="shrink-0 text-muted" />
            <input
              {...NO_TEXT_ASSIST}
              ref={searchField}
              type="search"
              aria-label={t("Search Drive")}
              placeholder={t("Search Drive by name or content")}
              value={search()}
              onInput={(event) => {
                setFolders([]);
                setSearch(event.currentTarget.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setSearch("");
                if (event.key === "Escape" || event.key === "Enter" || event.key === "ArrowDown") {
                  event.preventDefault();
                  event.stopPropagation();
                  focusList();
                }
              }}
              class="h-full flex-1 bg-transparent text-sm text-text placeholder:text-muted focus:outline-none"
            />
          </label>
          <Show when={folders().length > 0}>
            <nav aria-label={t("Folder path")} class="flex min-w-0 items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => setFolders([])}
                class="shrink-0 text-muted hover:text-text"
              >
                {query() ? t("Results") : section() === "starred" ? t("Starred") : t("Recent")}
              </button>
              <For each={folders()}>
                {(entry, index) => (
                  <>
                    <ChevronRight size={11} class="shrink-0 text-muted" />
                    <button
                      type="button"
                      aria-current={index() === folders().length - 1 ? "page" : undefined}
                      onClick={() => setFolders((stack) => stack.slice(0, index() + 1))}
                      class="truncate text-muted hover:text-text aria-[current=page]:text-text"
                    >
                      {entry.name}
                    </button>
                  </>
                )}
              </For>
            </nav>
          </Show>
        </div>
        <For each={problems()}>
          {(problem) => (
            <div
              role="alert"
              class="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-danger"
            >
              <span class="min-w-0 flex-1">
                {problem.email} : {t(problem.message)}
              </span>
              <GoogleButton
                label={t("Reconnect")}
                driveFor={problem.account_id}
                onError={(message) => message && showToast(message, "error")}
                small
              />
            </div>
          )}
        </For>
        <RowMenu class="min-h-0 flex-1" itemsFor={fileMenu}>
          <List
            items={items()}
            {...loadState(listing, refetch)}
            label={t("Drive files")}
            rowHeight={56}
            selectedIndex={selected()}
            onSelect={(index) =>
              setSelectedKey(items()[index] ? driveKey(items()[index] as DriveFileView) : null)
            }
            onOpen={(index) => open(items()[index])}
            empty={
              <Show when={accounts.state === "ready" && listing.state !== "pending"}>
                <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted">
                  <Show
                    when={enabled().length > 0}
                    fallback={
                      <>
                        <p>{t("Turn Drive on for a Google account to see your files here.")}</p>
                        <button
                          type="button"
                          onClick={() => openApps("drive")}
                          class="h-8 rounded-md border border-border px-3 hover:text-text"
                        >
                          {t("Turn on Drive in Apps")}
                        </button>
                      </>
                    }
                  >
                    <p>
                      {folder()
                        ? t("This folder is empty.")
                        : query()
                          ? t("No files match “{query}”.", { query: query() })
                          : section() === "starred"
                            ? t("No starred files.")
                            : t("No files yet.")}
                    </p>
                  </Show>
                </div>
              </Show>
            }
            renderRow={(file) => (
              <DriveRow
                file={file}
                account={showAccount() ? accountOf(file.account_id) : undefined}
              />
            )}
          />
        </RowMenu>
      </section>
      <Show when={previewOpen()}>
        <aside
          aria-label={t("Preview")}
          style={{ width: `${paneWidth()}px` }}
          class="relative hidden max-w-[calc(100%-18rem)] shrink-0 @3xl:flex"
        >
          <ResizeHandle
            side="right"
            width={paneWidth()}
            onChange={setPaneWidth}
            {...DETAIL_WIDTH}
          />
          <Show when={shown()} keyed>
            {(file) => <DrivePreview file={file} onOpenFolder={() => open(file)} />}
          </Show>
        </aside>
      </Show>
    </div>
  );
}

export function openInDrive(file: DriveFileView): void {
  if (file.web_link) openExternal(file.web_link);
  else showToast(t("This file has no Drive link."), "error");
}

export function DriveIcon(props: { mimeType: string; size?: number }): JSX.Element {
  const kind = () => DRIVE_KINDS[driveKind(props.mimeType)];
  return (
    <span class={`shrink-0 ${kind().color}`} role="img" aria-label={t(kind().label)}>
      <Dynamic component={kind().icon} size={props.size ?? 15} />
    </span>
  );
}

function DriveRow(props: { file: DriveFileView; account?: DriveAccountView }): JSX.Element {
  const details = () =>
    [
      props.file.owner,
      props.file.modified_at ? relativeTime(new Date(props.file.modified_at)) : null,
      props.file.size ? fileSize(Number(props.file.size)) : null,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the list owns the keys (Enter)
    // biome-ignore lint/a11y/noStaticElementInteractions: the row is a listbox option
    <div
      data-row-key={driveKey(props.file)}
      class="flex w-full min-w-0 items-center gap-3 py-1"
      onClick={() => setPreviewOpen(true)}
    >
      <span class="flex size-8 shrink-0 items-center justify-center rounded-md bg-elev-2">
        <DriveIcon mimeType={props.file.mime_type} size={18} />
      </span>
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="truncate font-medium text-text">{props.file.name}</span>
        <span class="truncate text-xs text-muted">{details()}</span>
      </div>
      <Show when={props.account}>
        {(account) => (
          <span title={account().email} class="shrink-0 opacity-70">
            <Avatar name={account().name || account().email} src={account().avatar} size={16} />
          </span>
        )}
      </Show>
    </div>
  );
}

function DrivePreview(props: { file: DriveFileView; onOpenFolder: () => void }): JSX.Element {
  const kind = () => driveKind(props.file.mime_type);
  const [preview, { refetch }] = createResource(
    () => kind() !== "folder" && { account: props.file.account_id, id: props.file.id },
    ({ account, id }) => commands.drivePreview(account, id),
  );
  const rows = () => {
    const text = ready(preview)?.text;
    return kind() === "sheet" && text ? parseCsv(text, SHEET_ROWS) : null;
  };

  return (
    <div class="flex w-full min-w-0 flex-col gap-4 p-8">
      <div class="flex items-center gap-2 text-xs text-muted">
        <DriveIcon mimeType={props.file.mime_type} size={13} />
        <span>{t(DRIVE_KINDS[kind()].label)}</span>
        <Show when={props.file.owner}>{(owner) => <span>· {owner()}</span>}</Show>
        <Show when={props.file.modified_at}>
          {(at) => <span>· {relativeTime(new Date(at()))}</span>}
        </Show>
      </div>
      <h2 class="text-xl font-semibold tracking-tight break-words">{props.file.name}</h2>
      <div class="flex flex-wrap gap-2">
        <Show when={kind() === "folder"}>
          <button
            type="button"
            onClick={() => props.onOpenFolder()}
            class="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent px-2 text-xs text-accent-contrast"
          >
            {t("Open folder")}
          </button>
        </Show>
        <button
          type="button"
          onClick={() => openInDrive(props.file)}
          class="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text"
        >
          <ExternalLink size={12} /> {t("Open in Drive")}
        </button>
      </div>
      <Show when={kind() !== "folder"}>
        <div class="min-h-0 flex-1 overflow-auto">
          <Switch>
            <Match when={preview.error}>
              <ErrorState
                message={errorMessage(preview.error, t("Couldn't load the preview."))}
                onRetry={refetch}
              />
            </Match>
            <Match when={!ready(preview)}>
              <SkeletonText label={t("the preview")} />
            </Match>
            <Match when={rows()}>{(table) => <SheetTable rows={table()} />}</Match>
            <Match when={ready(preview)?.text}>
              {(text) => (
                <pre class="font-sans text-sm leading-relaxed whitespace-pre-wrap break-words">
                  {text()}
                </pre>
              )}
            </Match>
            <Match when={ready(preview)?.thumbnail}>
              {(src) => (
                <img
                  src={src()}
                  alt={t("Preview of {name}", { name: props.file.name })}
                  class="max-h-96 rounded-md border border-border object-contain"
                />
              )}
            </Match>
            <Match when={true}>
              <p class="text-sm text-muted">{t("No preview for this file.")}</p>
            </Match>
          </Switch>
          <Show when={ready(preview)?.truncated}>
            <p class="mt-3 text-xs text-muted">
              {t("Preview cut: open it in Drive for the rest.")}
            </p>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function SheetTable(props: { rows: string[][] }): JSX.Element {
  const [head, ...body] = props.rows;
  return (
    <table class="w-full border-collapse text-xs">
      <Show when={head}>
        {(cells) => (
          <thead>
            <tr>
              <For each={cells()}>
                {(cell) => (
                  <th class="border border-border bg-elev-1 px-2 py-1 text-left font-medium">
                    {cell}
                  </th>
                )}
              </For>
            </tr>
          </thead>
        )}
      </Show>
      <tbody>
        <For each={body}>
          {(row) => (
            <tr>
              <For each={row}>
                {(cell) => <td class="border border-border px-2 py-1 align-top">{cell}</td>}
              </For>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  );
}
