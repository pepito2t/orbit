import { createResource, createSignal, type JSX, Show } from "solid-js";
import { commands, type Profile } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Card } from "../ui/Card";
import { field, ghostButton, NO_TEXT_ASSIST, secondaryButton } from "../ui/inputs";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { shrinkPhoto } from "./profile-photo";

/** The name and photo Orbit shows for you, on this device only. */
export function ProfileSettings(): JSX.Element {
  const [profile, { mutate }] = createResource(() => commands.profile());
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

  const pickPhoto = async (current: Profile, file: File | undefined) => {
    if (!file) return;
    try {
      await saveProfile(current.name ?? "", await shrinkPhoto(file));
    } catch (failure) {
      console.error("cannot read the photo", failure);
      setError(t("This photo can't be used."));
    }
  };

  return (
    <section aria-label={t("Your profile")} class="max-w-lg">
      <div class="flex flex-col gap-2.5">
        <Card class="flex flex-col gap-3 px-4">
          <Show when={ready(profile)}>
            {(current) => (
              <>
                <div class="flex items-center gap-3.5">
                  <Avatar name={current().name ?? t("You")} src={current().avatar} size={52} />
                  <span class="min-w-0 flex-1 truncate text-title font-semibold">
                    {current().name ?? t("You")}
                  </span>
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
                <div class="border-t border-border pt-3">
                  <label class="flex min-w-0 flex-col gap-1.5 text-meta text-muted">
                    {t("Display name")}
                    <input
                      {...NO_TEXT_ASSIST}
                      value={current().name ?? ""}
                      placeholder={t("Your name")}
                      maxlength={100}
                      onChange={(event) =>
                        void saveProfile(event.currentTarget.value, current().avatar)
                      }
                      class={`${field} text-row`}
                    />
                  </label>
                </div>
              </>
            )}
          </Show>
          <p class="text-meta text-muted">
            {t("Orbit shows this name and photo on what you write. They stay on this device.")}
          </p>
          <Show when={error()}>
            <p role="alert" class="text-meta text-danger">
              {error()}
            </p>
          </Show>
        </Card>
      </div>
    </section>
  );
}
