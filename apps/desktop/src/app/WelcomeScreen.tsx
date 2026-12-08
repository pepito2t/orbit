import { createResource, createSignal, type JSX, Match, Show, Switch } from "solid-js";
import { commands, type OrbitUser } from "../bindings";
import { t } from "../i18n";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { OrbitMark } from "../ui/OrbitMark";
import { createDeviceSignIn, DeviceCodePanel } from "./DeviceCode";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";

const primary =
  "inline-flex h-10 items-center justify-center gap-2 rounded-md bg-accent px-5 font-medium text-accent-contrast disabled:opacity-60";

const message = errorMessage;

/** First screen: nothing else opens until the user signs in with GitHub. */
export function WelcomeScreen(props: { onSignedIn: (user: OrbitUser) => void }): JSX.Element {
  const [configured, { refetch }] = createResource(() => commands.githubClientConfigured());
  const signIn = createDeviceSignIn({
    start: commands.startGithubSignIn,
    finish: commands.finishGithubSignIn,
    cancel: commands.cancelGithubSignIn,
    onDone: (user) => props.onSignedIn(user),
    failure: "GitHub sign-in failed.",
  });

  return (
    <main class="flex h-full flex-col bg-bg text-text">
      <div data-tauri-drag-region class="h-10 shrink-0" />
      <div class="flex flex-1 items-center justify-center p-8">
        <div class="flex w-full max-w-sm flex-col items-center gap-6 text-center">
          <OrbitMark size={64} spin={signIn.starting()} />
          <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight">{t("Welcome to Orbit")}</h1>
            <p class="text-muted">
              {t(
                "Mail, docs, tasks and search in one place. Create your Orbit account to get started.",
              )}
            </p>
          </div>
          <Switch>
            <Match when={configured.state === "ready" && !configured()}>
              <ClientIdForm
                onSaved={() => {
                  signIn.setError(null);
                  void refetch();
                }}
              />
            </Match>
            <Match when={signIn.code()}>
              {(current) => <DeviceCodePanel signIn={signIn} code={current()} forge="GitHub" />}
            </Match>
            <Match when={configured()}>
              <button
                type="button"
                autofocus
                class={primary}
                disabled={signIn.starting()}
                onClick={() => void signIn.run()}
              >
                {signIn.starting() ? (
                  <>
                    <Spinner /> {t("Opening GitHub…")}
                  </>
                ) : (
                  t("Continue with GitHub")
                )}
              </button>
            </Match>
          </Switch>
          <Show when={configured.state === "ready" && !configured()}>
            <GuideLauncher id="orbit" firstTime />
          </Show>
          <p class="text-xs text-muted">
            {t(
              "GitHub is only used to identify you. Your repos, issues and PRs are linked separately afterwards, in Settings › Apps, with the GitHub account of your choice.",
            )}
          </p>
          <Show when={signIn.error() ?? (configured.error ? t("Couldn't start.") : null)}>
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
      setError(message(failure, t("Couldn't save.")));
    }
  };

  return (
    <form onSubmit={save} class="flex w-full flex-col gap-3 text-left">
      <p class="text-xs text-muted">
        {t(
          "One-time setup: on GitHub, Settings → Developer settings → OAuth Apps → New OAuth App, tick “Enable Device Flow”, then paste its Client ID here.",
        )}
      </p>
      <input
        {...NO_TEXT_ASSIST}
        autofocus
        aria-label={t("Client ID GitHub")}
        placeholder={t("Client ID (Ov23…)")}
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
        {t("Continue")}
      </button>
    </form>
  );
}
