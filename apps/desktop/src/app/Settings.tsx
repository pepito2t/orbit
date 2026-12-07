import { Tabs } from "@kobalte/core/tabs";
import Bell from "lucide-solid/icons/bell";
import Bot from "lucide-solid/icons/bot";
import CircleUser from "lucide-solid/icons/circle-user";
import Copy from "lucide-solid/icons/copy";
import Database from "lucide-solid/icons/database";
import FolderOpen from "lucide-solid/icons/folder-open";
import GitBranch from "lucide-solid/icons/git-branch";
import Keyboard from "lucide-solid/icons/keyboard";
import Mail from "lucide-solid/icons/mail";
import Palette from "lucide-solid/icons/palette";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import Sparkles from "lucide-solid/icons/sparkles";
import { createResource, createSignal, For, type JSX, onCleanup, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  type Delivery,
  commands as ipc,
  type NotificationSettings_Serialize as NotificationSettings,
} from "../bindings";
import type { Command } from "../keymap/keymap";
import {
  chordFromEvent,
  isCustomized,
  keysFor,
  resetAllShortcuts,
  resetShortcut,
  setShortcut,
} from "../keymap/overrides";
import { applyTheme, type ThemePreference, themePreference } from "../theme/theme";
import { Dialog } from "../ui/Dialog";
import { LIST_KEYS } from "../ui/List";
import { Shortcut } from "../ui/Shortcut";
import { AccountSettings } from "./AccountSettings";
import { AiSettings } from "./AiSettings";
import { ready } from "./blocks";
import { ForgeAccounts } from "./ForgeAccounts";
import { MailAccounts } from "./MailAccounts";
import { setSettingsOpen, settingsOpen } from "./state";
import { BOARD_KEYS } from "./TaskBoard";
import { VaultList } from "./VaultList";

const SECTIONS = [
  { value: "appearance", label: "Apparence", icon: Palette },
  { value: "shortcuts", label: "Raccourcis", icon: Keyboard },
  { value: "mail", label: "Mail", icon: Mail },
  { value: "forges", label: "GitHub / GitLab", icon: GitBranch },
  { value: "notifications", label: "Notifications", icon: Bell },
  { value: "vaults", label: "Coffres Markdown", icon: FolderOpen },
  { value: "ai", label: "IA et agents", icon: Sparkles },
  { value: "claude", label: "Claude (MCP)", icon: Bot },
  { value: "data", label: "Données", icon: Database },
  { value: "account", label: "Compte", icon: CircleUser },
] as const;

const card = "rounded-lg border border-border bg-bg p-4";
const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";

export function SettingsDialog(props: { commands: readonly Command[] }): JSX.Element {
  return (
    <Dialog
      open={settingsOpen()}
      onOpenChange={setSettingsOpen}
      title="Réglages"
      class="flex h-[80vh] max-w-4xl flex-col p-5"
    >
      <Tabs orientation="vertical" defaultValue="appearance" class="flex min-h-0 flex-1 gap-5">
        <Tabs.List class="flex w-48 shrink-0 flex-col gap-0.5">
          <For each={SECTIONS}>
            {(section) => (
              <Tabs.Trigger
                value={section.value}
                autofocus={section.value === "appearance"}
                class="flex h-8 items-center gap-2 rounded-md px-2 text-left text-muted hover:text-text data-[selected]:bg-elev-2 data-[selected]:text-text"
              >
                <Dynamic component={section.icon} size={15} />
                {section.label}
              </Tabs.Trigger>
            )}
          </For>
        </Tabs.List>
        <div class="min-h-0 flex-1 overflow-y-auto pr-1">
          <Tabs.Content value="appearance">
            <AppearanceSettings />
          </Tabs.Content>
          <Tabs.Content value="shortcuts">
            <ShortcutSettings commands={props.commands} />
          </Tabs.Content>
          <Tabs.Content value="mail">
            <MailAccounts />
          </Tabs.Content>
          <Tabs.Content value="forges">
            <ForgeAccounts />
          </Tabs.Content>
          <Tabs.Content value="notifications">
            <NotificationSettingsPanel />
          </Tabs.Content>
          <Tabs.Content value="vaults">
            <div class={card}>
              <VaultList />
            </div>
          </Tabs.Content>
          <Tabs.Content value="ai">
            <AiSettings />
          </Tabs.Content>
          <Tabs.Content value="claude">
            <ClaudeSettings />
          </Tabs.Content>
          <Tabs.Content value="data">
            <DataSettings />
          </Tabs.Content>
          <Tabs.Content value="account">
            <AccountSettings />
          </Tabs.Content>
        </div>
      </Tabs>
    </Dialog>
  );
}

