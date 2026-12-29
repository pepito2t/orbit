import { createResource, createSignal, type JSX, Show } from "solid-js";
import { commands, type OrbitUser } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Card } from "../ui/Card";
import { dangerButton, field, ghostButton, NO_TEXT_ASSIST, secondaryButton } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { shrinkPhoto } from "./profile-photo";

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
            {t("Your identity in Orbit. GitHub shares only your profile and email.")}{" "}
            <button
              type="button"
              onClick={() => openApps("github")}
              class="text-accent hover:underline"
            >
              {t("Connect mail and calendar in Apps →")}
            </button>
          </p>
          <Show when={error()}>
            <p role="alert" class="text-meta text-danger">
              {error()}
            </p>
          </Show>
        </Card>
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
