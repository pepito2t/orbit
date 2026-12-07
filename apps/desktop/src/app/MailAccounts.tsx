import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import {
  commands,
  type MailAccountView,
  type MailSecurity,
  type NewMailAccount,
} from "../bindings";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { relativeTime } from "./time-groups";

interface Preset {
  label: string;
  imap: [string, number, MailSecurity];
  smtp: [string, number, MailSecurity];
  hint?: string;
}

const PRESETS: Preset[] = [
  {
    label: "Gmail",
    imap: ["imap.gmail.com", 993, "tls"],
    smtp: ["smtp.gmail.com", 465, "tls"],
    hint: "Utilise un mot de passe d'application (Compte Google → Sécurité → Mots de passe des applications).",
  },
  {
    label: "Infomaniak",
    imap: ["mail.infomaniak.com", 993, "tls"],
    smtp: ["mail.infomaniak.com", 465, "tls"],
  },
  { label: "Autre", imap: ["", 993, "tls"], smtp: ["", 465, "tls"] },
];

const field =
  "h-8 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none";
const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";

/** Plain text is allowed to this machine only (a local bridge); the backend enforces it too. */
const isLocal = (host: string) => ["localhost", "127.0.0.1", "::1"].includes(host.trim());

function emptyForm(preset: Preset): NewMailAccount {
  return {
    name: "",
    email: "",
    username: "",
    password: "",
    imap_host: preset.imap[0],
    imap_port: preset.imap[1],
    imap_security: preset.imap[2],
    smtp_host: preset.smtp[0],
    smtp_port: preset.smtp[1],
    smtp_security: preset.smtp[2],
  };
}

