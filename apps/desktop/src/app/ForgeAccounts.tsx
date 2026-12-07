import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { commands, type ForgeKind } from "../bindings";
import { Avatar } from "../ui/Avatar";
import { Spinner } from "../ui/Feedback";
import { NO_TEXT_ASSIST } from "../ui/inputs";
import { dataVersion, notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";
import { showSuccess } from "./state";
import { relativeTime } from "./time-groups";

const field =
  "h-8 rounded-md border border-border bg-bg px-2.5 text-text placeholder:text-muted focus:border-accent focus:outline-none";
const smallButton =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text";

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

  const open = (choice: ForgeKind) => {
    setKind(choice);
    setInstance("");
    setToken("");
    setError(null);
    queueMicrotask(() => document.querySelector<HTMLInputElement>("#forge-token")?.focus());
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const chosen = kind();
    if (!chosen || checking()) return;
    setChecking(true);
    try {
      await commands.addForgeAccount({ kind: chosen, instance: instance(), token: token() });
      setKind(null);
      setToken("");
      notifyDataChanged();
      showSuccess("Account connected");
    } catch (failure) {
      console.error("add_forge_account failed", failure);
      setError(errorMessage(failure, "Token rejected."));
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
      setError("Couldn't remove this account.");
    }
  };

  return (
    <section class="flex flex-col gap-3">
      <Show
        when={accounts().length > 0}
        fallback={<p class="text-muted">No work account connected.</p>}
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
                    {account.last_error ??
                      (account.last_sync_at
                        ? `Synced ${relativeTime(new Date(account.last_sync_at))}`
                        : "First sync…")}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${account.login} (${account.host})`}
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
            + GitHub account
          </button>
        </Show>
        <Show when={props.only !== "github"}>
          <button type="button" class={smallButton} onClick={() => open("gitlab")}>
            + GitLab account
          </button>
        </Show>
      </div>
      <Show when={kind()}>
        {(chosen) => (
          <form
            onSubmit={submit}
            aria-label={`Connect ${chosen() === "github" ? "GitHub" : "GitLab"}`}
            class="flex flex-col gap-2 rounded-lg border border-border p-4"
          >
            <p class="text-xs text-muted">{HINTS[chosen()]}</p>
            <input
              {...NO_TEXT_ASSIST}
              aria-label="Instance"
              placeholder={
                chosen() === "github"
                  ? "Empty for github.com, otherwise https://ghe.your-company.com"
                  : "Empty for gitlab.com, otherwise https://git.your-domain.com"
              }
              value={instance()}
              onInput={(event) => setInstance(event.currentTarget.value)}
              class={field}
            />
            <input
              id="forge-token"
              type="password"
              aria-label="Token"
              placeholder="Personal access token"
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
              <button
                type="button"
                class="h-8 rounded-md border border-border px-3 text-muted hover:text-text"
                onClick={() => setKind(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={checking() || !token().trim()}
                class="h-8 rounded-md bg-accent px-3 text-accent-contrast disabled:opacity-60"
              >
                {checking() ? (
                  <>
                    <Spinner /> Checking…
                  </>
                ) : (
                  "Connect"
                )}
              </button>
            </div>
          </form>
        )}
      </Show>
      <p class="text-xs text-muted">
        Only the PRs and issues that concern you become blocks; Orbit only comments when you ask it
        to.
      </p>
    </section>
  );
}
