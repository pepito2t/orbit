import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import {
  commands,
  type MailAccountView,
  type MailSecurity,
  type NewMailAccount,
} from "../bindings";
import { Avatar } from "../ui/Avatar";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { showSuccess } from "./state";
import { relativeTime } from "./time-groups";

interface Preset {
  label: string;
  imap: [string, number, MailSecurity];
  smtp: [string, number, MailSecurity];
  hint?: string;
}

const PRESETS: Preset[] = [
  {
    label: "Gmail (app password)",
    imap: ["imap.gmail.com", 993, "tls"],
    smtp: ["smtp.gmail.com", 465, "tls"],
    hint: "Google Account → Security → App passwords.",
  },
  {
    label: "Infomaniak",
    imap: ["mail.infomaniak.com", 993, "tls"],
    smtp: ["mail.infomaniak.com", 465, "tls"],
  },
  { label: "Other", imap: ["", 993, "tls"], smtp: ["", 465, "tls"] },
];

const field =
  "h-8 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none";
const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";
const primaryButton =
  "inline-flex h-8 items-center gap-2 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60";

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

const message = errorMessage;

/** Connected mail accounts. Passwords and Google tokens go to the system keychain only. */
/** Mail accounts; `part` keeps only Google ones (Gmail + Agenda) or only the others (IMAP). */
export function MailAccounts(props: { part?: "google" | "other" }): JSX.Element {
  const [all] = createResource(dataVersion, () => commands.mailAccounts());
  const shown = (google: boolean) => !props.part || props.part === (google ? "google" : "other");
  const accounts = () => (ready(all) ?? []).filter((account) => shown(account.google));
  const [error, setError] = createSignal<string | null>(null);
  const [toRemove, setToRemove] = createSignal<MailAccountView | null>(null);

  const remove = async (account: MailAccountView) => {
    setToRemove(null);
    try {
      await commands.removeMailAccount(account.id);
      notifyDataChanged();
    } catch (failure) {
      console.error("remove_mail_account failed", failure);
      setError("Couldn't remove this account.");
    }
  };

  return (
    <section class="flex flex-col gap-4">
      <Show
        when={accounts().length > 0}
        fallback={<p class="text-muted">No accounts connected.</p>}
      >
        <ul class="flex flex-col gap-1">
          <For each={accounts()}>
            {(account) => (
              <li class="flex items-center gap-3 rounded-md border border-border px-3 py-2">
                <Avatar name={account.name || account.email} src={account.avatar} size={28} />
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="flex items-center gap-2 truncate">
                    {account.email}
                    <Show when={account.google}>
                      <span class="rounded border border-border px-1 text-[10px] text-muted">
                        Google
                      </span>
                    </Show>
                  </span>
                  <span
                    class="text-xs"
                    classList={{
                      "text-danger": !!account.last_error,
                      "text-muted": !account.last_error,
                    }}
                  >
                    {account.last_error ??
                      (account.last_sync_at
                        ? `Synced ${relativeTime(new Date(account.last_sync_at))}`
                        : "First sync in progress…")}
                  </span>
                </div>
                <Show when={account.google && account.last_error}>
                  <GoogleButton label="Reconnect" onError={setError} email={account.email} small />
                </Show>
                <Show
                  when={toRemove()?.id === account.id}
                  fallback={
                    <button
                      type="button"
                      aria-label={`Remove ${account.email}`}
                      onClick={() => setToRemove(account)}
                      class="flex size-7 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
                    >
                      <Trash size={14} />
                    </button>
                  }
                >
                  <span class="text-xs text-muted">Nothing is deleted on the server.</span>
                  <button type="button" class={smallButton} onClick={() => setToRemove(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    autofocus
                    onClick={() => void remove(account)}
                    class="h-7 rounded-md bg-danger px-2 text-xs text-accent-contrast"
                  >
                    Remove
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <Show when={shown(true)}>
        <GoogleSection onError={setError} />
      </Show>
      <Show when={error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
      <Show when={shown(false)}>
        <OtherAccounts />
      </Show>
      <p class="text-xs text-muted">
        Passwords and Google tokens stay in your system keychain. Mail is never sent through MCP; an
        agent reads it only with the AI providers you allow.
      </p>
    </section>
  );
}

/** Signs in in the browser; also used to reconnect an expired Google account. */
function GoogleButton(props: {
  label: string;
  onError: (message: string | null) => void;
  small?: boolean;
  /** Reconnecting this address: Google preselects it. */
  email?: string;
}): JSX.Element {
  const [waiting, setWaiting] = createSignal(false);

  const connect = async () => {
    setWaiting(true);
    props.onError(null);
    try {
      await commands.connectGoogle(props.email ?? null);
      notifyDataChanged();
      showSuccess("Account connected");
    } catch (failure) {
      console.error("connect_google failed", failure);
      props.onError(message(failure, "Google sign-in failed."));
    } finally {
      setWaiting(false);
    }
  };

  return (
    <Show
      when={waiting()}
      fallback={
        <button
          type="button"
          onClick={() => void connect()}
          class={props.small ? smallButton : primaryButton}
        >
          {props.label}
        </button>
      }
    >
      <span class="flex items-center gap-2 text-xs text-muted">
        Waiting for Google in your browser…
        <button
          type="button"
          class={smallButton}
          onClick={() =>
            commands
              .cancelGoogleSignIn()
              .catch((failure: unknown) => console.error("cancel failed", failure))
          }
        >
          Cancel
        </button>
      </span>
    </Show>
  );
}

/** "Continue with Google", after the user's own Google Cloud client is filled in once. */
function GoogleSection(props: { onError: (message: string | null) => void }): JSX.Element {
  const [client, { refetch }] = createResource(() => commands.googleClientSettings());
  const [editing, setEditing] = createSignal(false);
  const [clientId, setClientId] = createSignal("");
  const [secret, setSecret] = createSignal("");
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const configured = () => {
    const current = ready(client);
    return !!current?.client_id && current.has_secret;
  };

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    try {
      await commands.setGoogleClient(clientId(), secret().trim() ? secret() : null);
      setSecret("");
      setSaveError(null);
      setEditing(false);
      await refetch();
    } catch (failure) {
      console.error("set_google_client failed", failure);
      setSaveError(message(failure, "Couldn't save."));
    }
  };

  const edit = () => {
    setClientId(ready(client)?.client_id ?? "");
    setEditing(true);
    queueMicrotask(() => document.querySelector<HTMLInputElement>("#google-client-id")?.focus());
  };

  return (
    <div class="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h3 class="font-medium">Gmail</h3>
      <Show when={client.state === "ready"}>
        <Show
          when={configured() && !editing()}
          fallback={
            <form onSubmit={save} class="flex flex-col gap-2">
              <p class="text-xs text-muted">
                One-time setup: create an OAuth client of type "Desktop app" in Google Cloud (Google
                Auth Platform → Clients) with the scope https://mail.google.com/, then publish the
                app so sign-in doesn't stop working after 7 days.
              </p>
              <input
                {...NO_TEXT_ASSIST}
                id="google-client-id"
                aria-label="Google client ID"
                placeholder="Client ID (…apps.googleusercontent.com)"
                value={clientId()}
                onInput={(event) => setClientId(event.currentTarget.value)}
                class={field}
              />
              <input
                type="password"
                aria-label="Google client secret"
                placeholder={
                  ready(client)?.has_secret ? "Client secret (unchanged)" : "Client secret"
                }
                value={secret()}
                onInput={(event) => setSecret(event.currentTarget.value)}
                class={field}
              />
              <Show when={saveError()}>
                <p role="alert" class="text-xs text-danger">
                  {saveError()}
                </p>
              </Show>
              <div class="flex justify-end gap-2">
                <Show when={configured()}>
                  <button type="button" class={smallButton} onClick={() => setEditing(false)}>
                    Cancel
                  </button>
                </Show>
                <button type="submit" class={primaryButton}>
                  Save
                </button>
              </div>
            </form>
          }
        >
          <div class="flex flex-wrap items-center gap-3">
            <GoogleButton label="Continue with Google" onError={props.onError} />
            <button type="button" class={smallButton} onClick={edit}>
              Identifiants Google Cloud
            </button>
          </div>
        </Show>
      </Show>
    </div>
  );
}

/** App passwords and other providers. */
function OtherAccounts(): JSX.Element {
  const [preset, setPreset] = createSignal<Preset | null>(null);
  const [form, setForm] = createSignal<NewMailAccount>(emptyForm(PRESETS[0] as Preset));
  const [error, setError] = createSignal<string | null>(null);
  const [checking, setChecking] = createSignal(false);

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
      showSuccess("Account connected");
    } catch (failure) {
      console.error("add_mail_account failed", failure);
      setError(message(failure, "Couldn't connect."));
    } finally {
      setChecking(false);
    }
  };

  const server = (kind: "imap" | "smtp") => (
    <fieldset class="grid grid-cols-[1fr_5rem_8rem] gap-2">
      <legend class="mb-1 text-xs text-muted">
        {kind === "imap" ? "Incoming (IMAP)" : "Outgoing (SMTP)"}
      </legend>
      <input
        {...NO_TEXT_ASSIST}
        aria-label={`Server ${kind.toUpperCase()}`}
        placeholder="server"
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
        aria-label={`Security ${kind.toUpperCase()}`}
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
          <option value="plain">None (local)</option>
        </Show>
      </select>
    </fieldset>
  );

  return (
    <div class="flex flex-col gap-2">
      <h3 class="text-xs text-muted">Add an account</h3>
      <div class="flex flex-wrap gap-2">
        <For each={PRESETS}>
          {(choice) => (
            <button type="button" class={smallButton} onClick={() => open(choice)}>
              + {choice.label}
            </button>
          )}
        </For>
      </div>
      <Show when={preset()}>
        {(choice) => (
          <form
            onSubmit={submit}
            class="flex flex-col gap-3 rounded-lg border border-border p-4"
            aria-label={`Connect a ${choice().label} account`}
          >
            <Show when={choice().hint}>
              <p class="text-xs text-muted">{choice().hint}</p>
            </Show>
            <input
              {...NO_TEXT_ASSIST}
              id="mail-account-email"
              type="email"
              aria-label="Address"
              placeholder="Email address"
              value={form().email}
              onInput={(event) => update({ email: event.currentTarget.value })}
              class={field}
            />
            <input
              {...NO_TEXT_ASSIST}
              aria-label="Display name"
              placeholder="Display name (optional)"
              value={form().name}
              onInput={(event) => update({ name: event.currentTarget.value })}
              class={field}
            />
            <input
              type="password"
              aria-label="Password"
              placeholder="Password"
              value={form().password}
              onInput={(event) => update({ password: event.currentTarget.value })}
              class={field}
            />
            <Show when={choice().label === "Other"}>
              <input
                {...NO_TEXT_ASSIST}
                aria-label="Username"
                placeholder="Username (if different from the address)"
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
                Cancel
              </button>
              <button type="submit" disabled={checking()} class={primaryButton}>
                {checking() ? (
                  <>
                    <Spinner /> Checking…
                  </>
                ) : (
                  "Connect"
                )}
              </button>
            </div>
          </form>
        )}
      </Show>
    </div>
  );
}
