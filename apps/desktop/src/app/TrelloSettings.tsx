import { createResource, createSignal, type JSX, Match, Show, Switch } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { ErrorState } from "../ui/Feedback";
import {
  dangerButton,
  field,
  ghostButton,
  NO_TEXT_ASSIST,
  primaryButton,
  secondaryButton,
} from "../ui/inputs";
import { loadState, ready } from "./blocks";
import { errorMessage } from "./errors";
import { bumpTrello, trelloVersion } from "./trello";

/** Settings › Apps › Trello: connect with Trello's consent page (or a pasted token), disconnect. */
export function TrelloSettings(): JSX.Element {
  const [status, { refetch }] = createResource(trelloVersion, () => commands.trelloStatus());
  const [busy, setBusy] = createSignal(false);
  const [pasting, setPasting] = createSignal(false);
  const [token, setToken] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);

  const run = async (work: () => Promise<unknown>, failure: string) => {
    setError(null);
    setBusy(true);
    try {
      await work();
      setPasting(false);
      setToken("");
      bumpTrello();
    } catch (cause) {
      setError(errorMessage(cause, failure));
    } finally {
      setBusy(false);
    }
  };

  const paste = () => {
    setPasting(true);
    commands.trelloOpenTokenPage().catch((cause: unknown) => {
      setError(errorMessage(cause, t("Couldn't open the link.")));
    });
  };

  return (
    <section class="flex flex-col gap-4">
      <p class="text-muted">
        {t(
          "Your Trello boards on the Tasks kanban. Orbit talks to Trello from this computer, and the access token is kept in the system keychain.",
        )}
      </p>
      <Switch>
        <Match when={loadState(status, refetch).error}>
          {(message) => <ErrorState message={message()} onRetry={refetch} />}
        </Match>
        <Match when={ready(status)?.available === false}>
          <p class="text-muted">{t("Trello isn't available in this build.")}</p>
        </Match>
        <Match when={ready(status)?.account}>
          {(account) => (
            <div class="flex items-center gap-3 rounded-tile border border-border bg-elev-2 px-3 py-2">
              <span class="flex-1 truncate">{t("Connected as {name}", { name: account() })}</span>
              <button
                type="button"
                class={dangerButton}
                disabled={busy()}
                onClick={() =>
                  void run(() => commands.trelloSignOut(), t("Couldn't disconnect Trello."))
                }
              >
                {t("Disconnect")}
              </button>
            </div>
          )}
        </Match>
        <Match when={ready(status)}>
          <div class="flex flex-wrap items-center gap-2">
            <Show
              when={busy() && !pasting()}
              fallback={
                <button
                  type="button"
                  class={primaryButton}
                  disabled={busy()}
                  onClick={() =>
                    void run(() => commands.trelloSignIn(), t("Couldn't connect Trello."))
                  }
                >
                  {t("Connect Trello")}
                </button>
              }
            >
              <span class="text-muted">{t("Waiting for Trello in your browser…")}</span>
              <button
                type="button"
                class={secondaryButton}
                onClick={() => void commands.trelloCancelSignIn()}
              >
                {t("Cancel")}
              </button>
            </Show>
            <Show when={!pasting() && !busy()}>
              <button type="button" class={ghostButton} onClick={paste}>
                {t("Paste a token instead")}
              </button>
            </Show>
          </div>
          <Show when={pasting()}>
            <form
              class="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run(() => commands.trelloSaveToken(token()), t("Couldn't connect Trello."));
              }}
            >
              <label for="trello-token" class="text-row">
                {t("Allow Orbit in the Trello page that opened, then paste the token it shows")}
              </label>
              <div class="flex items-center gap-2">
                <input
                  id="trello-token"
                  {...NO_TEXT_ASSIST}
                  type="password"
                  value={token()}
                  onInput={(event) => setToken(event.currentTarget.value)}
                  class={`${field} w-80`}
                />
                <button type="submit" class={primaryButton} disabled={busy() || !token().trim()}>
                  {t("Connect")}
                </button>
              </div>
            </form>
          </Show>
        </Match>
      </Switch>
      <Show when={error()}>
        <p role="alert" class="text-meta text-danger">
          {error()}
        </p>
      </Show>
    </section>
  );
}
