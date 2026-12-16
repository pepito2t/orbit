import Trash from "lucide-solid/icons/trash";
import { createEffect, createResource, createSignal, For, type JSX, Show, untrack } from "solid-js";
import {
  commands,
  ICLOUD_DOMAINS,
  type MailAccountView,
  type MailSecurity,
  type MailServersView,
  type NewMailAccount,
} from "../bindings";
import { t } from "../i18n";
import { writeSetting } from "../settings/settings-file";
import { Avatar } from "../ui/Avatar";
import { Chip } from "../ui/Chip";
import { Spinner } from "../ui/Feedback";
import { field, NO_TEXT_ASSIST, smallButton, switchInput } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { domainOf, isOutlook } from "./calendar";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";
import { openExternal } from "./links";
import { MailRules } from "./MailRules";
import { setSignature, signatureOf, UNDO_SEND, UNDO_SEND_CHOICES, undoSendSeconds } from "./mail";
import { SENDER_PHOTOS, senderPhotosOn } from "./sender-photos";
import { showSuccess } from "./state";
import { relativeTime } from "./time-groups";

export const primaryButton =
  "inline-flex h-8 items-center gap-2 rounded-key bg-accent px-3 text-accent-contrast disabled:opacity-60";
const cancelButton =
  "h-8 rounded-key border border-border bg-elev-2 px-3 text-row text-text hover:bg-hover";

/** Where Apple lists app-specific passwords (Sign-In and Security). */
export const APPLE_APP_PASSWORDS = "https://appleid.apple.com/account/manage";

/** How to register one's own Microsoft application. */
const MICROSOFT_GUIDE = "https://github.com/pepito2t/orbit/blob/main/docs/MICROSOFT.md";

const PROVIDER_LABELS: Record<string, string> = {
  google: "Google",
  microsoft: "Outlook",
  icloud: "iCloud",
};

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

const isApple = (email: string) => ICLOUD_DOMAINS.some((domain) => domain === domainOf(email));

/** The Apple Account address: an iCloud account already connected, else an Apple address. */
async function guessAppleAddress(): Promise<string> {
  try {
    const accounts = await commands.mailAccounts();
    const apple = accounts.find(
      (account) => account.provider === "icloud" || isApple(account.email),
    );
    if (apple) return apple.email;
    const orbit = (await commands.currentUser())?.email ?? "";
    return isApple(orbit) ? orbit : "";
  } catch (failure) {
    console.error("guess apple address failed", failure);
    return "";
  }
}

/** Moves the keyboard into a form that just opened. */
export function focusSoon(selector: string): void {
  queueMicrotask(() => document.querySelector<HTMLInputElement>(selector)?.focus());
}

/** A small "Google" / "Outlook" / "iCloud" tag next to an address. */
export function ProviderBadge(props: { provider: string }): JSX.Element {
  return (
    <Show when={PROVIDER_LABELS[props.provider]}>
      {(label) => (
        <span class="rounded border border-border px-1 text-[0.625rem] text-muted">{label()}</span>
      )}
    </Show>
  );
}

