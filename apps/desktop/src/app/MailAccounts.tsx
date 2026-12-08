import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import {
  commands,
  type MailAccountView,
  type MailSecurity,
  type MailServersView,
  type NewMailAccount,
} from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { openExternal } from "./ForgeView";
import { GuideLauncher } from "./Guide";
import { showSuccess } from "./state";
import { relativeTime } from "./time-groups";

export const field =
  "h-8 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none";
export const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";
export const primaryButton =
  "inline-flex h-8 items-center gap-2 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60";
const cancelButton = "h-8 rounded-md border border-border px-3 text-muted hover:text-text";

/** Where Apple lists app-specific passwords (Sign-In and Security). */
export const APPLE_APP_PASSWORDS = "https://appleid.apple.com/account/manage";

const PROVIDER_LABELS: Record<string, string> = { google: "Google", icloud: "iCloud" };

/** Plain text is allowed to this machine only (a local bridge); the backend enforces it too. */
const isLocal = (host: string) => ["localhost", "127.0.0.1", "::1"].includes(host.trim());

function emptyForm(): NewMailAccount {
  return {
    name: "",
    email: "",
    username: "",
    password: "",
    imap_host: "",
    imap_port: 993,
    imap_security: "tls",
    smtp_host: "",
    smtp_port: 465,
    smtp_security: "tls",
  };
}

const message = errorMessage;

/** Moves the keyboard into a form that just opened. */
export function focusSoon(selector: string): void {
  queueMicrotask(() => document.querySelector<HTMLInputElement>(selector)?.focus());
}

/** A small "Google" / "iCloud" tag next to an address. */
export function ProviderBadge(props: { provider: string }): JSX.Element {
  return (
    <Show when={PROVIDER_LABELS[props.provider]}>
      {(label) => (
        <span class="rounded border border-border px-1 text-[0.625rem] text-muted">{label()}</span>
      )}
    </Show>
  );
}

