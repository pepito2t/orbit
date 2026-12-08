import ArrowDown from "lucide-solid/icons/arrow-down";
import ArrowUp from "lucide-solid/icons/arrow-up";
import Plus from "lucide-solid/icons/plus";
import X from "lucide-solid/icons/x";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type WebApp } from "../bindings";
import { t } from "../i18n";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { Choice } from "./AppearanceSettings";
import { ready } from "./blocks";
import { errorMessage } from "./errors";
import { WebAppIcon } from "./WebAppView";
import {
  hostOf,
  loadWebApps,
  moveWebApp,
  WEB_APP_PRESETS,
  type WebAppPreset,
  webApps,
} from "./web-apps";

const field =
  "h-8 min-w-0 flex-1 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none";
const iconButton =
  "flex size-7 items-center justify-center rounded-md text-muted hover:bg-elev-2 hover:text-text disabled:opacity-40";

/** Settings › Apps › Web apps: sites shown in the rail, each signed in on its own. */
export function WebAppsSettings(): JSX.Element {
  const [name, setName] = createSignal("");
  const [url, setUrl] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [meetings, { mutate: setMeetings }] = createResource(() => commands.meetingSettings());

  const chooseMeetings = async (where: "orbit" | "browser") => {
    const before = meetings();
    if (!before) return;
    setMeetings({ ...before, in_orbit: where === "orbit" });
    try {
      await commands.setMeetingsInOrbit(where === "orbit");
    } catch (failure) {
      setMeetings(before);
      setError(errorMessage(failure, t("Couldn't save these settings.")));
    }
  };

  const chooseNotes = async (enabled: boolean) => {
    const before = meetings();
    if (!before) return;
    setMeetings({ ...before, notes: enabled });
    try {
      await commands.setMeetingNotes(enabled);
    } catch (failure) {
      setMeetings(before);
      setError(errorMessage(failure, t("Couldn't save these settings.")));
    }
  };

  const add = async (siteName: string, siteUrl: string): Promise<boolean> => {
    setAdding(true);
    try {
      await commands.addWebApp(siteName, siteUrl);
      await loadWebApps();
      setError(null);
      return true;
    } catch (failure) {
      setError(errorMessage(failure, t("Couldn't add this site.")));
      return false;
    } finally {
      setAdding(false);
    }
  };

  const remove = async (app: WebApp) => {
    try {
      await commands.removeWebApp(app.id);
      await loadWebApps();
    } catch (failure) {
      setError(errorMessage(failure, t("Couldn't remove this site.")));
    }
  };

  const added = (preset: WebAppPreset) =>
    webApps().some((app) => hostOf(app.url) === hostOf(preset.url));

  return (
    <div class="flex flex-col gap-4">
      <p class="text-muted">
        {t(
          "Sites you keep open in Orbit, in the rail. Each one has its own sign-in and storage; it never sees your Orbit data.",
        )}
      </p>
      <Show when={webApps().length > 0}>
        <ul aria-label={t("Web apps")} class="flex flex-col gap-1">
          <For each={webApps()}>
            {(app, index) => (
              <li class="flex items-center gap-3 rounded-lg border border-border px-3 py-2">
                <WebAppIcon app={app} size={24} />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate font-medium">{app.name}</span>
                  <span class="truncate text-xs text-muted">{hostOf(app.url)}</span>
                </span>
                <button
                  type="button"
                  aria-label={t("Move {name} up", { name: app.name })}
                  disabled={index() === 0}
                  onClick={() => void moveWebApp(app.id, -1)}
                  class={iconButton}
                >
                  <ArrowUp size={14} />
                </button>
                <button
                  type="button"
                  aria-label={t("Move {name} down", { name: app.name })}
                  disabled={index() === webApps().length - 1}
                  onClick={() => void moveWebApp(app.id, 1)}
                  class={iconButton}
                >
                  <ArrowDown size={14} />
                </button>
                <button
                  type="button"
                  aria-label={t("Remove {name} and its sign-in", { name: app.name })}
                  onClick={() => void remove(app)}
                  class={iconButton}
                >
                  <X size={14} />
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="flex flex-wrap gap-2">
        <For each={WEB_APP_PRESETS.filter((preset) => !added(preset))}>
          {(preset) => (
            <button
              type="button"
              disabled={adding()}
              onClick={() => void add(preset.name, preset.url)}
              class="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 hover:border-accent disabled:opacity-60"
            >
              <Plus size={14} /> {t("Add {name}", { name: preset.name })}
            </button>
          )}
        </For>
      </div>
      <form
        aria-label={t("Add a site")}
        onSubmit={(event) => {
          event.preventDefault();
          void add(name(), url()).then((done) => {
            if (!done) return;
            setName("");
            setUrl("");
          });
        }}
        class="flex flex-col gap-2 rounded-lg border border-border p-4"
      >
        <h4 class="font-medium">{t("Add a site")}</h4>
        <div class="flex gap-2">
          <input
            {...NO_TEXT_ASSIST}
            aria-label={t("Name")}
            placeholder={t("Name (optional)")}
            value={name()}
            onInput={(event) => setName(event.currentTarget.value)}
            class={field}
          />
          <input
            {...NO_TEXT_ASSIST}
            aria-label={t("Address")}
            placeholder="app.example.com"
            value={url()}
            onInput={(event) => setUrl(event.currentTarget.value)}
            class={field}
          />
          <button
            type="submit"
            disabled={adding() || !url().trim()}
            class="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
          >
            <Show when={adding()} fallback={t("Add")}>
              <Spinner /> {t("Adding…")}
            </Show>
          </button>
        </div>
        <Show when={error()}>
          {(message) => (
            <p role="alert" class="text-xs text-danger">
              {message()}
            </p>
          )}
        </Show>
      </form>
      <Show when={ready(meetings)?.supported && ready(meetings)}>
        {(current) => (
          <div class="flex flex-col gap-2">
            <h4 class="font-medium">{t("Google Meet")}</h4>
            <p class="text-xs text-muted">
              {t(
                'Join opens Meet in Orbit, signed in once for every meeting. The event keeps an "Open in browser" link.',
              )}
            </p>
            <Choice
              legend={t("Open meetings")}
              options={[
                { value: "orbit", label: t("In Orbit") },
                { value: "browser", label: t("In my browser") },
              ]}
              value={current().in_orbit ? "orbit" : "browser"}
              onChange={(where) => void chooseMeetings(where)}
            />
          </div>
        )}
      </Show>
      <Show when={ready(meetings)}>
        {(current) => (
          <label class="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={current().notes}
              onChange={(event) => void chooseNotes(event.currentTarget.checked)}
              class="accent-[var(--accent)]"
            />
            {t("Create meeting notes when I join")}
          </label>
        )}
      </Show>
      <p class="text-xs text-muted">
        {t(
          "Links to other sites open in your browser. Remove a site to sign out of it and delete what it stored.",
        )}
      </p>
    </div>
  );
}