/** Settings › Apps › Mail: Google, Outlook, iCloud or any IMAP server. Secrets go to the keychain only. */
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
              <li class="flex items-center gap-3 rounded-tile border border-border bg-elev-2 px-3 py-2">
                <Avatar name={account.name || account.email} src={account.avatar} size={28} />
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="flex items-center gap-2 truncate">
                    {account.email}
                    <ProviderBadge provider={account.provider} />
                  </span>
                  <span
                    class="text-meta"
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
                <Show when={account.provider === "microsoft" && account.last_error}>
                  <MicrosoftButton
                    label={t("Reconnect")}
                    onError={setError}
                    email={account.email}
                  />
                </Show>
                <Show
                  when={toRemove()?.id === account.id}
                  fallback={
                    <button
                      type="button"
                      aria-label={t("Remove {email}", { email: account.email })}
                      onClick={() => setToRemove(account)}
                      class="flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-text"
                    >
                      <Trash size={14} />
                    </button>
                  }
                >
                  <span class="text-meta text-muted">{t("Nothing is deleted on the server.")}</span>
                  <button type="button" class={smallButton} onClick={() => setToRemove(null)}>
                    {t("Cancel")}
                  </button>
                  <button
                    type="button"
                    autofocus
                    onClick={() => void remove(account)}
                    class="h-7 rounded-key bg-danger px-2 text-meta text-accent-contrast"
                  >
                    {t("Remove")}
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>

      <Show when={accounts().length > 0}>
        <div class="flex flex-col gap-2">
          <h3 class="text-meta text-muted">{t("Signatures")}</h3>
          <For each={accounts()}>
            {(account) => (
              <label class="flex flex-col gap-1 text-meta">
                <span class="text-muted">{account.email}</span>
                <textarea
                  {...NO_TEXT_ASSIST}
                  aria-label={t("Signature for {email}", { email: account.email })}
                  placeholder={t("Added below new mail, replies and forwards")}
                  rows={3}
                  value={signatureOf(account.id)}
                  onChange={(event) => setSignature(account.id, event.currentTarget.value)}
                  class={`${field} min-h-16 resize-y py-1.5`}
                />
              </label>
            )}
          </For>
        </div>
        <MailRules />
      </Show>

      <div class="flex flex-col gap-2">
        <h3 class="text-meta text-muted">{t("Add an account")}</h3>
        <div class="flex flex-wrap items-center gap-2">
          <GoogleButton label={t("Sign in with Google")} onError={setError} />
          <MicrosoftButton label="+ Outlook" onError={setError} />
          <button type="button" class={smallButton} onClick={() => setAdding("icloud")}>
            + iCloud
          </button>
          <button type="button" class={smallButton} onClick={() => setAdding("other")}>
            + {t("Other (IMAP)")}
          </button>
        </div>
      </div>
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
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
      <MicrosoftAdvanced />
      <label class="flex items-center gap-2 text-row">
        {t("Undo send")}
        <select
          value={undoSendSeconds()}
          onChange={(event) => writeSetting(UNDO_SEND, Number(event.currentTarget.value))}
          class="h-7 rounded-key border border-border-strong bg-elev-2 px-1.5 text-meta"
        >
          <For each={UNDO_SEND_CHOICES}>
            {(seconds) => (
              <option value={seconds}>
                {seconds === 0 ? t("Off") : t("{count} seconds", { count: seconds })}
              </option>
            )}
          </For>
        </select>
      </label>
      <label class="flex items-center justify-between gap-3 text-row">
        {t("Show senders' photos (Gravatar)")}
        <input
          type="checkbox"
          role="switch"
          aria-checked={senderPhotosOn()}
          checked={senderPhotosOn()}
          onChange={(event) => writeSetting(SENDER_PHOTOS, event.currentTarget.checked)}
          class={switchInput}
        />
      </label>
      <p class="-mt-3 pl-6 text-meta text-muted">
        {t(
          "Turned on, Orbit asks Gravatar for a photo of each sender, sending a hash of their address.",
        )}
      </p>
      <p class="text-meta text-muted">
        {t(
          "Passwords and sign-in tokens stay in your system keychain. Mail is never sent through MCP; an agent reads it only with the AI providers you allow.",
        )}
      </p>
    </section>
  );
}