const THEMES: { value: ThemePreference; label: string }[] = [
  { value: "dark", label: "Sombre" },
  { value: "light", label: "Clair" },
  { value: "system", label: "Système" },
];

function AppearanceSettings(): JSX.Element {
  return (
    <section class="flex flex-col gap-3">
      <h3 class="font-medium">Thème</h3>
      <fieldset class="flex gap-2">
        <legend class="sr-only">Thème</legend>
        <For each={THEMES}>
          {(option) => (
            <button
              type="button"
              aria-pressed={themePreference() === option.value}
              onClick={() => applyTheme(option.value)}
              class="h-8 rounded-md border border-border px-3 text-muted aria-pressed:border-accent aria-pressed:text-text"
            >
              {option.label}
            </button>
          )}
        </For>
      </fieldset>
      <p class="text-xs text-muted">« Système » suit le réglage clair / sombre de ton OS.</p>
    </section>
  );
}

/** Bindings the list and the board own; a command may not take them. */
const RESERVED = new Set(
  [...LIST_KEYS, ...BOARD_KEYS].flatMap((entry) => entry.keys).filter((keys) => keys !== "enter"),
);

function ShortcutSettings(props: { commands: readonly Command[] }): JSX.Element {
  const [recording, setRecording] = createSignal<string | null>(null);
  const [message, setMessage] = createSignal<string | null>(null);
  const bindable = () => props.commands.filter((command) => command.keys !== undefined);
  let stopRecording: (() => void) | null = null;
  onCleanup(() => stopRecording?.());

  const conflictWith = (id: string, binding: string) => {
    if (RESERVED.has(binding)) return "la navigation dans les listes";
    return props.commands.find(
      (command) => command.id !== id && (keysFor(command) ?? []).includes(binding),
    )?.title;
  };

  const record = (command: Command) => {
    setMessage(null);
    setRecording(command.id);
    let first: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (binding: string | null) => {
      stopRecording?.();
      setRecording(null);
      if (!binding) return;
      const taken = conflictWith(command.id, binding);
      if (taken) {
        setMessage(`« ${binding} » est déjà utilisé par ${taken}.`);
        return;
      }
      setShortcut(command.id, [binding]);
    };

    // Capture phase: the key must reach neither the dialog (Esc) nor the global shortcuts.
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape" && !first && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        finish(null);
        return;
      }
      const chord = chordFromEvent(event);
      if (!chord) return;
      const isPlain = !chord.includes("mod+") && !chord.includes("alt+");
      if (first) {
        finish(`${first} ${chord}`);
      } else if (isPlain && /^[a-z]$/.test(chord)) {
        // A plain letter may start a sequence like "g h": wait briefly for a second key.
        first = chord;
        timer = setTimeout(() => finish(first), 900);
      } else {
        finish(chord);
      }
    };
    window.addEventListener("keydown", onKey, true);
    stopRecording = () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKey, true);
      stopRecording = null;
    };
  };

  return (
    <section class="flex flex-col gap-3">
      <div class="flex items-center justify-between">
        <h3 class="font-medium">Raccourcis clavier</h3>
        <button type="button" class={smallButton} onClick={() => resetAllShortcuts()}>
          <RotateCcw size={12} /> Tout réinitialiser
        </button>
      </div>
      <p class="text-xs text-muted">
        Clique sur « Modifier » puis tape la nouvelle combinaison, ou deux lettres pour une séquence
        (ex. g puis h). Échap annule. Les réglages sont propres à cet appareil.
      </p>
      <Show when={message()}>
        <p role="alert" class="text-xs text-danger">
          {message()}
        </p>
      </Show>
      <ul class="flex flex-col divide-y divide-border rounded-lg border border-border">
        <For each={bindable()}>
          {(command) => (
            <li class="flex h-10 items-center gap-3 px-3">
              <span class="flex-1 truncate">{command.title}</span>
              <Show
                when={recording() === command.id}
                fallback={
                  <span class="flex gap-1.5">
                    <For each={keysFor(command) ?? []}>{(keys) => <Shortcut keys={keys} />}</For>
                  </span>
                }
              >
                <span class="text-xs text-accent">Tape la combinaison…</span>
              </Show>
              <button
                type="button"
                class={smallButton}
                onClick={() => record(command)}
                disabled={recording() !== null}
              >
                Modifier
              </button>
              <Show when={isCustomized(command.id)}>
                <button
                  type="button"
                  class={smallButton}
                  aria-label={`Réinitialiser ${command.title}`}
                  onClick={() => resetShortcut(command.id)}
                >
                  <RotateCcw size={12} />
                </button>
              </Show>
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}

function CopyBlock(props: { label: string; text: string }): JSX.Element {
  const [copied, setCopied] = createSignal<"idle" | "done" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
      setCopied("done");
    } catch (error) {
      console.warn("clipboard write failed", error);
      setCopied("failed");
    }
  };
  return (
    <div class="flex flex-col gap-1.5">
      <div class="flex items-center justify-between">
        <span class="text-xs font-medium text-muted">{props.label}</span>
        <button type="button" class={smallButton} onClick={() => void copy()}>
          <Copy size={12} />
          {copied() === "done" ? "Copié" : copied() === "failed" ? "Copie impossible" : "Copier"}
        </button>
      </div>
      <pre class="overflow-x-auto rounded-md border border-border bg-elev-1 p-3 font-mono text-xs whitespace-pre-wrap break-all">
        {props.text}
      </pre>
    </div>
  );
}

