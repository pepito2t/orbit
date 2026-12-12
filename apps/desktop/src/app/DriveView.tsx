import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ChevronRight from "lucide-solid/icons/chevron-right";
import ExternalLink from "lucide-solid/icons/external-link";
import LayoutGrid from "lucide-solid/icons/layout-grid";
import LayoutList from "lucide-solid/icons/layout-list";
import Search from "lucide-solid/icons/search";
import UploadIcon from "lucide-solid/icons/upload";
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
  type UploadSource,
} from "../bindings";
import { t } from "../i18n";
import { AccountSwitcher, cycleAccount, type SwitchableAccount } from "../ui/AccountSwitcher";
import { Avatar } from "../ui/Avatar";
import { DETAIL_WIDTH } from "../ui/DetailPane";
import { EmptyState, ErrorState, SkeletonText } from "../ui/Feedback";
import {
  iconButton,
  menuContent,
  menuItem,
  NO_TEXT_ASSIST,
  primaryButton,
  secondaryButton,
  smallButton,
} from "../ui/inputs";
import { List } from "../ui/List";
import { createColumnWidth, ResizeHandle } from "../ui/ResizeHandle";
import { RowMenu, type RowMenuItem } from "../ui/RowMenu";
import { openApps } from "./AppsSettings";
import { dataVersion, loadState, ready } from "./blocks";
import { DriveGrid } from "./DriveGrid";
import {
  createDebounced,
  DRIVE_KINDS,
  DRIVE_ROOT,
  driveAccount,
  driveFolders,
  driveGroup,
  driveKey,
  driveKind,
  driveLayout,
  driveRequest,
  driveSearch,
  driveSection,
  driveSort,
  parseCsv,
  previewOpen,
  setDriveAccount,
  setDriveFolders,
  setDriveLayout,
  setDriveRequest,
  setDriveSearch,
  setDriveSection,
  setDriveSort,
  setPreviewOpen,
  sortFiles,
} from "./drive";
import { clearFinishedUploads, percent, uploads } from "./drive-uploads";
import { dropHover, dropZone, fileSize } from "./drop";
import { errorMessage } from "./errors";
import { openExternal } from "./links";
import { GoogleButton } from "./MailAccounts";
import { focusPaneIfIdle, showError, showToast } from "./state";
import { clock, relativeTime, shortTime } from "./time-groups";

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
  // Search results come in Drive's relevance order: only a sort by name changes it.
  const items = createMemo(() => {
    const files = ready(listing)?.files ?? [];
    return query() && !folder() && driveSort() === "modified"
      ? files
      : sortFiles(files, driveSort());
  });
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
    if (event.key === "/") openSearch();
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

  const selectIndex = (index: number) =>
    setSelectedKey(items()[index] ? driveKey(items()[index] as DriveFileView) : null);

  const emptyState = () => (
    <Show when={accounts.state === "ready" && listing.state !== "pending"}>
      <Show
        when={enabled().length > 0}
        fallback={
          <EmptyState
            tint="file"
            title={t("Turn Drive on for a Google account to see your files here.")}
            action={{ label: t("Turn on Drive in Apps"), run: () => openApps("drive") }}
          />
        }
      >
        <EmptyState
          tint="file"
          title={
            folder()
              ? t("This folder is empty.")
              : query()
                ? t("No files match “{query}”.", { query: query() })
                : section() === "starred"
                  ? t("No starred files.")
                  : section() === "shared"
                    ? t("Nothing shared with you yet.")
                    : t("No files yet.")
          }
        />
      </Show>
    </Show>
  );

  const [searchOpen, setSearchOpen] = createSignal(false);
  const searchShown = () => searchOpen() || search() !== "";
  const openSearch = () => {
    setSearchOpen(true);
    queueMicrotask(() => searchField?.focus());
  };
  const closeSearch = () => {
    setSearch("");
    setSearchOpen(false);
  };
  const SECTION_LABELS = { recent: "Recent", starred: "Starred", shared: "Shared with me" };
  const rootLabel = () =>
    folders()[0]?.id === DRIVE_ROOT
      ? t("My Drive")
      : query()
        ? t("Results")
        : t(SECTION_LABELS[section()]);

  const [paneWidth, setPaneWidth] = createColumnWidth("detail-drive", DETAIL_WIDTH);
  const showAccount = () => activeAccount() === null && enabled().length > 1;

  const uploadTarget = () => {
    const inside = folder();
    const id =
      inside?.accountId ??
      activeAccount() ??
      (enabled().length === 1 ? enabled()[0]?.account_id : null);
    return id
      ? { account: id, parent: inside?.id ?? DRIVE_ROOT, name: inside?.name ?? t("My Drive") }
      : null;
  };
  const uploadAllowed = () => {
    const target = uploadTarget();
    return !!target && !!accountOf(target.account)?.can_upload;
  };
  const upload = async (paths: string[]) => {
    const target = uploadTarget();
    if (paths.length === 0) return;
    if (!target) return showToast(t("Choose a Google account first to upload."), "error");
    if (!uploadAllowed()) return showToast(t("Allow uploads for this account first."), "error");
    try {
      await commands.driveUpload(target.account, target.parent, paths);
    } catch (failure) {
      showError(failure, t("Couldn't start the upload."));
    }
  };
  const pickAndUpload = async (source: UploadSource) => {
    try {
      await upload(await commands.drivePickUpload(source));
    } catch (failure) {
      showError(failure, t("Couldn't start the upload."));
    }
  };
  let zone: HTMLElement | undefined;

  return (
    <div class="flex h-full min-h-0">
      <section
        ref={(element) => {
          zone = element;
          dropZone(element, (paths) => void upload(paths));
        }}
        aria-label={t("Google Drive")}
        onKeyDown={onKeyDown}
        class="relative flex min-w-72 flex-1 flex-col"
        classList={{ "border-r border-border": previewOpen() }}
      >
        <Show when={dropHover() !== null && dropHover() === zone}>
          <div class="pointer-events-none absolute inset-2 z-10 flex items-center justify-center gap-2 rounded-card border border-dashed border-accent bg-accent-soft text-row text-accent">
            <UploadIcon size={14} />
            {t("Drop files here to upload to {folder}", {
              folder: uploadTarget()?.name ?? t("Drive"),
            })}
          </div>
        </Show>
        <div class="flex flex-col gap-2 border-b border-border px-4 py-2">
          <div class="flex min-h-7 items-center gap-2">
            <nav aria-label={t("Folder path")} class="flex min-w-0 flex-1 items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setFolders((stack) => (stack[0]?.id === DRIVE_ROOT ? stack.slice(0, 1) : []))
                }
                class="shrink-0 text-body font-semibold text-text hover:underline"
              >
                {rootLabel()}
              </button>
              <For each={folders().slice(folders()[0]?.id === DRIVE_ROOT ? 1 : 0)}>
                {(entry) => (
                  <>
                    <ChevronRight size={13} class="shrink-0 text-muted" />
                    <button
                      type="button"
                      aria-current={entry === folder() ? "page" : undefined}
                      onClick={() =>
                        setFolders((stack) => stack.slice(0, stack.indexOf(entry) + 1))
                      }
                      class="truncate text-body text-muted hover:text-text"
                    >
                      {entry.name}
                    </button>
                  </>
                )}
              </For>
            </nav>
            <button
              type="button"
              aria-label={t("Search Drive")}
              title={`${t("Search Drive")} (/)`}
              aria-pressed={searchShown()}
              onClick={() => (searchShown() ? closeSearch() : openSearch())}
              class={`${iconButton} size-7 aria-pressed:bg-selected aria-pressed:text-text`}
            >
              <Search size={14} />
            </button>
            <DropdownMenu>
              <DropdownMenu.Trigger
                title={t("Sort")}
                class="flex h-6 shrink-0 items-center rounded-full border border-border px-2.5 text-meta text-muted hover:bg-hover hover:text-text"
              >
                {driveSort() === "modified" ? t("Last modified") : t("Name")}
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class={menuContent}>
                  <DropdownMenu.Item class={menuItem} onSelect={() => setDriveSort("modified")}>
                    {t("Last modified")}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item class={menuItem} onSelect={() => setDriveSort("name")}>
                    {t("Name")}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
            <Show
              when={driveLayout() === "grid"}
              fallback={
                <button
                  type="button"
                  onClick={() => setDriveLayout("grid")}
                  class={`${secondaryButton} h-7 px-2.5`}
                >
                  <LayoutGrid size={13} /> {t("Grid")}
                </button>
              }
            >
              <button
                type="button"
                onClick={() => setDriveLayout("list")}
                class={`${secondaryButton} h-7 px-2.5`}
              >
                <LayoutList size={13} /> {t("List")}
              </button>
            </Show>
            <Show when={switchable().length > 1}>
              <AccountSwitcher
                accounts={switchable()}
                selected={activeAccount()}
                onSelect={(id) => {
                  setFolders([]);
                  setAccount(id);
                }}
                label={t("Google accounts")}
              />
            </Show>
            <Show
              when={!uploadTarget() || uploadAllowed()}
              fallback={
                <GoogleButton
                  label={t("Allow uploads")}
                  driveFor={uploadTarget()?.account}
                  onError={(message) => message && showToast(message, "error")}
                  small
                />
              }
            >
              <DropdownMenu>
                <DropdownMenu.Trigger
                  disabled={!uploadTarget()}
                  title={uploadTarget() ? undefined : t("Choose a Google account first to upload.")}
                  class={`${primaryButton} h-7 px-3`}
                >
                  {t("Upload")}
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content class={menuContent}>
                    <DropdownMenu.Item
                      class={menuItem}
                      onSelect={() => void pickAndUpload("files")}
                    >
                      {t("Upload files…")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      class={menuItem}
                      onSelect={() => void pickAndUpload("folder")}
                    >
                      {t("Upload a folder…")}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu>
            </Show>
          </div>
          <Show when={searchShown()}>
            <label class="flex h-8 items-center gap-2 rounded-tile border border-border-strong bg-elev-2 px-2.5 focus-within:border-accent">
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
                  if (event.key === "Escape") closeSearch();
                  if (
                    event.key === "Escape" ||
                    event.key === "Enter" ||
                    event.key === "ArrowDown"
                  ) {
                    event.preventDefault();
                    event.stopPropagation();
                    focusList();
                  }
                }}
                class="h-full flex-1 bg-transparent text-row text-text placeholder:text-muted focus:outline-none"
              />
            </label>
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
          <Show
            when={driveLayout() === "grid"}
            fallback={
              <List
                items={items()}
                {...loadState(listing, refetch)}
                label={t("Drive files")}
                rowHeight={56}
                selectedIndex={selected()}
                onSelect={selectIndex}
                onOpen={(index) => open(items()[index])}
                empty={emptyState()}
                renderRow={(file) => (
                  <DriveRow
                    file={file}
                    account={showAccount() ? accountOf(file.account_id) : undefined}
                  />
                )}
              />
            }
          >
            <DriveGrid
              items={items()}
              {...loadState(listing, refetch)}
              label={t("Drive files")}
              keyOf={driveKey}
              selectedIndex={selected()}
              onSelect={selectIndex}
              onOpen={(index) => open(items()[index])}
              empty={emptyState()}
              sectionOf={
                driveSort() === "modified"
                  ? (file) => t(driveGroup(file.modified_at, clock()))
                  : undefined
              }
              renderCard={(file) => (
                <DriveCard
                  file={file}
                  account={showAccount() ? accountOf(file.account_id) : undefined}
                />
              )}
              footer={
                <Show when={uploadAllowed()}>
                  <button
                    type="button"
                    onClick={() => void pickAndUpload("files")}
                    class="flex h-18 w-full items-center justify-center gap-2 rounded-card border border-dashed border-border-strong text-row text-muted hover:bg-hover hover:text-text"
                  >
                    <UploadIcon size={14} />
                    {t("Drop files here to upload to {folder}", {
                      folder: uploadTarget()?.name ?? t("Drive"),
                    })}
                  </button>
                </Show>
              }
            />
          </Show>
        </RowMenu>
        <UploadsPanel />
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