/** A button that signs in in the browser, with a way to cancel while it waits. */
function BrowserSignIn(props: {
  label: string;
  small?: boolean;
  waitingText: string;
  signIn: () => Promise<unknown>;
  doneText: string;
  failedText: string;
  onError: (message: string | null) => void;
}): JSX.Element {
  const [waiting, setWaiting] = createSignal(false);
  const connect = async () => {
    setWaiting(true);
    props.onError(null);
    try {
      await props.signIn();
      notifyDataChanged();
      showSuccess(props.doneText);
    } catch (failure) {
      console.error("browser sign-in failed", failure);
      props.onError(errorMessage(failure, props.failedText));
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
      <span class="flex items-center gap-2 text-meta text-muted">
        {props.waitingText}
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

/** Signs in in the browser (mail and calendar at once); also reconnects an expired account. */
export function GoogleButton(props: {
  label: string;
  onError: (message: string | null) => void;
  small?: boolean;
  /** Reconnecting this address: Google preselects it. */
  email?: string;
  /** This account's id: signs it in again with Drive added. */
  driveFor?: string;
}): JSX.Element {
  const [client] = createResource(dataVersion, () => commands.googleClientSettings());
  const unavailable = () => {
    const current = ready(client);
    return !!current && !current.builtin && !(current.client_id && current.has_secret);
  };

  return (
    <Show
      when={!unavailable()}
      fallback={
        <p class="text-meta text-muted">
          {t(
            "Google sign-in isn't available in this build: use your own Google Cloud client (Advanced).",
          )}
        </p>
      }
    >
      <BrowserSignIn
        label={props.label}
        small={props.small}
        waitingText={t("Waiting for Google in your browser…")}
        signIn={() =>
          props.driveFor
            ? commands.turnOnDrive(props.driveFor)
            : commands.connectGoogle(props.email ?? null)
        }
        doneText={props.driveFor ? t("Drive turned on") : t("Account connected")}
        failedText={t("Google sign-in failed.")}
        onError={props.onError}
      />
    </Show>
  );
}

/**
 * Outlook.com and Microsoft 365, mail and calendar at once. "Soon" in a build without Orbit's
 * Microsoft application, unless the user set their own (Advanced).
 */
export function MicrosoftButton(props: {
  label: string;
  onError: (message: string | null) => void;
  /** Reconnecting this address: Microsoft preselects it. */
  email?: string;
}): JSX.Element {
  const [client] = createResource(dataVersion, () => commands.microsoftClientSettings());
  return (
    <Show
      when={ready(client)?.available !== false}
      fallback={
        <button type="button" disabled class={`${smallButton} disabled:opacity-60`}>
          {props.label} <Chip>{t("Soon")}</Chip>
        </button>
      }
    >
      <BrowserSignIn
        label={props.label}
        small
        waitingText={t("Waiting for Microsoft in your browser…")}
        signIn={() => commands.connectMicrosoft(props.email ?? null)}
        doneText={t("Account connected")}
        failedText={t("Outlook sign-in failed.")}
        onError={props.onError}
      />
    </Show>
  );
}

/** Advanced: the user's own Microsoft application. It has no secret. */
export function MicrosoftAdvanced(): JSX.Element {
  const [client, { refetch }] = createResource(() => commands.microsoftClientSettings());
  const [clientId, setClientId] = createSignal("");
  const [saveError, setSaveError] = createSignal<string | null>(null);

  const save = async (id: string) => {
    try {
      await commands.setMicrosoftClient(id);
      setClientId(id);
      setSaveError(null);
      await refetch();
      notifyDataChanged();
      showSuccess(t("Saved"));
    } catch (failure) {
      console.error("set_microsoft_client failed", failure);
      setSaveError(errorMessage(failure, t("Couldn't save.")));
    }
  };

  return (
    <Show when={ready(client)}>
      {(current) => (
        <details
          onToggle={() => setClientId(current().client_id)}
          class="rounded-card border border-border bg-elev-2 p-3 text-row"
        >
          <summary class="cursor-pointer text-meta text-muted">
            {t("Advanced: use your own Microsoft application")}
          </summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save(clientId());
            }}
            class="mt-3 flex flex-col gap-2"
          >
            <p class="text-meta text-muted">
              {t(
                "Register an application in Microsoft Entra, then paste its application (client) ID. Outlook accounts then reconnect once.",
              )}
            </p>
            <button
              type="button"
              onClick={() => openExternal(MICROSOFT_GUIDE)}
              class="w-fit text-meta text-accent hover:underline"
            >
              {t("How to register it")}
            </button>
            <input
              {...NO_TEXT_ASSIST}
              aria-label={t("Microsoft application (client) ID")}
              placeholder="00000000-0000-0000-0000-000000000000"
              value={clientId()}
              onInput={(event) => setClientId(event.currentTarget.value)}
              class={field}
            />
            <Show when={saveError()}>
              <p role="alert" class="text-meta text-danger">
                {saveError()}
              </p>
            </Show>
            <div class="flex justify-end gap-2">
              <Show when={current().client_id && current().builtin}>
                <button type="button" class={smallButton} onClick={() => void save("")}>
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

/** Advanced: the user's own Google Cloud client. */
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
      notifyDataChanged();
      showSuccess(t("Saved"));
    } catch (failure) {
      console.error("set_google_client failed", failure);
      setSaveError(errorMessage(failure, t("Couldn't save.")));
    }
  };

  const useOrbits = async () => {
    try {
      await commands.setGoogleClient("", null);
      setClientId("");
      await refetch();
      notifyDataChanged();
    } catch (failure) {
      console.error("set_google_client failed", failure);
      setSaveError(errorMessage(failure, t("Couldn't save.")));
    }
  };

  return (
    <Show when={ready(client)}>
      {(current) => (
        <details
          onToggle={() => setClientId(current().client_id)}
          class="rounded-card border border-border bg-elev-2 p-3 text-row"
        >
          <summary class="cursor-pointer text-meta text-muted">
            {t("Advanced: use your own Google Cloud client")}
          </summary>
          <form onSubmit={save} class="mt-3 flex flex-col gap-2">
            <p class="text-meta text-muted">
              {current().builtin
                ? t(
                    "Orbit signs in with its own Google client. Use yours only if your organization requires it; accounts then reconnect once.",
                  )
                : t(
                    "Create an OAuth client of type “Desktop app” in Google Cloud, then paste it here.",
                  )}
            </p>
            <GuideLauncher id="google" />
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
              <p role="alert" class="text-meta text-danger">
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
  const [editEmail, setEditEmail] = createSignal(false);
  const [password, setPassword] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [guess] = createResource(guessAppleAddress);
  const [prefilled, setPrefilled] = createSignal(false);
  const guessed = () => prefilled() && !editEmail();
  createEffect(() => {
    const found = ready(guess);
    if (!found || untrack(email)) return;
    setEmail(found);
    setPrefilled(true);
  });
  createEffect(() => focusSoon(guessed() ? "#icloud-password" : "#icloud-email"));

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
      setError(errorMessage(failure, t("Couldn't connect.")));
    } finally {
      setChecking(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      aria-label={t("Connect iCloud")}
      class="flex flex-col gap-3 rounded-card border border-border bg-elev-2 p-4"
    >
      <p class="text-meta text-muted">
        {t("Apple requires an app-specific password. It covers mail and calendars.")}
      </p>
      <button
        type="button"
        onClick={() => openExternal(APPLE_APP_PASSWORDS)}
        class="w-fit text-meta text-accent hover:underline"
      >
        {t("Create an app-specific password")}
      </button>
      <Show
        when={guessed()}
        fallback={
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
        }
      >
        <p class="flex items-center gap-2 text-meta text-muted">
          {email()}
          <button type="button" class={smallButton} onClick={() => setEditEmail(true)}>
            {t("Edit")}
          </button>
        </p>
      </Show>
      <input
        id="icloud-password"
        type="password"
        aria-label={t("App-specific password")}
        placeholder="xxxx-xxxx-xxxx-xxxx"
        value={password()}
        onInput={(event) => setPassword(event.currentTarget.value)}
        class={field}
      />
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
      <FormActions checking={checking()} onCancel={props.onClose} />
    </form>
  );
}

/** What detection may fill in; a field the user typed in is never overwritten. */
const DETECTED_FIELDS = [
  "username",
  "imap_host",
  "imap_port",
  "imap_security",
  "smtp_host",
  "smtp_port",
  "smtp_security",
] as const;
type DetectedField = (typeof DETECTED_FIELDS)[number];

/** Any IMAP server: the address and password; servers are found from the address. */
function OtherMailForm(props: { onClose: () => void }): JSX.Element {
  const [form, setForm] = createSignal<NewMailAccount>(emptyForm());
  const [error, setError] = createSignal<string | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [detected, setDetected] = createSignal<"idle" | "looking" | "found" | "unknown">("idle");
  const [fromIspdb, setFromIspdb] = createSignal(false);
  const update = (patch: Partial<NewMailAccount>) => setForm({ ...form(), ...patch });
  const edited = new Set<DetectedField>();
  const edit = (field: DetectedField, value: string | number) => {
    if (value === "" || value === 0) edited.delete(field);
    else edited.add(field);
    update({ [field]: value });
  };
  let lookedUp = "";
  let lookup: Promise<void> = Promise.resolve();
  focusSoon("#mail-account-email");

  /** Detection resets what it filled before: an unknown address leaves no stale server. */
  const apply = (servers: MailServersView | null) => {
    const found: Pick<NewMailAccount, DetectedField> = servers
      ? { ...servers, username: servers.username ?? "" }
      : emptyForm();
    const patch: Partial<NewMailAccount> = {};
    for (const field of DETECTED_FIELDS) {
      if (!edited.has(field)) Object.assign(patch, { [field]: found[field] });
    }
    update(patch);
  };

  /** Looks up the servers once per address; only the latest address's answer is kept. */
  const detect = (): Promise<void> => {
    const email = form().email.trim().toLowerCase();
    if (!email.includes("@") || email === lookedUp) return lookup;
    lookedUp = email;
    setDetected("looking");
    lookup = commands
      .detectMailServers(email)
      .catch((failure: unknown) => {
        console.error("detect_mail_servers failed", failure);
        return null;
      })
      .then((servers) => {
        if (email !== lookedUp) return;
        apply(servers);
        setFromIspdb(servers?.from_ispdb ?? true);
        setDetected(servers ? "found" : "unknown");
      });
    return lookup;
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (checking()) return;
    setChecking(true);
    setError(null);
    try {
      await detect();
      await commands.addMailAccount(form());
      // Do not keep the password in memory longer than needed.
      setForm(emptyForm());
      props.onClose();
      notifyDataChanged();
      showSuccess(t("Account connected"));
    } catch (failure) {
      console.error("add_mail_account failed", failure);
      setError(errorMessage(failure, t("Couldn't connect.")));
    } finally {
      setChecking(false);
    }
  };

  const server = (kind: "imap" | "smtp") => (
    <fieldset class="grid grid-cols-[1fr_5rem_8rem] gap-2">
      <legend class="mb-1 text-meta text-muted">
        {kind === "imap" ? t("Incoming (IMAP)") : t("Outgoing (SMTP)")}
      </legend>
      <input
        {...NO_TEXT_ASSIST}
        aria-label={t("Server {kind}", { kind: kind.toUpperCase() })}
        placeholder={t("server")}
        value={form()[`${kind}_host`]}
        onInput={(event) => edit(`${kind}_host`, event.currentTarget.value)}
        class={field}
      />
      <input
        type="number"
        aria-label={t("Port {kind}", { kind: kind.toUpperCase() })}
        value={form()[`${kind}_port`]}
        onInput={(event) => edit(`${kind}_port`, Number(event.currentTarget.value))}
        class={field}
      />
      <select
        aria-label={t("Security {kind}", { kind: kind.toUpperCase() })}
        value={form()[`${kind}_security`]}
        onChange={(event) => edit(`${kind}_security`, event.currentTarget.value as MailSecurity)}
        class={field}
      >
        <option value="tls">SSL/TLS</option>
        <Show when={kind === "smtp"}>
          <option value="starttls">STARTTLS</option>
        </Show>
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
      class="flex flex-col gap-3 rounded-card border border-border bg-elev-2 p-4"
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
      <Show when={isOutlook(form().email)}>
        <p class="text-meta text-muted">{t("Outlook address: use + Outlook above.")}</p>
      </Show>
      <Show when={detected() === "looking"}>
        <p class="flex items-center gap-2 text-meta text-muted">
          <Spinner /> {t("Looking up the servers…")}
        </p>
      </Show>
      <Show when={detected() === "found"}>
        <p class="text-meta text-muted">
          {t("Servers: {imap} and {smtp}", { imap: form().imap_host, smtp: form().smtp_host })}
        </p>
      </Show>
      <Show when={detected() === "unknown"}>
        <p class="text-meta text-muted">
          {t("Unknown provider: enter the servers from its help page.")}
        </p>
      </Show>
      <Show when={detected() === "looking" || fromIspdb()}>
        <p class="text-meta text-muted">
          {t("Looks up the servers in Thunderbird's public database")}
        </p>
      </Show>
      <details open={detected() === "unknown"} class="text-row">
        <summary class="cursor-pointer text-meta text-muted">{t("Advanced")}</summary>
        <div class="mt-3 flex flex-col gap-3">
          <input
            {...NO_TEXT_ASSIST}
            aria-label={t("Username")}
            placeholder={t("Username (if different from the address)")}
            value={form().username}
            onInput={(event) => edit("username", event.currentTarget.value)}
            class={field}
          />
          {server("imap")}
          {server("smtp")}
        </div>
      </details>
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
      <FormActions checking={checking()} onCancel={props.onClose} />
    </form>
  );
}
