import LogOut from "lucide-solid/icons/log-out";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import { createEffect, createResource, createSignal, type JSX, onCleanup, Show } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";
import { showError } from "./state";
import { relativeTime } from "./time-groups";

/** Who is signed in. Signing out returns to the welcome screen; the workspace stays. */
export function AccountSettings(): JSX.Element {
  const [user] = createResource(() => commands.currentUser());
  const [error, setError] = createSignal<string | null>(null);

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
    <section class="flex flex-col gap-4">
      <div>
        <h3 class="font-medium">{t("Your Orbit account")}</h3>
        <p class="mt-1 text-muted">
          {t(
            "Your identity in Orbit, and sync between your devices. It is created with GitHub, which only shares your profile and email address: to work with your repos, issues and PRs, link an account in Apps.",
          )}
        </p>
      </div>
      <Show when={ready(user)}>
        {(current) => (
          <div class="flex items-center gap-3 rounded-lg border border-accent/40 bg-accent/5 p-4">
            <Avatar name={current().name ?? current().login} src={current().avatar} size={40} />
            <div class="flex min-w-0 flex-1 flex-col">
              <span class="truncate font-medium">{current().name ?? current().login}</span>
              <span class="truncate text-xs text-muted">
                {t("Signed in with GitHub (@{login})", { login: current().login })}
                {current().email ? ` · ${current().email}` : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void signOut()}
              class="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-muted hover:text-text"
            >
              <LogOut size={14} /> {t("Sign out")}
            </button>
          </div>
        )}
      </Show>
      <button
        type="button"
        onClick={() => openApps("github")}
        class="w-fit text-xs text-accent hover:underline"
      >
        {t("Link a work GitHub account in Apps →")}
      </button>
      <SyncSettings />
      <Show when={error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
    </section>
  );
}

const smallButton =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-muted hover:text-text";

/** Where to sync. Without a server, Orbit keeps everything on this device. */
function SyncSettings(): JSX.Element {
  const [status, { refetch }] = createResource(() => commands.syncStatus());
  const [url, setUrl] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  createEffect(() => setUrl(ready(status)?.url ?? ""));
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
    <div class="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h3 class="font-medium">{t("Sync between devices")}</h3>
      <GuideLauncher id="sync" firstTime={!ready(status)?.url} />
      <form onSubmit={save} class="flex gap-2">
        <input
          {...NO_TEXT_ASSIST}
          aria-label={t("Server address")}
          placeholder={t("https://sync.your-domain.com (empty: this device only)")}
          value={url()}
          onInput={(event) => setUrl(event.currentTarget.value)}
          class="h-8 flex-1 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <button type="submit" class={smallButton}>
          {t("Save")}
        </button>
      </form>
      <Show when={ready(status)}>
        {(current) => (
          <div class="flex items-center gap-3 text-xs">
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
      <Show when={ready(status)?.url && ready(status)?.other_user}>
        {(login) => (
          <div role="alert" class="flex flex-col gap-2 rounded-md border border-border p-3 text-xs">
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
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
      <p class="text-xs text-muted">
        {t(
          "Docs, tasks, tags and links sync; mail and settings stay on each device. When edits collide, the last one sent wins field by field; docs merge without loss.",
        )}
      </p>
    </div>
  );
}