const quote = (text: string) => `"${text.replace(/"/g, '\\"')}"`;

function ClaudeSettings(): JSX.Element {
  const [info] = createResource(() => ipc.appInfo());
  return (
    <section class="flex flex-col gap-4">
      <div>
        <h3 class="font-medium">Connecter Claude à Orbit</h3>
        <p class="mt-1 text-muted">
          Orbit inclut un serveur MCP. Claude Code, Claude Desktop ou tout client MCP (opencode…)
          peut alors chercher et lire tes docs et tâches, créer des tâches et des docs, changer un
          statut ou ajouter du texte. Le serveur ne tourne que lorsque le client le lance.
        </p>
      </div>
      <Show when={info.error}>
        <p role="alert" class="text-danger">
          Impossible de lire l'emplacement de l'app.
        </p>
      </Show>
      <Show when={ready(info)}>
        {(current) => (
          <>
            <CopyBlock
              label="Claude Code : colle dans ton terminal"
              text={`claude mcp add orbit --scope user -- ${quote(current().executable_path)} --mcp --db ${quote(current().database_path)}`}
            />
            <CopyBlock
              label="Claude Desktop et autres clients : bloc mcpServers"
              text={JSON.stringify(
                {
                  mcpServers: {
                    orbit: {
                      command: current().executable_path,
                      args: ["--mcp", "--db", current().database_path],
                    },
                  },
                },
                null,
                2,
              )}
            />
          </>
        )}
      </Show>
      <div class={card}>
        <h4 class="mb-2 text-xs font-medium text-muted">Outils exposés</h4>
        <ul class="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-xs">
          <For
            each={[
              "search_blocks",
              "read_block",
              "list_tasks",
              "create_task",
              "update_task",
              "create_doc",
              "append_to_doc",
            ]}
          >
            {(tool) => <li>{tool}</li>}
          </For>
        </ul>
        <p class="mt-3 text-xs text-muted">
          Rien n'est supprimé par Claude. Ce qu'il écrit apparaît dans Orbit en quelques secondes.
        </p>
      </div>
    </section>
  );
}

