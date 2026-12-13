import RefreshCw from "lucide-solid/icons/refresh-cw";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { commands, type OrbitUser } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Card } from "../ui/Card";
import {
  dangerButton,
  field,
  ghostButton,
  NO_TEXT_ASSIST,
  secondaryButton,
  smallButton,
} from "../ui/inputs";
import { SectionHeader } from "../ui/SectionHeader";
import { openApps } from "./AppsSettings";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";
import { shrinkPhoto } from "./profile-photo";
import { showError } from "./state";
import { relativeTime } from "./time-groups";

/** Who is signed in. Signing out returns to the welcome screen; the workspace stays. */
export function AccountSettings(): JSX.Element {
  const [user, { mutate }] = createResource(() => commands.currentUser());
  const [error, setError] = createSignal<string | null>(null);
  let photoInput: HTMLInputElement | undefined;

  const saveProfile = async (name: string, avatar: string | null) => {
    try {
      mutate(await commands.updateProfile(name, avatar));
      setError(null);
    } catch (failure) {
      console.error("update_profile failed", failure);
      setError(errorMessage(failure, t("Couldn't save your profile.")));
    }
  };

  const pickPhoto = async (current: OrbitUser, file: File | undefined) => {
    if (!file) return;
    try {
      await saveProfile(current.name ?? "", await shrinkPhoto(file));
    } catch (failure) {
      console.error("cannot read the photo", failure);
      setError(t("This photo can't be used."));
    }
  };

  const signOut = async () => {
    try {
      await commands.signOut();
      window.location.reload();
    } catch (failure) {
      console.error("sign_out failed", failure);
      setError(t("Couldn't sign out."));
    }
  };

  return (
    <section
      aria-label={t("Your Orbit account")}
      class="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] items-start gap-5"
    >
      <div class="flex flex-col gap-2.5">
        <Card class="flex flex-col gap-3 px-4">
          <Show when={ready(user)}>
            {(current) => (
              <>
                <div class="flex items-center gap-3.5">
                  <Avatar
                    name={current().name ?? current().login}
                    src={current().avatar}
                    size={52}
                  />
                  <div class="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                    <span class="max-w-full truncate text-title font-semibold">
                      {current().name ?? current().login}
                    </span>
                    <Show when={current().email}>
                      <span class="max-w-full truncate text-meta text-muted">
                        {current().email}
                      </span>
                    </Show>
                    <span class="mt-0.5 inline-flex h-5 max-w-full items-center truncate rounded-full bg-accent-soft px-2 text-meta text-accent">
                      {t("Signed in with GitHub (@{login})", { login: current().login })}
                    </span>
                  </div>
                  <input
                    ref={photoInput}
                    type="file"
                    accept="image/*"
                    class="hidden"
                    onChange={(event) => {
                      void pickPhoto(current(), event.currentTarget.files?.[0]);
                      event.currentTarget.value = "";
                    }}
                  />
                  <div class="flex flex-col items-end gap-1">
                    <button
                      type="button"
                      onClick={() => photoInput?.click()}
                      class={secondaryButton}
                    >
                      {t("Change photo")}
                    </button>
                    <Show when={current().avatar}>
                      <button
                        type="button"
                        onClick={() => void saveProfile(current().name ?? "", null)}
                        class={`${ghostButton} h-6 px-1.5 text-meta`}
                      >
                        {t("Remove photo")}
                      </button>
                    </Show>
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-2.5 border-t border-border pt-3">
                  <label class="flex min-w-0 flex-col gap-1.5 text-meta text-muted">
                    {t("Display name")}
                    <input
                      {...NO_TEXT_ASSIST}
                      value={current().name ?? ""}
                      placeholder={current().login}
                      maxlength={100}
                      onChange={(event) =>
                        void saveProfile(event.currentTarget.value, current().avatar)
                      }
                      class={`${field} text-row`}
                    />
                  </label>
                  <label class="flex min-w-0 flex-col gap-1.5 text-meta text-muted">
                    {t("Email")}
                    <input
                      value={current().email ?? ""}
                      readOnly
                      title={t("Your GitHub email: change it on GitHub.")}
                      class={`${field} text-row`}
                    />
                  </label>
                </div>
              </>
            )}
          </Show>
          <p class="text-meta text-muted">
            {t(
              "Your identity in Orbit and sync between your devices. GitHub shares only your profile and email.",
            )}{" "}
            <button
              type="button"
              onClick={() => openApps("github")}
              class="text-accent hover:underline"
            >
              {t("Link a work GitHub account in Apps →")}
            </button>
          </p>
          <Show when={error()}>
            <p role="alert" class="text-meta text-danger">
              {error()}
            </p>
          </Show>
        </Card>
        <SyncSettings />
      </div>
      <div class="flex items-center gap-3 px-1">
        <p class="flex-1 text-meta text-muted">
          {t("Signing out returns to the welcome screen. The workspace stays on this device.")}
        </p>
        <button type="button" onClick={() => void signOut()} class={dangerButton}>
          {t("Sign out")}
        </button>
      </div>
    </section>
  );
}