/** Connected mail accounts. The password goes to the system keychain, never to Orbit's database. */
export function MailAccounts(): JSX.Element {
  const [accounts] = createResource(dataVersion, () => commands.mailAccounts());
  const [preset, setPreset] = createSignal<Preset | null>(null);
  const [form, setForm] = createSignal<NewMailAccount>(emptyForm(PRESETS[0] as Preset));
  const [error, setError] = createSignal<string | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [toRemove, setToRemove] = createSignal<MailAccountView | null>(null);

  const open = (choice: Preset) => {
    setPreset(choice);
    setForm(emptyForm(choice));
    setError(null);
    // The form replaces nothing focusable: move focus into it for the keyboard.
    queueMicrotask(() => document.querySelector<HTMLInputElement>("#mail-account-email")?.focus());
  };
  const update = (patch: Partial<NewMailAccount>) => setForm({ ...form(), ...patch });

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (checking()) return;
    setChecking(true);
    setError(null);
    try {
      await commands.addMailAccount(form());
      setPreset(null);
      // Do not keep the password in memory longer than needed.
      setForm(emptyForm(PRESETS[0] as Preset));
      notifyDataChanged();
    } catch (failure) {
      console.error("add_mail_account failed", failure);
      setError((failure as { message?: string }).message ?? "Connexion impossible.");
    } finally {
      setChecking(false);
    }
  };

  const remove = async (account: MailAccountView) => {
    setToRemove(null);
    try {
      await commands.removeMailAccount(account.id);
      notifyDataChanged();
    } catch (failure) {
      console.error("remove_mail_account failed", failure);
      setError("Impossible de retirer ce compte.");
    }
  };

  const server = (kind: "imap" | "smtp") => (
    <fieldset class="grid grid-cols-[1fr_5rem_7rem] gap-2">
      <legend class="mb-1 text-xs text-muted">
        {kind === "imap" ? "Réception (IMAP)" : "Envoi (SMTP)"}
      </legend>
      <input
        {...NO_TEXT_ASSIST}
        aria-label={`Serveur ${kind.toUpperCase()}`}
        placeholder="serveur"
        value={form()[`${kind}_host`]}
        onInput={(event) => update({ [`${kind}_host`]: event.currentTarget.value })}
        class={field}
      />
      <input
        type="number"
        aria-label={`Port ${kind.toUpperCase()}`}
        value={form()[`${kind}_port`]}
        onInput={(event) => update({ [`${kind}_port`]: Number(event.currentTarget.value) })}
        class={field}
      />
      <select
        aria-label={`Sécurité ${kind.toUpperCase()}`}
        value={form()[`${kind}_security`]}
        onChange={(event) =>
          update({ [`${kind}_security`]: event.currentTarget.value as MailSecurity })
        }
        class={field}
      >
        <option value="tls">SSL/TLS</option>
        <Show when={kind === "smtp"}>
          <option value="starttls">STARTTLS</option>
        </Show>
        <Show when={isLocal(form()[`${kind}_host`])}>
          <option value="plain">Aucune (serveur local)</option>
        </Show>
      </select>
    </fieldset>
  );

  return (
    <section class="flex flex-col gap-3">
      <Show
        when={(ready(accounts) ?? []).length > 0}
        fallback={<p class="text-muted">Aucun compte connecté.</p>}
      >
        <ul class="flex flex-col gap-1">
          <For each={ready(accounts)}>
            {(account) => (
              <li class="flex items-center gap-3 rounded-md border border-border px-3 py-2">
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate">{account.email}</span>
                  <span
                    class="text-xs"
                    classList={{
                      "text-danger": !!account.last_error,
                      "text-muted": !account.last_error,
                    }}
                  >
                    {account.last_error ??
                      (account.last_sync_at
                        ? `Synchronisé ${relativeTime(new Date(account.last_sync_at))}`
                        : "Première synchronisation en cours…")}
                  </span>
                </div>
                <Show
                  when={toRemove()?.id === account.id}
                  fallback={
                    <button
                      type="button"
                      aria-label={`Retirer ${account.email}`}
                      onClick={() => setToRemove(account)}
                      class="flex size-7 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
                    >
                      <Trash size={14} />
                    </button>
                  }
                >
                  <span class="text-xs text-muted">Rien n'est supprimé sur le serveur.</span>
                  <button type="button" class={smallButton} onClick={() => setToRemove(null)}>
                    Annuler
                  </button>
                  <button
                    type="button"
                    autofocus
                    onClick={() => void remove(account)}
                    class="h-7 rounded-md bg-danger px-2 text-xs text-accent-contrast"
                  >
                    Retirer
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="flex flex-wrap gap-2">
        <For each={PRESETS}>
          {(choice) => (
            <button type="button" class={smallButton} onClick={() => open(choice)}>
              + {choice.label}
            </button>
          )}
        </For>
      </div>
      <p class="text-xs text-muted">
        Les mots de passe restent dans le trousseau du système. Le mail n'est jamais transmis à
        Claude via MCP.
      </p>
      <Show when={!preset() && error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>

      <Show when={preset()}>
        {(choice) => (
          <div class="flex flex-col gap-3 rounded-lg border border-border p-4">
            <h3 class="font-medium">Connecter un compte {choice().label}</h3>
            <form onSubmit={submit} class="flex flex-col gap-3">
              <Show when={choice().hint}>
                <p class="text-xs text-muted">{choice().hint}</p>
              </Show>
              <input
                {...NO_TEXT_ASSIST}
                id="mail-account-email"
                type="email"
                aria-label="Adresse"
                placeholder="Adresse e-mail"
                value={form().email}
                onInput={(event) => update({ email: event.currentTarget.value })}
                class={field}
              />
              <input
                {...NO_TEXT_ASSIST}
                aria-label="Nom affiché"
                placeholder="Nom affiché (optionnel)"
                value={form().name}
                onInput={(event) => update({ name: event.currentTarget.value })}
                class={field}
              />
              <input
                type="password"
                aria-label="Mot de passe"
                placeholder="Mot de passe"
                value={form().password}
                onInput={(event) => update({ password: event.currentTarget.value })}
                class={field}
              />
              <Show when={choice().label === "Autre"}>
                <input
                  {...NO_TEXT_ASSIST}
                  aria-label="Identifiant"
                  placeholder="Identifiant (si différent de l'adresse)"
                  value={form().username}
                  onInput={(event) => update({ username: event.currentTarget.value })}
                  class={field}
                />
                {server("imap")}
                {server("smtp")}
              </Show>
              <Show when={error()}>
                <p role="alert" class="text-xs text-danger">
                  {error()}
                </p>
              </Show>
              <div class="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPreset(null)}
                  class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
                >
                  Annuler
                </button>
                <button
                  type="submit"
                  disabled={checking()}
                  class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
                >
                  {checking() ? "Vérification…" : "Connecter"}
                </button>
              </div>
            </form>
          </div>
        )}
      </Show>
    </section>
  );
}
