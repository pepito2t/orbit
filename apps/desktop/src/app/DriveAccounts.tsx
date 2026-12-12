import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type DriveAccountView } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { smallButton } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { GoogleAdvanced, GoogleButton } from "./MailAccounts";

/** Settings › Apps › Google Drive: each Google account turns Drive on or off on its own. */
export function DriveAccounts(): JSX.Element {
  const [all] = createResource(dataVersion, () => commands.driveAccounts());
  const accounts = () => ready(all) ?? [];
  const [error, setError] = createSignal<string | null>(null);

  const turnOff = async (account: DriveAccountView) => {
    setError(null);
    try {
      await commands.turnOffDrive(account.account_id);
      notifyDataChanged();
    } catch (failure) {
      console.error("turn_off_drive failed", failure);
      setError(errorMessage(failure, t("Couldn't turn Drive off.")));
    }
  };

  return (
    <section class="flex flex-col gap-4">
      <p class="text-muted">
        {t(
          "Orbit lists, searches and previews your files, and uploads new ones. It never changes or deletes a file. Nothing is copied: each view asks Google again.",
        )}
      </p>
      <Show
        when={accounts().length > 0}
        fallback={
          <Show when={all.state === "ready"}>
            <p class="text-muted">{t("Connect a Google account first, then turn Drive on.")}</p>
            <div>
              <GoogleButton label={t("Sign in with Google")} onError={setError} />
            </div>
          </Show>
        }
      >
        <ul class="flex flex-col gap-1">
          <For each={accounts()}>
            {(account) => (
              <li class="flex items-center gap-3 rounded-md border border-border px-3 py-2">
                <Avatar name={account.name || account.email} src={account.avatar} size={28} />
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate">{account.email}</span>
                  <span class="text-xs text-muted">
                    {!account.enabled
                      ? t("Drive off")
                      : account.can_upload
                        ? t("Drive on")
                        : t("Drive on, reading only: reconnect to allow uploads")}
                  </span>
                </div>
                <Show
                  when={account.enabled}
                  fallback={
                    <GoogleButton
                      label={t("Turn on Drive")}
                      onError={setError}
                      driveFor={account.account_id}
                      small
                    />
                  }
                >
                  <GoogleButton
                    label={t("Reconnect")}
                    onError={setError}
                    driveFor={account.account_id}
                    small
                  />
                  <button
                    type="button"
                    class={smallButton}
                    aria-label={t("Turn off Drive for {email}", { email: account.email })}
                    onClick={() => void turnOff(account)}
                  >
                    {t("Turn off")}
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
      <GoogleAdvanced />
      <p class="text-xs text-muted">
        {t(
          "Turning Drive off stops Orbit from reading it. To withdraw the permission from Google too, remove Orbit at myaccount.google.com/permissions.",
        )}
      </p>
    </section>
  );
}
