import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Ellipsis from "lucide-solid/icons/ellipsis";
import Plus from "lucide-solid/icons/plus";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type ForgeCliAccountView, type ForgeKind } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Spinner } from "../ui/Feedback";
import {
  field,
  iconButton,
  menuContent,
  menuItem,
  NO_TEXT_ASSIST,
  secondaryButton,
  smallButton,
} from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { createDeviceSignIn, DeviceCodePanel, type DeviceSignIn } from "./DeviceCode";
import { errorMessage } from "./errors";
import { ForgeRepos } from "./ForgeRepos";
import { GuideLauncher } from "./Guide";
import { showSuccess } from "./state";
import { relativeTime } from "./time-groups";

const HINTS: Record<ForgeKind, string> = {
  github:
    "Token: Settings → Developer settings → Personal access tokens. Classic: tick “repo”. Fine-grained: read access to repositories, issues and pull requests (and write access to comment).",
  gitlab: "Token: Preferences → Access tokens, with “read_api” (or “api” to comment).",
};

/** The one-click sign-in, for github.com and gitlab.com. */
const ONE_CLICK: Record<
  ForgeKind,
  { name: "GitHub" | "GitLab"; opening: string; connect: string; scope: string; advanced: string }
> = {
  github: {
    name: "GitHub",
    opening: "Opening GitHub…",
    connect: "Connect GitHub",
    scope:
      "Orbit asks GitHub for full access to your repositories, private ones included: GitHub offers nothing narrower to apps like Orbit.",
    advanced: "Advanced: connect with a token (GitHub Enterprise)",
  },
  gitlab: {
    name: "GitLab",
    opening: "Opening GitLab…",
    connect: "Connect GitLab",
    scope:
      "Orbit asks GitLab for the “api” scope: read and write access to the API, needed to comment and review. GitLab offers nothing narrower that can write.",
    advanced: "Advanced: connect with a token (self-managed GitLab)",
  },
};

const KINDS: ForgeKind[] = ["github", "gitlab"];

const CLI: Record<ForgeKind, { name: string; use: string }> = {
  github: { name: "gh", use: "Use GitHub CLI (gh) account @{login}" },
  gitlab: { name: "glab", use: "Use GitLab CLI (glab) account @{login}" },
};

