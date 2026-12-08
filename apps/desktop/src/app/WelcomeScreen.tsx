import Copy from "lucide-solid/icons/copy";
import { createResource, createSignal, type JSX, Match, Show, Switch } from "solid-js";
import { commands, type DeviceCodeView, type OrbitUser } from "../bindings";
import { t } from "../i18n";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { OrbitMark } from "../ui/OrbitMark";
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
      void copy(device.user_code);
      const user = await commands.finishGithubSignIn();
      props.onSignedIn(user);
    } catch (failure) {
      console.error("GitHub sign-in failed", failure);
      setError(message(failure, t("GitHub sign-in failed.")));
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
          <OrbitMark size={64} spin={starting()} />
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
                  setError(null);
                  void refetch();
                }}
              />
            </Match>
            <Match when={code()}>
              {(current) => (
                <div class="flex w-full flex-col items-center gap-4">
                  <p class="text-sm text-muted">{t("On GitHub, enter this code:")}</p>
                  <div class="flex items-center gap-2">
                    <output
                      aria-label={t("GitHub code")}
                      class="rounded-lg border border-border bg-elev-1 px-4 py-2 font-mono text-2xl tracking-widest"
                    >
                      {current().user_code}
                    </output>
                    <button
                      type="button"
                      aria-label={t("Copy code")}
                      class={secondary}
                      onClick={() => void copy(current().user_code)}
                    >
                      <Copy size={14} /> {copied() ? t("Copied") : t("Copy")}
                    </button>
                  </div>
                  <Show when={copied()}>
                    <p class="text-sm text-accent">
                      {t("Code copied — paste it on the GitHub page that just opened.")}
                    </p>
                  </Show>
                  <p class="text-xs text-muted">
                    {t("The page {url} opened in your browser.", {
                      url: current().verification_uri,
                    })}
                  </p>
                  <p class="text-sm" aria-live="polite">
                    {t("Waiting for you to approve on GitHub…")}
                  </p>
                  <button type="button" class={secondary} onClick={() => void cancel()}>
                    {t("Cancel")}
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
          <Show when={error() ?? (configured.error ? t("Couldn't start.") : null)}>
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
