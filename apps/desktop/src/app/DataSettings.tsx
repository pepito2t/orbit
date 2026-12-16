import ChevronRight from "lucide-solid/icons/chevron-right";
import Database from "lucide-solid/icons/database";
import FileCog from "lucide-solid/icons/file-cog";
import Folder from "lucide-solid/icons/folder";
import HardDrive from "lucide-solid/icons/hard-drive";
import {
  type Component,
  createResource,
  createSignal,
  For,
  type JSX,
  type Resource,
  Show,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { commands as ipc, type ServiceStorage, type StorageService } from "../bindings";
import { intlLocale, t } from "../i18n";
import { IS_MAC } from "../keymap/keymap";
import { Card } from "../ui/Card";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { copyText } from "../ui/clipboard";
import { secondaryButton } from "../ui/inputs";
import { TINT_BG, type Tint } from "../ui/OrbitRing";
import { SectionHeader } from "../ui/SectionHeader";
import { AppleNotesImport } from "./AppleNotesImport";
import { ready } from "./blocks";
import { fileSize } from "./drop";
import { errorMessage } from "./errors";
import { NotesFolderNotice } from "./NotesFolderNotice";
import { showError, showSuccess } from "./state";

const SERVICES: Record<StorageService, { label: string; tint: Tint }> = {
  mail: { label: "Mail", tint: "mail" },
  calendar: { label: "Calendar", tint: "task" },
  forges: { label: "Forges", tint: "forge" },
  telegram: { label: "Telegram", tint: "person" },
  whatsapp: { label: "WhatsApp", tint: "file" },
  agent: { label: "Agent", tint: "agent" },
  workspace: { label: "Docs, tasks and search", tint: "doc" },
};

const cache = (entry: ServiceStorage) => entry.cache_bytes ?? 0;
const total = (entry: ServiceStorage) => (entry.data_bytes ?? 0) + cache(entry);

const GIGABYTE = 1024 * 1024 * 1024;
/** Storage reads in GB once it gets there, like the system's own storage panel. */
const storageSize = (bytes: number): string =>
  bytes >= GIGABYTE
    ? new Intl.NumberFormat(intlLocale(), {
        style: "unit",
        unit: "gigabyte",
        unitDisplay: "short",
        maximumFractionDigits: 1,
      }).format(bytes / GIGABYTE)
    : fileSize(bytes);

const onThisDevice = () => (IS_MAC ? t("On this Mac") : t("On this device"));

const textLink = "shrink-0 rounded-key px-1 text-meta font-medium text-accent hover:underline";

type ClearCaches = (services: StorageService[]) => Promise<unknown>;

/** Settings › Data: what Orbit keeps, where it lives on this device, and how to move it. */
export function DataSettings(): JSX.Element {
  const [usage, { refetch }] = createResource(() => ipc.storageUsage());
  const clear: ClearCaches = (services) =>
    Promise.all(services.map((service) => ipc.clearCache(service)))
      .then(() => refetch())
      .catch((failure: unknown) => showError(failure, t("Couldn't clear this cache.")));
  return (
    <div class="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-start gap-5">
      <div class="flex flex-col gap-2.5">
        <StorageCard usage={usage} clear={clear} />
        <OnThisDeviceCard usage={usage} clear={clear} />
      </div>
      <MoveDataCard />
    </div>
  );
}

/** What each service keeps on this device; a cache can be emptied, Orbit fills it again. */
function StorageCard(props: {
  usage: Resource<ServiceStorage[]>;
  clear: ClearCaches;
}): JSX.Element {
  const entries = () => (ready(props.usage) ?? []).filter((entry) => total(entry) > 0);
  const sum = () => entries().reduce((bytes, entry) => bytes + total(entry), 0);
  return (
    <Card class="flex flex-col gap-2.5 px-4" aria-label={t("Storage")}>
      <SectionHeader
        plain
        title={t("Storage")}
        action={
          <Show when={ready(props.usage)}>
            <span class="font-mono text-mono text-muted">{storageSize(sum())}</span>
          </Show>
        }
      />
      <Show when={sum() > 0}>
        <div class="flex h-1.5 gap-0.5" aria-hidden="true">
          <For each={entries()}>
            {(entry) => (
              <span
                class={`h-full rounded-full ${TINT_BG[SERVICES[entry.service].tint]}`}
                style={{ width: `${(total(entry) / sum()) * 100}%` }}
              />
            )}
          </For>
        </div>
      </Show>
      <ul class="flex flex-col text-row">
        <For each={entries()}>
          {(entry) => (
            <li class="group flex h-7.5 items-center gap-2.5">
              <span
                aria-hidden="true"
                class={`size-1.5 shrink-0 rounded-full ${TINT_BG[SERVICES[entry.service].tint]}`}
              />
              <span class="min-w-0 flex-1 truncate">{t(SERVICES[entry.service].label)}</span>
              <Show when={cache(entry) > 0}>
                <button
                  type="button"
                  class={`${textLink} opacity-0 group-hover:opacity-100 focus-visible:opacity-100`}
                  aria-label={t("Clear the {service} cache", {
                    service: t(SERVICES[entry.service].label),
                  })}
                  title={t("{size} cache", { size: fileSize(cache(entry)) })}
                  onClick={() => void props.clear([entry.service])}
                >
                  {t("Clear")}
                </button>
              </Show>
              <span class="shrink-0 text-right font-mono text-mono text-muted">
                {storageSize(total(entry))}
              </span>
            </li>
          )}
        </For>
      </ul>
    </Card>
  );
}

function Row(props: {
  icon: Component<{ size?: number; class?: string }>;
  label: string;
  detail?: JSX.Element;
  title?: string;
  children?: JSX.Element;
}): JSX.Element {
  return (
    <li class="flex h-9.5 items-center gap-2.5 text-row" title={props.title}>
      <Dynamic component={props.icon} size={14} class="shrink-0 text-muted" aria-hidden="true" />
      <span class="shrink-0">{props.label}</span>
      <span class="min-w-0 flex-1 truncate text-right text-meta text-muted">{props.detail}</span>
      {props.children}
    </li>
  );
}

function CopyLink(props: { text: string; label: string }): JSX.Element {
  const [state, setState] = createSignal<"idle" | "done" | "failed">("idle");
  return (
    <button
      type="button"
      class={textLink}
      aria-label={t("Copy {what}", { what: props.label })}
      onClick={() => void copyText(props.text).then((done) => setState(done ? "done" : "failed"))}
    >
      {state() === "done" ? t("Copied") : state() === "failed" ? t("Couldn't copy") : t("Copy")}
    </button>
  );
}

/** Cache, database and notes folder: the files Orbit keeps on this device. */
function OnThisDeviceCard(props: {
  usage: Resource<ServiceStorage[]>;
  clear: ClearCaches;
}): JSX.Element {
  const [info] = createResource(() => ipc.appInfo());
  const [folder, { mutate }] = createResource(() => ipc.notesFolder());
  const [error, setError] = createSignal<string | null>(null);
  const cached = () => (ready(props.usage) ?? []).filter((entry) => cache(entry) > 0);
  const cacheBytes = () => cached().reduce((bytes, entry) => bytes + cache(entry), 0);

  const move = async () => {
    try {
      const moved = await ipc.moveNotesFolder();
      if (moved !== null) mutate(moved);
      setError(null);
    } catch (failure) {
      console.error("move_notes_folder failed", failure);
      setError(errorMessage(failure, t("Couldn't move the notes folder.")));
    }
  };

  return (
    <Card class="flex flex-col gap-1 px-4" aria-label={onThisDevice()}>
      <SectionHeader plain title={onThisDevice()} />
      <NotesFolderNotice />
      <ul class="flex flex-col">
        <Row
          icon={HardDrive}
          label={t("Local cache")}
          title={t("Caches hold photos and media Orbit downloads again when they show.")}
          detail={t("{size} · rebuilt automatically", { size: fileSize(cacheBytes()) })}
        >
          <Show when={cacheBytes() > 0}>
            <button
              type="button"
              class={textLink}
              onClick={() => void props.clear(cached().map((entry) => entry.service))}
            >
              {t("Clear")}
            </button>
          </Show>
        </Row>
        <Show when={ready(info)}>
          {(current) => (
            <Row
              icon={Database}
              label={t("Database (SQLite)")}
              title={t(
                "The database stays on this device; to back it up, copy this file while the app is closed. Sync (Settings › Account) never sends mail or agent conversations.",
              )}
              detail={<span class="font-mono text-mono">{current().database_path}</span>}
            >
              <CopyLink text={current().database_path} label={t("Database (SQLite)")} />
            </Row>
          )}
        </Show>
        <Row
          icon={Folder}
          label={t("Notes folder (Markdown)")}
          title={t(
            "Every doc is also a .md file in this folder: edit it in any editor, Orbit merges the changes and syncs them. Task descriptions stay in the database.",
          )}
          detail={
            <Show
              when={ready(folder)}
              fallback={t("No notes folder yet: docs are kept in the database until you pick one.")}
            >
              {(path) => <span class="font-mono text-mono">{path()}</span>}
            </Show>
          }
        >
          <Show when={ready(folder)}>
            {(path) => <CopyLink text={path()} label={t("Notes folder (Markdown)")} />}
          </Show>
          <button type="button" class={textLink} onClick={() => void move()}>
            {ready(folder) ? t("Move…") : t("Choose…")}
          </button>
        </Row>
      </ul>
      <Show when={error()}>{(message) => <p class="text-meta text-danger">{message()}</p>}</Show>
    </Card>
  );
}

/** Export settings and the workspace; import settings from an export. Secrets stay behind. */
function MoveDataCard(): JSX.Element {
  const [confirming, setConfirming] = createSignal(false);

  const exportAll = () =>
    ipc
      .exportData()
      .then((folder) => {
        if (folder) showSuccess(t("Exported to {folder}", { folder }));
      })
      .catch((failure: unknown) => showError(failure, t("Couldn't export.")));

  const importSettings = () => {
    setConfirming(false);
    ipc
      .importSettings()
      .then((imported) => {
        if (imported) showSuccess(t("Settings imported."));
      })
      .catch((failure: unknown) => showError(failure, t("Couldn't import these settings.")));
  };

  return (
    <Card class="flex flex-col gap-1.5 px-4" aria-label={t("Move your data")}>
      <SectionHeader
        plain
        title={t("Move your data")}
        action={
          <button
            type="button"
            class={`${secondaryButton} h-7.5 px-2.5`}
            title={t(
              "Your settings.json and a copy of the database: mail, docs, tasks, calendars. Passwords, tokens and keys stay in the keychain and are never exported.",
            )}
            onClick={() => void exportAll()}
          >
            {t("Export everything")}
          </button>
        }
      />
      <button
        type="button"
        title={t("Pick the settings.json of an export: it replaces this device's settings.")}
        onClick={() => setConfirming(true)}
        class="-mx-2 flex h-9.5 items-center gap-2.5 rounded-key px-2 text-left text-row hover:bg-hover"
      >
        <FileCog size={14} class="shrink-0 text-muted" aria-hidden="true" />
        <span class="flex-1 truncate">{t("Import settings")}</span>
        <span class="text-meta text-muted">settings.json</span>
        <ChevronRight size={14} class="text-muted" aria-hidden="true" />
      </button>
      <Show when={IS_MAC}>
        <AppleNotesImport />
      </Show>
      <ConfirmDialog
        open={confirming()}
        title={t("Replace this device's settings?")}
        message={t(
          "Appearance, shortcuts, notifications and AI providers take the imported values. Accounts and data stay as they are.",
        )}
        confirmLabel={t("Choose a file…")}
        onConfirm={importSettings}
        onCancel={() => setConfirming(false)}
      />
    </Card>
  );
}
