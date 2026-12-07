import LogOut from "lucide-solid/icons/log-out";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import { createEffect, createResource, createSignal, type JSX, onCleanup, Show } from "solid-js";
import { commands } from "../bindings";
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
      setError("Impossible de se déconnecter.");
    }
  };

  return (
    <section class="flex flex-col gap-4">
      <div>
        <h3 class="font-medium">Ton compte Orbit</h3>
        <p class="mt-1 text-muted">
          Ton identité dans Orbit et la synchronisation entre tes appareils. Il est créé avec
          GitHub, qui ne lui donne que ton profil et ton adresse e-mail : pour travailler avec tes
          dépôts, issues et PR, lie un compte dans Apps.
        </p>
      </div>
      <Show when={ready(user)}>
        {(current) => (
          <div class="flex items-center gap-3 rounded-lg border border-accent/40 bg-accent/5 p-4">
            <Avatar name={current().name ?? current().login} src={current().avatar} size={40} />
            <div class="flex min-w-0 flex-1 flex-col">
              <span class="truncate font-medium">{current().name ?? current().login}</span>
              <span class="truncate text-xs text-muted">
                Identifié via GitHub (@{current().login})
                {current().email ? ` · ${current().email}` : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void signOut()}
              class="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-muted hover:text-text"
            >
              <LogOut size={14} /> Se déconnecter
            </button>
          </div>
        )}
      </Show>
      <button
        type="button"
        onClick={() => openApps("github")}
        class="w-fit text-xs text-accent hover:underline"
      >
        Lier un compte GitHub de travail dans Apps →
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
      setError(errorMessage(failure, "Adresse refusée."));
    }
  };

  return (
    <div class="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h3 class="font-medium">Synchronisation entre appareils</h3>
      <GuideLauncher id="sync" firstTime={!ready(status)?.url} />
      <form onSubmit={save} class="flex gap-2">
        <input
          {...NO_TEXT_ASSIST}
          aria-label="Adresse du serveur"
          placeholder="https://sync.mon-domaine.ch (vide : cet appareil seulement)"
          value={url()}
          onInput={(event) => setUrl(event.currentTarget.value)}
          class="h-8 flex-1 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none"
        />
        <button type="submit" class={smallButton}>
          Enregistrer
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
                ? "Désactivée : tout reste sur cet appareil."
                : (current().last_error ??
                  (current().last_sync_at
                    ? `Synchronisé ${relativeTime(new Date(current().last_sync_at as string))}`
                    : "Première synchronisation…"))}
              {current().url && (current().pending ?? 0) > 0
                ? ` · ${current().pending} en attente`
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
                    .catch((failure: unknown) => showError(failure, "Synchronisation impossible."))
                }
              >
                <RefreshCw size={13} /> Synchroniser
              </button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
      <p class="text-xs text-muted">
        Docs, tâches, tags et liens se synchronisent ; le mail et les réglages restent propres à
        chaque appareil. En cas de modifications simultanées, la dernière envoyée gagne champ par
        champ ; les docs fusionnent sans perte.
      </p>
    </div>
  );
}
