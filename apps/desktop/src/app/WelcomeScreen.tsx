import Copy from "lucide-solid/icons/copy";
import { createResource, createSignal, type JSX, Match, Show, Switch } from "solid-js";
import orbitMarkDark from "../assets/orbit-mark-dark.svg";
import orbitMarkLight from "../assets/orbit-mark-light.svg";
import { commands, type DeviceCodeView, type OrbitUser } from "../bindings";
import { theme } from "../theme/theme";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";

const primary =
  "inline-flex h-10 items-center justify-center gap-2 rounded-md bg-accent px-5 font-medium text-accent-contrast disabled:opacity-60";
const secondary =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-muted hover:text-text";

const message = errorMessage;

/** First screen: nothing else opens until the user signs in with GitHub. */
export function WelcomeScreen(props: { onSignedIn: (user: OrbitUser) => void }): JSX.Element {
  const [configured, { refetch }] = createResource(() => commands.githubClientConfigured());
  const [code, setCode] = createSignal<DeviceCodeView | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [starting, setStarting] = createSignal(false);
  const [copied, setCopied] = createSignal(false);

  const signIn = async () => {
    setError(null);
    setStarting(true);
    try {
      const device = await commands.startGithubSignIn();
      setCode(device);
      setStarting(false);
      const user = await commands.finishGithubSignIn();
      props.onSignedIn(user);
    } catch (failure) {
      console.error("GitHub sign-in failed", failure);
      setError(message(failure, "La connexion GitHub a échoué."));
      setCode(null);
      setStarting(false);
    }
  };

  const cancel = () =>
    commands
      .cancelGithubSignIn()
      .catch((failure: unknown) => console.error("cancel failed", failure));

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch (failure) {
      console.warn("clipboard unavailable", failure);
    }
  };

  return (
    <main class="flex h-full flex-col bg-bg text-text">
      <div data-tauri-drag-region class="h-10 shrink-0" />
      <div class="flex flex-1 items-center justify-center p-8">
        <div class="flex w-full max-w-sm flex-col items-center gap-6 text-center">
          <img src={theme() === "dark" ? orbitMarkDark : orbitMarkLight} alt="" class="size-16" />
          <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight">Bienvenue dans Orbit</h1>
            <p class="text-muted">
              Mail, docs, tâches et recherche au même endroit. Crée ton compte Orbit pour commencer.
            </p>
          </div>
          <Switch>
            <Match when={configured.state === "ready" && !configured()}>
              <ClientIdForm
                onSaved={() => {
                  setError(null);
                  void refetch();
                }}
              />
            </Match>
            <Match when={code()}>
              {(current) => (
                <div class="flex w-full flex-col items-center gap-4">
                  <p class="text-sm text-muted">Sur GitHub, entre ce code :</p>
                  <div class="flex items-center gap-2">
                    <output
                      aria-label="Code GitHub"
                      class="rounded-lg border border-border bg-elev-1 px-4 py-2 font-mono text-2xl tracking-widest"
                    >
                      {current().user_code}
                    </output>
                    <button
                      type="button"
                      aria-label="Copier le code"
                      class={secondary}
                      onClick={() => void copy(current().user_code)}
                    >
                      <Copy size={14} /> {copied() ? "Copié" : "Copier"}
                    </button>
                  </div>
                  <p class="text-xs text-muted">
                    La page {current().verification_uri} s'est ouverte dans ton navigateur.
                  </p>
                  <p class="text-sm" aria-live="polite">
                    En attente de ta validation sur GitHub…
                  </p>
                  <button type="button" class={secondary} onClick={() => void cancel()}>
                    Annuler
                  </button>
                </div>
              )}
            </Match>
            <Match when={configured()}>
              <button
                type="button"
                autofocus
                class={primary}
                disabled={starting()}
                onClick={() => void signIn()}
              >
                {starting() ? (
                  <>
                    <Spinner /> Ouverture de GitHub…
                  </>
                ) : (
                  "Continuer avec GitHub"
                )}
              </button>
            </Match>
          </Switch>
          <GuideLauncher id="orbit" firstTime={!configured()} />
          <p class="text-xs text-muted">
            GitHub sert seulement à t'identifier. Tes dépôts, issues et PR se lient ensuite, à part,
            dans Réglages › Apps, avec le compte GitHub de ton choix.
          </p>
          <Show when={error() ?? (configured.error ? "Impossible de démarrer." : null)}>
            {(text) => (
              <p role="alert" class="text-sm text-danger">
                {text()}
              </p>
            )}
          </Show>
        </div>
      </div>
    </main>
  );
}

/** Once, until the Client ID is built into the app. */
function ClientIdForm(props: { onSaved: () => void }): JSX.Element {
  const [value, setValue] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    try {
      await commands.setGithubClientId(value());
      props.onSaved();
    } catch (failure) {
      console.error("set_github_client_id failed", failure);
      setError(message(failure, "Impossible d'enregistrer."));
    }
  };

  return (
    <form onSubmit={save} class="flex w-full flex-col gap-3 text-left">
      <p class="text-xs text-muted">
        Une fois : sur GitHub, Settings → Developer settings → OAuth Apps → New OAuth App, coche «
        Enable Device Flow », puis colle ici son Client ID.
      </p>
      <input
        {...NO_TEXT_ASSIST}
        autofocus
        aria-label="Client ID GitHub"
        placeholder="Client ID (Ov23…)"
        value={value()}
        onInput={(event) => setValue(event.currentTarget.value)}
        class="h-9 rounded-md border border-border bg-bg px-3 text-text placeholder:text-muted focus:border-accent focus:outline-none"
      />
      <Show when={error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
      <button type="submit" class={primary}>
        Continuer
      </button>
    </form>
  );
}