/** Where to sync. Without a server, Orbit keeps everything on this device. */
function SyncSettings(): JSX.Element {
  const [status, { refetch }] = createResource(() => commands.syncStatus());
  const [url, setUrl] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  // The status is polled: only a saved address that changed may replace what is being typed.
  const savedUrl = createMemo(() => ready(status)?.url ?? "");
  createEffect(on(savedUrl, setUrl));
  const timer = setInterval(() => void refetch(), 5000);
  onCleanup(() => clearInterval(timer));

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    try {
      await commands.setSyncUrl(url().trim() || null);
      setError(null);
      await refetch();
    } catch (failure) {
      console.error("set_sync_url failed", failure);
      setError(errorMessage(failure, t("Address rejected.")));
    }
  };

  const uploadToAccount = () =>
    commands
      .uploadWorkspaceToAccount()
      .then(() => refetch())
      .catch((failure: unknown) => showError(failure, t("Couldn't sync.")));

  const keepOnThisDevice = () =>
    commands
      .setSyncUrl(null)
      .then(() => refetch())
      .catch((failure: unknown) => showError(failure, t("Couldn't turn sync off.")));

  return (
    <Card class="flex flex-col gap-3 px-4 text-row">
      <SectionHeader plain title={t("Sync between devices")} />
      <form onSubmit={save} class="flex gap-2">
        <input
          {...NO_TEXT_ASSIST}
          aria-label={t("Server address")}
          placeholder={t("https://sync.your-domain.com (empty: this device only)")}
          value={url()}
          onInput={(event) => setUrl(event.currentTarget.value)}
          class={`${field} min-w-0 flex-1`}
        />
        <button type="submit" class={smallButton}>
          {t("Save")}
        </button>
      </form>
      <Show when={ready(status)}>
        {(current) => (
          <div class="flex items-center gap-3 text-meta">
            <span
              class="flex-1"
              classList={{
                "text-danger": !!current().last_error,
                "text-muted": !current().last_error,
              }}
            >
              {!current().url
                ? t("Off: everything stays on this device.")
                : current().other_user
                  ? t("Paused.")
                  : (current().last_error ??
                    (current().last_sync_at
                      ? t("Synced {when}", {
                          when: relativeTime(new Date(current().last_sync_at as string)),
                        })
                      : t("First sync…")))}
              {current().url && (current().pending ?? 0) > 0
                ? ` · ${t("{count} pending", { count: current().pending ?? 0 })}`
                : null}
            </span>
            <Show when={current().url}>
              <button
                type="button"
                class={smallButton}
                onClick={() =>
                  commands
                    .syncNow()
                    .then(() => setTimeout(() => void refetch(), 2500))
                    .catch((failure: unknown) => showError(failure, t("Couldn't sync.")))
                }
              >
                <RefreshCw size={13} /> {t("Sync now")}
              </button>
            </Show>
          </div>
        )}
      </Show>
      <GuideLauncher id="sync" />
      <Show when={ready(status)?.url && ready(status)?.other_user}>
        {(login) => (
          <div role="alert" class="flex flex-col gap-2 rounded-tile bg-warning-soft p-3 text-meta">
            <p>
              {t(
                "Signed in as @{login}, but this device last synced as another GitHub account. Nothing is sent until you choose.",
                { login: login() },
              )}
            </p>
            <div class="flex flex-wrap gap-2">
              <button type="button" class={smallButton} onClick={uploadToAccount}>
                {t("Upload this device's workspace to @{login}", { login: login() })}
              </button>
              <button type="button" class={smallButton} onClick={keepOnThisDevice}>
                {t("Keep it on this device only")}
              </button>
            </div>
          </div>
        )}
      </Show>
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
      <p class="text-meta text-muted">
        {t(
          "Docs, tasks, tags and links sync; mail and settings stay on each device. When edits collide, the last one sent wins field by field; docs merge without loss.",
        )}
      </p>
    </Card>
  );
}
