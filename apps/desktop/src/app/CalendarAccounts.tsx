import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { type CalendarAccountView, commands } from "../bindings";
import { t } from "../i18n";
import { settingAt, writeSetting } from "../settings/settings-file";
import { Avatar } from "../ui/Avatar";
import { field, NO_TEXT_ASSIST, smallButton, switchInput } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { caldavServerFor, calendarProviderOf } from "./calendar";
import { errorMessage } from "./errors";
import {
  FormActions,
  focusSoon,
  GoogleAdvanced,
  GoogleButton,
  ICloudForm,
  MicrosoftAdvanced,
  MicrosoftButton,
  ProviderBadge,
} from "./MailAccounts";
import {
  IN_APP_MEETINGS,
  MEETING_NOTES_FOLDER,
  MEETING_NOTES_ON,
  meetingNotesOn,
  meetingsInOrbit,
  setMeetingsInOrbit,
} from "./meetings";
import { showSuccess } from "./state";

/** Settings › Apps › Calendar: Google, Outlook, iCloud or any CalDAV server. */
export function CalendarAccounts(): JSX.Element {
  const [all] = createResource(dataVersion, () => commands.calendarAccounts());
  const accounts = () => ready(all) ?? [];
  const [error, setError] = createSignal<string | null>(null);
  const [toRemove, setToRemove] = createSignal<CalendarAccountView | null>(null);
  const [adding, setAdding] = createSignal<"icloud" | "caldav" | null>(null);
  const notesFolder = () => {
    const folder = settingAt(MEETING_NOTES_FOLDER);
    return typeof folder === "string" && folder !== "" ? folder : null;
  };

  const pickNotesFolder = async () => {
    try {
      const folder = await commands.pickMeetingNotesFolder();
      if (folder) writeSetting(MEETING_NOTES_FOLDER, folder);
    } catch (failure) {
      setError(errorMessage(failure, t("Couldn't use this folder.")));
    }
  };

  const remove = async (account: CalendarAccountView) => {
    setToRemove(null);
    try {
      await commands.removeMailAccount(account.account_id);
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
        fallback={<p class="text-muted">{t("No calendars connected.")}</p>}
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
                  <Show
                    when={
                      account.error ??
                      (!account.enabled && "Calendar permission missing: reconnect Google.")
                    }
                  >
                    {(problem) => <span class="text-meta text-danger">{t(problem())}</span>}
                  </Show>
                </div>
                <Show when={account.provider === "google" && (!account.enabled || account.error)}>
                  <GoogleButton
                    label={t("Reconnect")}
                    onError={setError}
                    email={account.email}
                    small
                  />
                </Show>
                <Show when={account.provider === "microsoft" && account.error}>
                  <MicrosoftButton
                    label={t("Reconnect")}
                    onError={setError}
                    email={account.email}
                  />
                </Show>
                <Show
                  when={toRemove()?.account_id === account.account_id}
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
                  <span class="text-meta text-muted">
                    {t("Its mail goes too. Nothing is deleted on the server.")}
                  </span>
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

      <div class="flex flex-col gap-2">
        <h3 class="text-meta text-muted">{t("Add a calendar")}</h3>
        <div class="flex flex-wrap items-center gap-2">
          <GoogleButton label={t("Sign in with Google")} onError={setError} />
          <MicrosoftButton label="+ Outlook" onError={setError} />
          <button type="button" class={smallButton} onClick={() => setAdding("icloud")}>
            + iCloud
          </button>
          <button type="button" class={smallButton} onClick={() => setAdding("caldav")}>
            + {t("Other (CalDAV)")}
          </button>
        </div>
      </div>
      <Show when={IN_APP_MEETINGS}>
        <label class="flex items-center justify-between gap-3 text-row">
          {t("Open Google Meet in an Orbit window (off: in the browser)")}
          <input
            type="checkbox"
            role="switch"
            aria-checked={meetingsInOrbit()}
            checked={meetingsInOrbit()}
            onChange={(event) => setMeetingsInOrbit(event.currentTarget.checked)}
            class={switchInput}
          />
        </label>
      </Show>
      <label class="flex items-center justify-between gap-3 text-row">
        {t("Create meeting notes when I join")}
        <input
          type="checkbox"
          role="switch"
          aria-checked={meetingNotesOn()}
          checked={meetingNotesOn()}
          onChange={(event) => writeSetting(MEETING_NOTES_ON, event.currentTarget.checked)}
          class={switchInput}
        />
      </label>
      <Show when={meetingNotesOn()}>
        <div class="flex flex-wrap items-center gap-2 pl-6 text-meta text-muted">
          <span class="min-w-0 truncate" title={notesFolder() ?? undefined}>
            {notesFolder() ?? t("In the notes folder")}
          </span>
          <button type="button" class={smallButton} onClick={() => void pickNotesFolder()}>
            {t("Choose folder…")}
          </button>
          <Show when={notesFolder()}>
            <button
              type="button"
              class={smallButton}
              onClick={() => writeSetting(MEETING_NOTES_FOLDER, null)}
            >
              {t("Use the notes folder")}
            </button>
          </Show>
        </div>
      </Show>
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
      <Show when={adding() === "icloud"}>
        <ICloudForm onClose={() => setAdding(null)} />
      </Show>
      <Show when={adding() === "caldav"}>
        <CalDavForm onClose={() => setAdding(null)} />
      </Show>
      <GoogleAdvanced />
      <MicrosoftAdvanced />
      <p class="text-meta text-muted">
        {t("Passwords and sign-in tokens stay in your system keychain.")}
      </p>
    </section>
  );
}

/** Any CalDAV server: address and password; the server is found from the address when known. */
function CalDavForm(props: { onClose: () => void }): JSX.Element {
  const [email, setEmail] = createSignal("");
  const [server, setServer] = createSignal("");
  const [username, setUsername] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [checking, setChecking] = createSignal(false);
  focusSoon("#caldav-email");

  const found = () => caldavServerFor(email());
  const provider = () => calendarProviderOf(email());
  const unknown = () => provider() === "unknown";

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (checking()) return;
    setChecking(true);
    setError(null);
    try {
      await commands.connectCaldav(
        server().trim() || found() || "",
        email().trim(),
        username().trim() || email().trim(),
        password(),
      );
      setPassword("");
      props.onClose();
      notifyDataChanged();
      showSuccess(t("Account connected"));
    } catch (failure) {
      console.error("connect_caldav failed", failure);
      setError(errorMessage(failure, t("Couldn't connect.")));
    } finally {
      setChecking(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      aria-label={t("Connect a CalDAV calendar")}
      class="flex flex-col gap-3 rounded-card border border-border bg-elev-2 p-4"
    >
      <input
        {...NO_TEXT_ASSIST}
        id="caldav-email"
        type="email"
        aria-label={t("Address")}
        placeholder={t("Email address")}
        value={email()}
        onInput={(event) => setEmail(event.currentTarget.value)}
        class={field}
      />
      <input
        type="password"
        aria-label={t("Password")}
        placeholder={t("Password or app password")}
        value={password()}
        onInput={(event) => setPassword(event.currentTarget.value)}
        class={field}
      />
      <Show when={provider() === "google"}>
        <p class="text-meta text-muted">{t('Google address: use "Sign in with Google" above.')}</p>
      </Show>
      <Show when={provider() === "microsoft"}>
        <p class="text-meta text-muted">{t("Outlook address: use + Outlook above.")}</p>
      </Show>
      <Show when={provider() === "icloud"}>
        <p class="text-meta text-muted">{t("iCloud address: use + iCloud above.")}</p>
      </Show>
      <Show when={unknown()}>
        <p class="text-meta text-muted">
          {t("Unknown provider: enter the server address from its help page.")}
        </p>
      </Show>
      <details open={unknown()} class="text-row">
        <summary class="cursor-pointer text-meta text-muted">{t("Advanced")}</summary>
        <div class="mt-3 flex flex-col gap-3">
          <input
            {...NO_TEXT_ASSIST}
            aria-label={t("Server address")}
            placeholder={found() ?? "https://caldav.example.com"}
            value={server()}
            onInput={(event) => setServer(event.currentTarget.value)}
            class={field}
          />
          <input
            {...NO_TEXT_ASSIST}
            aria-label={t("Username")}
            placeholder={t("Username (if different from the address)")}
            value={username()}
            onInput={(event) => setUsername(event.currentTarget.value)}
            class={field}
          />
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
