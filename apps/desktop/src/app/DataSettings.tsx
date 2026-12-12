import Download from "lucide-solid/icons/download";
import Upload from "lucide-solid/icons/upload";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands as ipc, type ServiceStorage, type StorageService } from "../bindings";
import { t } from "../i18n";
import { Card } from "../ui/Card";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { secondaryButton } from "../ui/inputs";
import { TINT_BG, type Tint } from "../ui/OrbitRing";
import { SectionHeader } from "../ui/SectionHeader";
import { ready } from "./blocks";
import { fileSize } from "./drop";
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

/** What each service keeps on this device; caches can be emptied, Orbit fills them again. */
export function StorageCard(): JSX.Element {
  const [usage, { refetch }] = createResource(() => ipc.storageUsage());
  const entries = () => (ready(usage) ?? []).filter((entry) => total(entry) > 0);
  const sum = () => entries().reduce((bytes, entry) => bytes + total(entry), 0);

  const clear = (service: StorageService) =>
    ipc
      .clearCache(service)
      .then(() => refetch())
      .catch((failure: unknown) => showError(failure, t("Couldn't clear this cache.")));

  return (
    <Card class="flex flex-col gap-3" aria-label={t("Storage")}>
      <SectionHeader
        plain
        title={t("Storage")}
        action={
          <Show when={ready(usage)}>
            <span class="font-mono text-mono text-muted">{fileSize(sum())}</span>
          </Show>
        }
      />
      <Show when={sum() > 0}>
        <div class="flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-hover" aria-hidden="true">
          <For each={entries()}>
            {(entry) => (
              <span
                class={`h-full ${TINT_BG[SERVICES[entry.service].tint]}`}
                style={{ width: `${(total(entry) / sum()) * 100}%` }}
              />
            )}
          </For>
        </div>
      </Show>
      <ul class="flex flex-col gap-1.5 text-row">
        <For each={entries()}>
          {(entry) => (
            <li class="flex h-7 items-center gap-2.5">
              <span
                aria-hidden="true"
                class={`size-1.5 shrink-0 rounded-full ${TINT_BG[SERVICES[entry.service].tint]}`}
              />
              <span class="min-w-0 flex-1 truncate">{t(SERVICES[entry.service].label)}</span>
              <Show when={cache(entry) > 0}>
                <span class="text-meta text-muted">
                  {t("{size} cache", { size: fileSize(cache(entry)) })}
                </span>
                <button
                  type="button"
                  class="rounded-key px-1.5 text-meta text-accent hover:bg-hover"
                  aria-label={t("Clear the {service} cache", {
                    service: t(SERVICES[entry.service].label),
                  })}
                  onClick={() => void clear(entry.service)}
                >
                  {t("Clear")}
                </button>
              </Show>
              <span class="w-20 shrink-0 text-right font-mono text-mono text-muted">
                {fileSize(total(entry))}
              </span>
            </li>
          )}
        </For>
      </ul>
      <p class="text-meta text-muted">
        {t("Caches hold photos and media Orbit downloads again when they show.")}
      </p>
    </Card>
  );
}

/** Export settings and the workspace; import settings from an export. Secrets stay behind. */
export function MoveDataCard(): JSX.Element {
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
    <Card class="flex flex-col gap-3" aria-label={t("Move your data")}>
      <SectionHeader plain title={t("Move your data")} />
      <div class="flex items-start justify-between gap-3 text-row">
        <div class="flex min-w-0 flex-col">
          <span>{t("Export everything")}</span>
          <span class="text-meta text-muted">
            {t(
              "Your settings.json and a copy of the database: mail, docs, tasks, calendars. Passwords, tokens and keys stay in the keychain and are never exported.",
            )}
          </span>
        </div>
        <button type="button" class={secondaryButton} onClick={() => void exportAll()}>
          <Download size={14} /> {t("Export…")}
        </button>
      </div>
      <div class="flex items-start justify-between gap-3 border-t border-border pt-3 text-row">
        <div class="flex min-w-0 flex-col">
          <span>{t("Import settings")}</span>
          <span class="text-meta text-muted">
            {t("Pick the settings.json of an export: it replaces this device's settings.")}
          </span>
        </div>
        <button type="button" class={secondaryButton} onClick={() => setConfirming(true)}>
          <Upload size={14} /> {t("Import…")}
        </button>
      </div>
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