function UploadsPanel(): JSX.Element {
  const finished = () =>
    uploads().some((upload) => upload.state === "done" || upload.state === "failed");
  return (
    <Show when={uploads().length > 0}>
      <section
        aria-label={t("Uploads")}
        class="flex max-h-44 flex-col gap-2 overflow-auto border-t border-border px-4 py-2.5"
      >
        <div class="flex items-center justify-between text-meta font-semibold text-muted">
          {t("Uploads")}
          <Show when={finished()}>
            <button type="button" onClick={clearFinishedUploads} class={smallButton}>
              {t("Clear")}
            </button>
          </Show>
        </div>
        <For each={uploads()}>
          {(upload) => (
            <div class="flex flex-col gap-1">
              <div class="flex items-center gap-2 text-row">
                <span class="min-w-0 flex-1 truncate">{upload.name}</span>
                <span
                  class="shrink-0 text-meta text-muted"
                  classList={{ "text-danger": upload.state === "failed" }}
                >
                  {upload.state === "failed"
                    ? t(upload.error ?? "Upload failed.")
                    : upload.state === "done"
                      ? t("Done")
                      : upload.state === "queued"
                        ? t("Waiting")
                        : `${percent(upload)}%`}
                </span>
              </div>
              <Show when={upload.state === "running" || upload.state === "queued"}>
                <div
                  role="progressbar"
                  aria-label={upload.name}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent(upload)}
                  class="h-1 overflow-hidden rounded-full bg-hover"
                >
                  <div class="h-full bg-accent" style={{ width: `${percent(upload)}%` }} />
                </div>
              </Show>
            </div>
          )}
        </For>
      </section>
    </Show>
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

function driveDetails(file: DriveFileView): string {
  return [
    file.owner,
    file.modified_at ? relativeTime(new Date(file.modified_at)) : null,
    file.size ? fileSize(Number(file.size)) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function DriveRow(props: { file: DriveFileView; account?: DriveAccountView }): JSX.Element {
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the list owns the keys (Enter)
    // biome-ignore lint/a11y/noStaticElementInteractions: the row is a listbox option
    <div
      data-row-key={driveKey(props.file)}
      class="flex w-full min-w-0 items-center gap-3 py-1"
      onClick={() => setPreviewOpen(true)}
    >
      <span class="flex size-8 shrink-0 items-center justify-center rounded-tile border border-border bg-elev-2">
        <DriveIcon mimeType={props.file.mime_type} size={16} />
      </span>
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="truncate font-medium text-text">{props.file.name}</span>
        <span class="truncate text-meta text-muted">{driveDetails(props.file)}</span>
      </div>
      <Show when={props.account}>
        {(account) => (
          <span title={account().email} class="shrink-0">
            <Avatar name={account().name || account().email} src={account().avatar} size={16} />
          </span>
        )}
      </Show>
    </div>
  );
}

/** "2h · Sam": when it changed, and its owner's first name. */
function cardMeta(file: DriveFileView): string {
  const owner = file.owner?.split(" ")[0];
  return [file.modified_at ? shortTime(new Date(file.modified_at)) : null, owner]
    .filter(Boolean)
    .join(" · ");
}

function DriveCard(props: { file: DriveFileView; account?: DriveAccountView }): JSX.Element {
  return (
    <div class="flex flex-col">
      <span class="flex size-[1.625rem] shrink-0 items-center justify-center rounded-key border border-border bg-bg">
        <DriveIcon mimeType={props.file.mime_type} size={14} />
      </span>
      <span class="mt-3 truncate text-row font-medium text-text" title={props.file.name}>
        {props.file.name}
      </span>
      <span class="mt-2 flex h-4 items-center gap-2">
        <span class="min-w-0 flex-1 truncate text-meta text-muted">{cardMeta(props.file)}</span>
        <span class="flex shrink-0 -space-x-1">
          <Show when={props.file.owner}>
            {(owner) => (
              <span title={owner()}>
                <Avatar name={owner()} size={16} />
              </span>
            )}
          </Show>
          <Show when={props.account}>
            {(account) => (
              <span title={account().email}>
                <Avatar name={account().name || account().email} src={account().avatar} size={16} />
              </span>
            )}
          </Show>
        </span>
      </span>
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
    <div class="flex w-full min-w-0 flex-col gap-4 px-5 py-4">
      <div class="flex items-center gap-2 text-meta text-muted">
        <DriveIcon mimeType={props.file.mime_type} size={13} />
        <span>{t(DRIVE_KINDS[kind()].label)}</span>
        <Show when={props.file.owner}>{(owner) => <span>· {owner()}</span>}</Show>
        <Show when={props.file.modified_at}>
          {(at) => <span>· {relativeTime(new Date(at()))}</span>}
        </Show>
      </div>
      <h2 class="text-title font-semibold break-words">{props.file.name}</h2>
      <div class="flex flex-wrap gap-2">
        <Show when={kind() === "folder"}>
          <button type="button" onClick={() => props.onOpenFolder()} class={primaryButton}>
            {t("Open folder")}
          </button>
        </Show>
        <button type="button" onClick={() => openInDrive(props.file)} class={secondaryButton}>
          <ExternalLink size={13} /> {t("Open in Drive")}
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
                <pre class="font-sans text-row leading-relaxed whitespace-pre-wrap break-words">
                  {text()}
                </pre>
              )}
            </Match>
            <Match when={ready(preview)?.thumbnail}>
              {(src) => (
                <img
                  src={src()}
                  alt={t("Preview of {name}", { name: props.file.name })}
                  class="max-h-96 rounded-card border border-border object-contain"
                />
              )}
            </Match>
            <Match when={true}>
              <p class="text-row text-muted">{t("No preview for this file.")}</p>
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
