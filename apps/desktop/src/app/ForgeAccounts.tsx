import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type ForgeKind } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Spinner } from "../ui/Feedback";
import { field, NO_TEXT_ASSIST, smallButton } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { createDeviceSignIn, DeviceCodePanel } from "./DeviceCode";
import { errorMessage } from "./errors";
import { GuideLauncher } from "./Guide";
import { showSuccess } from "./state";
import { relativeTime } from "./time-groups";

const HINTS: Record<ForgeKind, string> = {
  github:
    "Token: Settings → Developer settings → Personal access tokens. Classic: tick “repo”. Fine-grained: read access to repositories, issues and pull requests (and write access to comment).",
  gitlab: "Token: Preferences → Access tokens, with “read_api” (or “api” to comment).",
};

/** GitHub and GitLab accounts, several of each. Tokens go to the system keychain. */
export function ForgeAccounts(props: { only?: ForgeKind }): JSX.Element {
  const [all] = createResource(dataVersion, () => commands.forgeAccounts());
  const accounts = () =>
    (ready(all) ?? []).filter((account) => !props.only || account.kind === props.only);
  const [kind, setKind] = createSignal<ForgeKind | null>(null);
  const [instance, setInstance] = createSignal("");
  const [token, setToken] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [clientReady] = createResource(() => commands.githubClientConfigured());
  const oneClick = (choice: ForgeKind | null) => choice === "github" && ready(clientReady) === true;
  const tokenOnly = () => !clientReady.loading && ready(clientReady) !== true;

  const connected = () => {
    setKind(null);
    setToken("");
    notifyDataChanged();
    showSuccess(t("Account connected"));
  };

  const github = createDeviceSignIn({
    start: commands.startForgeGithubSignIn,
    finish: commands.finishForgeGithubSignIn,
    cancel: commands.cancelForgeGithubSignIn,
    onDone: connected,
    failure: "GitHub sign-in failed.",
  });

  const open = (choice: ForgeKind) => {
    setKind(choice);
    setInstance("");
    setToken("");
    setError(null);
    github.setError(null);
    if (oneClick(choice)) void github.run();
    else queueMicrotask(() => document.querySelector<HTMLInputElement>("#forge-token")?.focus());
  };

  const submit = async (event: SubmitEvent, chosen: ForgeKind) => {
    event.preventDefault();
    if (checking()) return;
    setChecking(true);
    try {
      await commands.addForgeAccount({ kind: chosen, instance: instance(), token: token() });
      connected();
    } catch (failure) {
      console.error("add_forge_account failed", failure);
      setError(errorMessage(failure, t("Token rejected.")));
    } finally {
      setChecking(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await commands.removeForgeAccount(id);
      notifyDataChanged();
    } catch (failure) {
      console.error("remove_forge_account failed", failure);
      setError(t("Couldn't remove this account."));
    }
  };

  const tokenForm = (chosen: ForgeKind, closable = true): JSX.Element => (
    <form
      onSubmit={(event) => void submit(event, chosen)}
      aria-label={chosen === "github" ? t("Connect GitHub") : t("Connect GitLab")}
      class="flex flex-col gap-2 rounded-lg border border-border p-4"
    >
      <p class="text-xs text-muted">{t(HINTS[chosen])}</p>
      <input
        {...NO_TEXT_ASSIST}
        aria-label={t("Instance")}
        placeholder={
          chosen === "github"
            ? t("Empty for github.com, otherwise https://ghe.your-company.com")
            : t("Empty for gitlab.com, otherwise https://git.your-domain.com")
        }
        value={instance()}
        onInput={(event) => setInstance(event.currentTarget.value)}
        class={field}
      />
      <input
        id="forge-token"
        type="password"
        aria-label={t("Token")}
        placeholder={t("Personal access token")}
        value={token()}
        onInput={(event) => setToken(event.currentTarget.value)}
        class={field}
      />
      <Show when={error()}>
        <p role="alert" class="text-xs text-danger">
          {error()}
        </p>
      </Show>
      <div class="flex justify-end gap-2">
        <Show when={closable}>
          <button
            type="button"
            class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
            onClick={() => setKind(null)}
          >
            {t("Cancel")}
          </button>
        </Show>
        <button
          type="submit"
          disabled={checking() || !token().trim()}
          class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
        >
          {checking() ? (
            <>
              <Spinner /> {t("Checking…")}
            </>
          ) : (
            t("Connect")
          )}
        </button>
      </div>
    </form>
  );

  return (
    <section class="flex flex-col gap-3">
      <Show when={props.only === "github" && tokenOnly()}>
        <GuideLauncher id="github" firstTime={accounts().length === 0} />
      </Show>
      <Show
        when={accounts().length > 0}
        fallback={<p class="text-muted">{t("No work account connected.")}</p>}
      >
        <ul class="flex flex-col gap-1">
          <For each={accounts()}>
            {(account) => (
              <li class="flex items-center gap-3 rounded-md border border-border px-3 py-2">
                <Avatar name={account.name ?? account.login} src={account.avatar} size={28} />
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate">
                    {account.login} <span class="text-xs text-muted">· {account.host}</span>
                  </span>
                  <span
                    class="text-xs"
                    classList={{
                      "text-danger": !!account.last_error,
                      "text-muted": !account.last_error,
                    }}
                  >
                    {(account.last_error && t(account.last_error)) ??
                      (account.last_sync_at
                        ? t("Synced {time}", { time: relativeTime(new Date(account.last_sync_at)) })
                        : t("First sync…"))}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={t("Remove {login} ({host})", {
                    login: account.login,
                    host: account.host,
                  })}
                  onClick={() => void remove(account.id)}
                  class="flex size-7 items-center justify-center rounded text-muted hover:bg-elev-2 hover:text-text"
                >
                  <Trash size={14} />
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="flex gap-2">
        <Show when={props.only !== "gitlab"}>
          <button type="button" class={smallButton} onClick={() => open("github")}>
            {t("+ GitHub account")}
          </button>
        </Show>
        <Show when={props.only !== "github"}>
          <button type="button" class={smallButton} onClick={() => open("gitlab")}>
            {t("+ GitLab account")}
          </button>
        </Show>
      </div>
      <Show when={kind()}>
        {(chosen) => (
          <Show when={oneClick(chosen())} fallback={tokenForm(chosen())}>
            <div class="flex flex-col gap-3 rounded-lg border border-border p-4">
              <Show
                when={github.code()}
                fallback={
                  <>
                    <Show when={github.error()}>
                      <p role="alert" class="text-xs text-danger">
                        {github.error()}
                      </p>
                    </Show>
                    <div class="flex justify-end gap-2">
                      <button
                        type="button"
                        class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
                        onClick={() => setKind(null)}
                      >
                        {t("Cancel")}
                      </button>
                      <button
                        ref={(button) => queueMicrotask(() => button.focus())}
                        type="button"
                        disabled={github.starting()}
                        onClick={() => void github.run()}
                        class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
                      >
                        {github.starting() ? (
                          <>
                            <Spinner /> {t("Opening GitHub…")}
                          </>
                        ) : (
                          t("Connect GitHub")
                        )}
                      </button>
                    </div>
                  </>
                }
              >
                {(code) => <DeviceCodePanel signIn={github} code={code()} />}
              </Show>
            </div>
          </Show>
        )}
      </Show>
      <Show when={props.only !== "gitlab" && oneClick("github")}>
        <p class="text-xs text-muted">
          {t(
            "Orbit asks GitHub for full access to your repositories, private ones included: GitHub offers nothing narrower to apps like Orbit.",
          )}
        </p>
        <details class="text-sm">
          <summary class="cursor-pointer text-xs text-muted">
            {t("Advanced: connect with a token (GitHub Enterprise)")}
          </summary>
          <div class="mt-2 flex flex-col gap-3">
            <GuideLauncher id="github" firstTime={accounts().length === 0} />
            {tokenForm("github", false)}
          </div>
        </details>
      </Show>
      <p class="text-xs text-muted">
        {t(
          "Only the PRs and issues that concern you become blocks; Orbit only comments when you ask it to.",
        )}
      </p>
    </section>
  );
}
