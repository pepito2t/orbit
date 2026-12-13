import { createResource, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import { commands } from "../bindings";
import { t } from "../i18n";
import { writeSetting } from "../settings/settings-file";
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
import { boardsByWorkspace, bumpTrello, defaultList, trelloVersion } from "./trello";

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
            <>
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
              <DefaultListPicker />
            </>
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

/** Where cards made from Orbit (the New dialog, mail, issues, the agent) go. */
function DefaultListPicker(): JSX.Element {
  const [boards, { refetch: refetchBoards }] = createResource(trelloVersion, () =>
    commands.trelloBoards(),
  );
  const [board, setBoard] = createSignal(defaultList()?.board ?? "");
  const [lists, { refetch: refetchLists }] = createResource(
    () => board() || false,
    async (id) => (await commands.trelloBoard(id, false)).columns,
  );
  const chosen = defaultList;
  const pickBoard = (id: string) => {
    setBoard(id);
    if (chosen()?.board !== id) writeSetting("trello.defaultList", null);
  };

  return (
    <div class="flex flex-col gap-2">
      <h4 class="text-row font-medium">{t("New cards go to")}</h4>
      <Switch>
        <Match
          when={loadState(boards, refetchBoards).error ?? loadState(lists, refetchLists).error}
        >
          {(message) => (
            <ErrorState
              message={message()}
              onRetry={() => {
                refetchBoards();
                refetchLists();
              }}
            />
          )}
        </Match>
        <Match when={ready(boards)}>
          {(all) => (
            <div class="flex flex-wrap items-center gap-2">
              <select
                aria-label={t("Board for new cards")}
                value={board()}
                onChange={(event) => pickBoard(event.currentTarget.value)}
                class={`${field} w-56 cursor-pointer`}
              >
                <option value="">{t("Choose a board")}</option>
                <For each={boardsByWorkspace(all())}>
                  {(group) => (
                    <optgroup label={group.workspace ?? t("Personal boards")}>
                      <For each={group.boards}>
                        {(entry) => <option value={entry.id}>{entry.name}</option>}
                      </For>
                    </optgroup>
                  )}
                </For>
              </select>
              <Show when={board()}>
                <select
                  aria-label={t("List for new cards")}
                  value={chosen()?.board === board() ? (chosen()?.list ?? "") : ""}
                  onChange={(event) =>
                    writeSetting(
                      "trello.defaultList",
                      event.currentTarget.value
                        ? { board: board(), list: event.currentTarget.value }
                        : null,
                    )
                  }
                  class={`${field} w-56 cursor-pointer`}
                >
                  <option value="">{t("Choose a list")}</option>
                  <For each={ready(lists) ?? []}>
                    {(list) => <option value={list.id}>{list.name}</option>}
                  </For>
                </select>
              </Show>
            </div>
          )}
        </Match>
      </Switch>
    </div>
  );
}