/** Settings › Apps › Mail: Google, iCloud or any IMAP server. Secrets go to the keychain only. */
export function MailAccounts(): JSX.Element {
  const [all] = createResource(dataVersion, () => commands.mailAccounts());
  const accounts = () => ready(all) ?? [];
  const [error, setError] = createSignal<string | null>(null);
  const [toRemove, setToRemove] = createSignal<MailAccountView | null>(null);
  const [adding, setAdding] = createSignal<"icloud" | "other" | null>(null);

  const remove = async (account: MailAccountView) => {
    setToRemove(null);
    try {
      await commands.removeMailAccount(account.id);
      notifyDataChanged();
    } catch (failure) {
      console.error("remove_mail_account failed", failure);
      setError(t("Couldn't remove this account."));
    }
  };

  return (
    <section class="flex flex-col gap-4">
      <Show
        when={accounts().length > 0}
        fallback={<p class="text-muted">{t("No accounts connected.")}</p>}
      >
        <ul class="flex flex-col gap-1">
          <For each={accounts()}>
            {(account) => (
              <li class="flex items-center gap-3 rounded-md border border-border px-3 py-2">
                <Avatar name={account.name || account.email} src={account.avatar} size={28} />
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="flex items-center gap-2 truncate">
                    {account.email}
                    <ProviderBadge provider={account.provider} />
                  </span>
                  <span
                    class="text-xs"
                    classList={{
                      "text-danger": !!account.last_error,
                      "text-muted": !account.last_error,
                    }}
                  >
                    {(account.last_error && t(account.last_error)) ??
                      (account.last_sync_at
                        ? t("Synced {time}", { time: relativeTime(new Date(account.last_sync_at)) })
                        : t("First sync in progress…"))}
                  </span>
                </div>
                <Show when={account.google && account.last_error}>
                  <GoogleButton
                    label={t("Reconnect")}
                    onError={setError}
                    email={account.email}
                    small
                  />
                </Show>
                <Show
                  when={toRemove()?.id === account.id}
                  fallback={
                    <button
                      type="button"
                      aria-label={t("Remove {email}", { email: account.email })}
                      onClick={() => setToRemove(account)}
                      class="flex size-7 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
                    >
                      <Trash size={14} />
                    </button>
                  }
                >
                  <span class="text-xs text-muted">{t("Nothing is deleted on the server.")}</span>
                  <button type="button" class={smallButton} onClick={() => setToRemove(null)}>
                    {t("Cancel")}
                  </button>
                  <button
                    type="button"
                    autofocus
                    onClick={() => void remove(account)}
                    class="h-7 rounded-md bg-danger px-2 text-xs text-accent-contrast"
                  >
                    {t("Remove")}
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <div class="flex flex-col gap-2">
        <h3 class="text-xs text-muted">{t("Add an account")}</h3>
        <div class="flex flex-wrap items-center gap-2">
          <GoogleButton label={t("Sign in with Google")} onError={setError} />
          <button type="button" class={smallButton} onClick={() => setAdding("icloud")}>
            + iCloud
          </button>
          <button type="button" class={smallButton} onClick={() => setAdding("other")}>
            + {t("Other (IMAP)")}
          </button>
        </div>
      </div>
      <Show when={error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
      <Show when={adding() === "icloud"}>
        <ICloudForm onClose={() => setAdding(null)} />
      </Show>
      <Show when={adding() === "other"}>
        <OtherMailForm onClose={() => setAdding(null)} />
      </Show>
      <GoogleAdvanced />
      <p class="text-xs text-muted">
        {t(
          "Passwords and Google tokens stay in your system keychain. Mail is never sent through MCP; an agent reads it only with the AI providers you allow.",
        )}
      </p>
    </section>
  );
}

/** Signs in in the browser (mail and calendar at once); also reconnects an expired account. */
export function GoogleButton(props: {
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
      showSuccess(t("Account connected"));
    } catch (failure) {
      console.error("connect_google failed", failure);
      props.onError(message(failure, t("Google sign-in failed.")));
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
        {t("Waiting for Google in your browser…")}
        <button
          type="button"
          class={smallButton}
          onClick={() =>
            commands
              .cancelGoogleSignIn()
              .catch((failure: unknown) => console.error("cancel failed", failure))
          }
        >
          {t("Cancel")}
        </button>
      </span>
    </Show>
  );
}

/**
 * Advanced: the user's own Google Cloud client. Open by default only when this build has no
 * Orbit client and none is set up yet.
 */
export function GoogleAdvanced(): JSX.Element {
  const [client, { refetch }] = createResource(() => commands.googleClientSettings());
  const [clientId, setClientId] = createSignal("");
  const [secret, setSecret] = createSignal("");
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const own = () => {
    const current = ready(client);
    return !!current?.client_id && current.has_secret;
  };

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    try {
      await commands.setGoogleClient(clientId(), secret().trim() ? secret() : null);
      setSecret("");
      setSaveError(null);
      await refetch();
      showSuccess(t("Saved"));
    } catch (failure) {
      console.error("set_google_client failed", failure);
      setSaveError(message(failure, t("Couldn't save.")));
    }
  };

  const useOrbits = async () => {
    try {
      await commands.setGoogleClient("", null);
      setClientId("");
      await refetch();
    } catch (failure) {
      console.error("set_google_client failed", failure);
      setSaveError(message(failure, t("Couldn't save.")));
    }
  };

  return (
    <Show when={ready(client)}>
      {(current) => (
        <details
          open={!current().builtin && !own()}
          onToggle={() => setClientId(current().client_id)}
          class="rounded-lg border border-border p-3 text-sm"
        >
          <summary class="cursor-pointer text-xs text-muted">
            {t("Advanced: use your own Google Cloud client")}
          </summary>
          <form onSubmit={save} class="mt-3 flex flex-col gap-2">
            <p class="text-xs text-muted">
              {current().builtin
                ? t(
                    "Orbit signs in with its own Google client. Use yours only if your organization requires it; accounts then reconnect once.",
                  )
                : t(
                    "This build has no Orbit Google client. Create an OAuth client of type “Desktop app” in Google Cloud with the scopes https://mail.google.com/ and Google Calendar, then publish the app.",
                  )}
            </p>
            <GuideLauncher id="google" firstTime={false} />
            <input
              {...NO_TEXT_ASSIST}
              id="google-client-id"
              aria-label={t("Google client ID")}
              placeholder={t("Client ID (…apps.googleusercontent.com)")}
              value={clientId() || current().client_id}
              onInput={(event) => setClientId(event.currentTarget.value)}
              class={field}
            />
            <input
              type="password"
              aria-label={t("Google client secret")}
              placeholder={
                current().has_secret ? t("Client secret (unchanged)") : t("Client secret")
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
              <Show when={own() && current().builtin}>
                <button type="button" class={smallButton} onClick={() => void useOrbits()}>
                  {t("Use Orbit's client")}
                </button>
              </Show>
              <button type="submit" class={primaryButton}>
                {t("Save")}
              </button>
            </div>
          </form>
        </details>
      )}
    </Show>
  );
}

/** A form's Cancel / Connect row, with a spinner while the servers are checked. */
export function FormActions(props: { checking: boolean; onCancel: () => void }): JSX.Element {
  return (
    <div class="flex justify-end gap-2">
      <button type="button" onClick={() => props.onCancel()} class={cancelButton}>
        {t("Cancel")}
      </button>
      <button type="submit" disabled={props.checking} class={primaryButton}>
        {props.checking ? (
          <>
            <Spinner /> {t("Checking…")}
          </>
        ) : (
          t("Connect")
        )}
      </button>
    </div>
  );
}

/**
 * iCloud: the address and an app-specific password. Gives the mail (iCloud addresses) and the
 * calendars at once.
 */
export function ICloudForm(props: { onClose: () => void }): JSX.Element {
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [checking, setChecking] = createSignal(false);
  focusSoon("#icloud-email");

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (checking()) return;
    setChecking(true);
    setError(null);
    try {
      await commands.connectIcloud(email(), password());
      setPassword("");
      props.onClose();
      notifyDataChanged();
      showSuccess(t("Account connected"));
    } catch (failure) {
      console.error("connect_icloud failed", failure);
      setError(message(failure, t("Couldn't connect.")));
    } finally {
      setChecking(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      aria-label={t("Connect iCloud")}
      class="flex flex-col gap-3 rounded-lg border border-border p-4"
    >
      <p class="text-xs text-muted">
        {t(
          "iCloud needs an app-specific password: create one for Orbit on your Apple Account page, then paste it here. It covers mail and calendars.",
        )}
      </p>
      <button
        type="button"
        onClick={() => openExternal(APPLE_APP_PASSWORDS)}
        class="w-fit text-xs text-accent hover:underline"
      >
        {t("Create an app-specific password")}
      </button>
      <input
        {...NO_TEXT_ASSIST}
        id="icloud-email"
        type="email"
        aria-label={t("Apple Account address")}
        placeholder={t("you@icloud.com")}
        value={email()}
        onInput={(event) => setEmail(event.currentTarget.value)}
        class={field}
      />
      <input
        type="password"
        aria-label={t("App-specific password")}
        placeholder="xxxx-xxxx-xxxx-xxxx"
        value={password()}
        onInput={(event) => setPassword(event.currentTarget.value)}
        class={field}
      />
      <Show when={error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
      <FormActions checking={checking()} onCancel={props.onClose} />
    </form>
  );
}

/** Any IMAP server: the address and password; servers are found from the address. */
function OtherMailForm(props: { onClose: () => void }): JSX.Element {
  const [form, setForm] = createSignal<NewMailAccount>(emptyForm());
  const [error, setError] = createSignal<string | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [detected, setDetected] = createSignal<"idle" | "looking" | "found" | "unknown">("idle");
  const [editServers, setEditServers] = createSignal(false);
  const update = (patch: Partial<NewMailAccount>) => setForm({ ...form(), ...patch });
  focusSoon("#mail-account-email");

  const detect = async () => {
    const email = form().email.trim();
    if (!email.includes("@") || detected() === "looking") return;
    setDetected("looking");
    try {
      const servers: MailServersView | null = await commands.detectMailServers(email);
      if (servers) {
        update(servers);
        setDetected("found");
      } else {
        setDetected("unknown");
      }
    } catch (failure) {
      console.error("detect_mail_servers failed", failure);
      setDetected("unknown");
    }
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (checking()) return;
    setChecking(true);
    setError(null);
    try {
      if (!form().imap_host) await detect();
      await commands.addMailAccount(form());
      // Do not keep the password in memory longer than needed.
      setForm(emptyForm());
      props.onClose();
      notifyDataChanged();
      showSuccess(t("Account connected"));
    } catch (failure) {
      console.error("add_mail_account failed", failure);
      setError(message(failure, t("Couldn't connect.")));
    } finally {
      setChecking(false);
    }
  };

  const server = (kind: "imap" | "smtp") => (
    <fieldset class="grid grid-cols-[1fr_5rem_8rem] gap-2">
      <legend class="mb-1 text-xs text-muted">
        {kind === "imap" ? t("Incoming (IMAP)") : t("Outgoing (SMTP)")}
      </legend>
      <input
        {...NO_TEXT_ASSIST}
        aria-label={t("Server {kind}", { kind: kind.toUpperCase() })}
        placeholder={t("server")}
        value={form()[`${kind}_host`]}
        onInput={(event) => update({ [`${kind}_host`]: event.currentTarget.value })}
        class={field}
      />
      <input
        type="number"
        aria-label={t("Port {kind}", { kind: kind.toUpperCase() })}
        value={form()[`${kind}_port`]}
        onInput={(event) => update({ [`${kind}_port`]: Number(event.currentTarget.value) })}
        class={field}
      />
      <select
        aria-label={t("Security {kind}", { kind: kind.toUpperCase() })}
        value={form()[`${kind}_security`]}
        onChange={(event) =>
          update({ [`${kind}_security`]: event.currentTarget.value as MailSecurity })
        }
        class={field}
      >
        <option value="tls">SSL/TLS</option>
        <option value="starttls">STARTTLS</option>
        <Show when={isLocal(form()[`${kind}_host`])}>
          <option value="plain">{t("None (local)")}</option>
        </Show>
      </select>
    </fieldset>
  );

  return (
    <form
      onSubmit={submit}
      aria-label={t("Connect a mail account")}
      class="flex flex-col gap-3 rounded-lg border border-border p-4"
    >
      <input
        {...NO_TEXT_ASSIST}
        id="mail-account-email"
        type="email"
        aria-label={t("Address")}
        placeholder={t("Email address")}
        value={form().email}
        onInput={(event) => update({ email: event.currentTarget.value })}
        onBlur={() => void detect()}
        class={field}
      />
      <input
        type="password"
        aria-label={t("Password")}
        placeholder={t("Password")}
        value={form().password}
        onFocus={() => void detect()}
        onInput={(event) => update({ password: event.currentTarget.value })}
        class={field}
      />
      <Show when={detected() === "looking"}>
        <p class="flex items-center gap-2 text-xs text-muted">
          <Spinner /> {t("Looking up the servers…")}
        </p>
      </Show>
      <Show when={detected() === "found" && !editServers()}>
        <p class="flex items-center gap-2 text-xs text-muted">
          {t("Servers: {imap} and {smtp}", { imap: form().imap_host, smtp: form().smtp_host })}
          <button type="button" class={smallButton} onClick={() => setEditServers(true)}>
            {t("Edit")}
          </button>
        </p>
      </Show>
      <Show when={detected() === "unknown" || editServers()}>
        <Show when={detected() === "unknown"}>
          <p class="text-xs text-muted">
            {t("Unknown provider: enter the servers from its help page.")}
          </p>
        </Show>
        <input
          {...NO_TEXT_ASSIST}
          aria-label={t("Username")}
          placeholder={t("Username (if different from the address)")}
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
      <FormActions checking={checking()} onCancel={props.onClose} />
    </form>
  );
}