function DataSettings(): JSX.Element {
  const [info] = createResource(() => ipc.appInfo());
  return (
    <section class="flex flex-col gap-4">
      <Show when={ready(info)}>
        {(current) => (
          <>
            <CopyBlock label="Base de données (SQLite)" text={current().database_path} />
            <p class="text-xs text-muted">
              La base reste sur cet appareil ; pour une sauvegarde, copie ce fichier app fermée. La
              synchronisation (Réglages › Compte) n'envoie ni le mail ni les conversations d'agent.
            </p>
            <div class={card}>
              <p>Orbit {current().version}</p>
            </div>
          </>
        )}
      </Show>
    </section>
  );
}

const DELIVERIES: { value: Delivery; label: string; hint: string }[] = [
  { value: "system", label: "Système", hint: "Notification de l'OS et centre Orbit" },
  { value: "in_app", label: "Dans Orbit", hint: "Seulement le centre de notifications" },
  { value: "muted", label: "Muet", hint: "Rien" },
];

const SOURCES: { key: "task_due" | "mail" | "events"; title: string; hint: string }[] = [
  {
    key: "task_due",
    title: "Échéances des tâches",
    hint: "Le jour de l'échéance à 9 h, et tout de suite pour une échéance dépassée.",
  },
  {
    key: "mail",
    title: "Nouveaux mails",
    hint: "Seulement le Signal non lu ; le Noise ne notifie jamais.",
  },
  {
    key: "events",
    title: "Événements du calendrier",
    hint: "10 minutes avant le début ; jamais pour un événement refusé ou annulé.",
  },
];

function NotificationSettingsPanel(): JSX.Element {
  const [settings, { mutate }] = createResource(() => ipc.notificationSettings());
  const [error, setError] = createSignal<string | null>(null);

  const save = async (next: NotificationSettings) => {
    mutate(next);
    try {
      await ipc.setNotificationSettings(next);
      setError(null);
    } catch (failure) {
      console.error("set_notification_settings failed", failure);
      setError("Impossible d'enregistrer ces réglages.");
    }
  };

  return (
    <section class="flex flex-col gap-4">
      <Show when={ready(settings)}>
        {(current) => (
          <>
            <For each={SOURCES}>
              {(source) => (
                <div class="flex flex-col gap-2">
                  <h3 class="font-medium">{source.title}</h3>
                  <p class="text-xs text-muted">{source.hint}</p>
                  <fieldset class="flex flex-wrap gap-2">
                    <legend class="sr-only">{source.title}</legend>
                    <For each={DELIVERIES}>
                      {(option) => (
                        <button
                          type="button"
                          aria-pressed={current()[source.key] === option.value}
                          title={option.hint}
                          onClick={() => void save({ ...current(), [source.key]: option.value })}
                          class="h-8 rounded-md border border-border px-3 text-muted aria-pressed:border-accent aria-pressed:text-text"
                        >
                          {option.label}
                        </button>
                      )}
                    </For>
                  </fieldset>
                </div>
              )}
            </For>
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                checked={current().do_not_disturb}
                onChange={(event) =>
                  void save({ ...current(), do_not_disturb: event.currentTarget.checked })
                }
                class="accent-[var(--accent)]"
              />
              Ne pas déranger : aucune notification système (le centre continue de les recevoir)
            </label>
            <div>
              <button
                type="button"
                class={smallButton}
                onClick={() =>
                  ipc.sendTestNotification().catch((failure: unknown) => {
                    console.error("test notification failed", failure);
                    setError("La notification de test a échoué.");
                  })
                }
              >
                <Bell size={12} /> Envoyer une notification de test
              </button>
            </div>
          </>
        )}
      </Show>
      <Show when={error() ?? (settings.error ? "Impossible de lire les réglages." : null)}>
        {(message) => (
          <p role="alert" class="text-xs text-danger">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}