/** GitHub and GitLab accounts, several of each. Tokens go to the system keychain. */
export function ForgeAccounts(props: { only?: ForgeKind }): JSX.Element {
  const [all] = createResource(dataVersion, () => commands.forgeAccounts());
  const accounts = () =>
    (ready(all) ?? []).filter((account) => !props.only || account.kind === props.only);
  const [pickedId, setPicked] = createSignal<string | null>(null);
  const picked = () => accounts().find((account) => account.id === pickedId()) ?? accounts()[0];
  const [kind, setKind] = createSignal<ForgeKind | null>(null);
  const [instance, setInstance] = createSignal("");
  const [token, setToken] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [githubReady] = createResource(() => commands.githubClientConfigured());
  const [gitlabReady] = createResource(() => commands.gitlabClientConfigured());
  const clientReady = (choice: ForgeKind) => (choice === "github" ? githubReady : gitlabReady);
  const oneClick = (choice: ForgeKind | null) =>
    choice !== null && ready(clientReady(choice)) === true;
  const shown = () => KINDS.filter((choice) => !props.only || props.only === choice);
  const [cliFound] = createResource(() =>
    Promise.all(shown().map((choice) => commands.forgeCliAccount(choice, ""))),
  );
  const cliOffers = () =>
    (ready(cliFound) ?? []).filter(
      (cli): cli is ForgeCliAccountView =>
        !!cli &&
        !accounts().some((account) => account.login === cli.login && account.host === cli.host),
    );
  const [cliError, setCliError] = createSignal<string | null>(null);
  const useCli = async (cli: ForgeCliAccountView) => {
    setCliError(null);
    try {
      await commands.addForgeCliAccount(cli.kind, "");
      connected();
    } catch (failure) {
      console.error("add_forge_cli_account failed", failure);
      setCliError(errorMessage(failure, t("Couldn't use this account.")));
    }
  };

  const connected = () => {
    setKind(null);
    setToken("");
    notifyDataChanged();
    showSuccess(t("Account connected"));
  };

  const signIns: Record<ForgeKind, DeviceSignIn> = {
    github: createDeviceSignIn({
      start: commands.startForgeGithubSignIn,
      finish: commands.finishForgeGithubSignIn,
      cancel: commands.cancelForgeGithubSignIn,
      onDone: connected,
      failure: "GitHub sign-in failed.",
    }),
    gitlab: createDeviceSignIn({
      start: commands.startForgeGitlabSignIn,
      finish: commands.finishForgeGitlabSignIn,
      cancel: commands.cancelForgeGitlabSignIn,
      onDone: connected,
      failure: "GitLab sign-in failed.",
    }),
  };

  const open = (choice: ForgeKind) => {
    setKind(choice);
    setInstance("");
    setToken("");
    setError(null);
    signIns[choice].setError(null);
    if (oneClick(choice)) void signIns[choice].run();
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
      class="flex flex-col gap-2 rounded-card border border-border bg-elev-2 p-4"
    >
      <p class="text-meta text-muted">{t(HINTS[chosen])}</p>
      <GuideLauncher id={chosen} />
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
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
      <div class="flex justify-end gap-2">
        <Show when={closable}>
          <button
            type="button"
            class="h-8 rounded-key border border-border bg-elev-2 px-3 text-row text-text hover:bg-hover"
            onClick={() => setKind(null)}
          >
            {t("Cancel")}
          </button>
        </Show>
        <button
          type="submit"
          disabled={checking() || !token().trim()}
          class="h-8 rounded-key bg-accent px-3 text-row font-medium text-accent-contrast hover:bg-accent-hover disabled:opacity-60"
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

  const lastSync = () =>
    accounts()
      .map((account) => account.last_sync_at)
      .filter((at): at is string => !!at)
      .sort()
      .at(-1);
  const [syncing, setSyncing] = createSignal(false);
  const syncNow = async () => {
    setSyncing(true);
    try {
      await commands.syncForgesNow();
      notifyDataChanged();
    } catch (failure) {
      console.error("sync_forges_now failed", failure);
      setError(t("Couldn't sync."));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <section class="flex flex-1 flex-col gap-3">
      <div class="-mb-1 flex items-center gap-2">
        <h4 class="text-label text-muted uppercase">{t("Accounts")}</h4>
        <span class="font-mono text-mono text-muted tabular-nums">{accounts().length}</span>
        <span class="flex-1" />
        <For each={shown()}>
          {(choice) => (
            <button
              type="button"
              class="flex shrink-0 items-center gap-1 rounded-key px-1 text-meta font-medium text-accent hover:underline"
              onClick={() => open(choice)}
            >
              <Plus size={13} aria-hidden="true" />
              {props.only ? t("Add account") : ONE_CLICK[choice].name}
            </button>
          )}
        </For>
      </div>
      <For each={cliOffers()}>
        {(cli) => (
          <button
            type="button"
            class={`${secondaryButton} self-start`}
            onClick={() => void useCli(cli)}
          >
            {t(CLI[cli.kind].use, { login: cli.login })}
          </button>
        )}
      </For>
      <Show when={cliError()}>
        <p role="alert" class="text-meta text-danger">
          {cliError()}
        </p>
      </Show>
      <Show
        when={accounts().length > 0}
        fallback={<p class="text-muted">{t("No work account connected.")}</p>}
      >
        <ul class="flex flex-col gap-1">
          <For each={accounts()}>
            {(account) => (
              <li
                class="flex items-center gap-3 rounded-tile border border-border py-1 pr-1.5 pl-2.5"
                classList={{
                  "bg-hover": accounts().length > 1 && picked()?.id === account.id,
                  "bg-elev-2": accounts().length === 1 || picked()?.id !== account.id,
                }}
              >
                <button
                  type="button"
                  aria-label={t("Repositories of {login}", { login: `@${account.login}` })}
                  aria-pressed={picked()?.id === account.id}
                  class="flex min-w-0 flex-1 items-center gap-3 rounded-key text-left"
                  onClick={() => setPicked(account.id)}
                >
                  <Avatar name={account.name ?? account.login} src={account.avatar} size={26} />
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span class="truncate font-medium">{`@${account.login}`}</span>
                    <span
                      class="truncate text-meta"
                      classList={{
                        "text-danger": !!account.last_error,
                        "text-muted": !account.last_error,
                      }}
                    >
                      {account.host} ·{" "}
                      {account.from_cli
                        ? `${t("via {cli}", { cli: CLI[account.kind].name })} · `
                        : ""}
                      {(account.last_error && t(account.last_error)) ||
                        (account.last_sync_at
                          ? t("Synced {time}", {
                              time: relativeTime(new Date(account.last_sync_at)),
                            })
                          : t("First sync…"))}
                    </span>
                  </span>
                </button>
                <Show when={account.reconnect && oneClick(account.kind)}>
                  <button type="button" class={smallButton} onClick={() => open(account.kind)}>
                    {t("Reconnect")}
                  </button>
                </Show>
                <DropdownMenu>
                  <DropdownMenu.Trigger
                    aria-label={t("More for {login}", { login: account.login })}
                    class={`${iconButton} size-7`}
                  >
                    <Ellipsis size={14} aria-hidden="true" />
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content class={menuContent}>
                      <DropdownMenu.Item
                        class={`${menuItem} text-danger`}
                        onSelect={() => void remove(account.id)}
                      >
                        {t("Remove {login} ({host})", {
                          login: account.login,
                          host: account.host,
                        })}
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={kind()}>
        {(chosen) => (
          <Show when={oneClick(chosen())} fallback={tokenForm(chosen())}>
            <div class="flex flex-col gap-3 rounded-card border border-border bg-elev-2 p-4">
              <Show
                when={signIns[chosen()].code()}
                fallback={
                  <>
                    <Show when={signIns[chosen()].error()}>
                      <p role="alert" class="text-meta text-danger">
                        {signIns[chosen()].error()}
                      </p>
                    </Show>
                    <div class="flex justify-end gap-2">
                      <button
                        type="button"
                        class="h-8 rounded-key border border-border bg-elev-2 px-3 text-row text-text hover:bg-hover"
                        onClick={() => setKind(null)}
                      >
                        {t("Cancel")}
                      </button>
                      <button
                        ref={(button) => queueMicrotask(() => button.focus())}
                        type="button"
                        disabled={signIns[chosen()].starting()}
                        onClick={() => void signIns[chosen()].run()}
                        class="h-8 rounded-key bg-accent px-3 text-row font-medium text-accent-contrast hover:bg-accent-hover disabled:opacity-60"
                      >
                        {signIns[chosen()].starting() ? (
                          <>
                            <Spinner /> {t(ONE_CLICK[chosen()].opening)}
                          </>
                        ) : (
                          t(ONE_CLICK[chosen()].connect)
                        )}
                      </button>
                    </div>
                  </>
                }
              >
                {(code) => (
                  <DeviceCodePanel
                    signIn={signIns[chosen()]}
                    code={code()}
                    forge={ONE_CLICK[chosen()].name}
                  />
                )}
              </Show>
            </div>
          </Show>
        )}
      </Show>
      <Show when={picked()}>{(account) => <ForgeRepos account={account()} />}</Show>
      <For each={shown().filter(oneClick)}>
        {(choice) => (
          <>
            <p class="text-meta text-muted">{t(ONE_CLICK[choice].scope)}</p>
            <details class="text-row">
              <summary class="cursor-pointer text-meta text-muted">
                {t(ONE_CLICK[choice].advanced)}
              </summary>
              <div class="mt-2">{tokenForm(choice, false)}</div>
            </details>
          </>
        )}
      </For>
      <p class="text-meta text-muted">
        {t(
          "Only the PRs and issues that concern you, or that you open, become blocks; Orbit only comments when you ask it to.",
        )}
      </p>
      <Show when={accounts().length > 0}>
        <footer class="mt-auto flex items-center gap-2 border-t border-border pt-4">
          <span class="flex-1 truncate text-meta text-muted">
            {lastSync()
              ? t("Synced {time}", { time: relativeTime(new Date(lastSync() as string)) })
              : t("First sync…")}
          </span>
          <button
            type="button"
            class={secondaryButton}
            disabled={syncing()}
            onClick={() => void syncNow()}
          >
            {syncing() ? <Spinner /> : null}
            {t("Sync now")}
          </button>
        </footer>
      </Show>
    </section>
  );
}
