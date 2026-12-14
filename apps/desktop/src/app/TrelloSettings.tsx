import Trash from "lucide-solid/icons/trash";
import { createResource, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import { commands, type TrelloAccount_Serialize as TrelloAccount } from "../bindings";
import { t } from "../i18n";
import { writeSetting } from "../settings/settings-file";
import { Avatar } from "../ui/Avatar";
import { ErrorState } from "../ui/Feedback";
import {
  field,
  ghostButton,
  NO_TEXT_ASSIST,
  primaryButton,
  secondaryButton,
  smallButton,
} from "../ui/inputs";
import { loadState, ready } from "./blocks";
import { errorMessage } from "./errors";
import {
  accountName,
  boardKey,
  boardsByAccount,
  bumpTrello,
  defaultList,
  findBoard,
  trelloVersion,
} from "./trello";

/**
 * Settings › Apps › Trello: the connected accounts, each removable or reconnected; another added
 * with Trello's consent page (or a pasted token).
 */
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
        <Match when={ready(status)}>
          {(current) => (
            <>
              <Show when={current().accounts.length > 0}>
                <ul class="flex flex-col gap-1">
                  <For each={current().accounts}>
                    {(account) => (
                      <li class="flex items-center gap-3 rounded-tile border border-border bg-elev-2 px-3 py-2">
                        <Avatar name={accountName(account)} src={account.avatar_url} size={28} />
                        <div class="flex min-w-0 flex-1 flex-col">
                          <span class="truncate">{accountName(account)}</span>
                          <Show
                            when={!account.revoked}
                            fallback={
                              <span class="text-meta text-danger">
                                {t("Trello refused this account: reconnect it.")}
                              </span>
                            }
                          >
                            <Show when={account.username}>
                              <span class="truncate text-meta text-muted">@{account.username}</span>
                            </Show>
                          </Show>
                        </div>
                        <Show when={account.revoked}>
                          <button
                            type="button"
                            class={smallButton}
                            disabled={busy()}
                            onClick={() =>
                              void run(() => commands.trelloSignIn(), t("Couldn't connect Trello."))
                            }
                          >
                            {t("Reconnect")}
                          </button>
                        </Show>
                        <button
                          type="button"
                          aria-label={t("Remove {name}", { name: accountName(account) })}
                          title={t("Disconnect")}
                          disabled={busy()}
                          onClick={() =>
                            void run(
                              () => commands.trelloSignOut(account.id),
                              t("Couldn't disconnect Trello."),
                            )
                          }
                          class="flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-text"
                        >
                          <Trash size={14} />
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <div class="flex flex-wrap items-center gap-2">
                <Show
                  when={busy() && !pasting()}
                  fallback={
                    <button
                      type="button"
                      class={current().accounts.length > 0 ? secondaryButton : primaryButton}
                      disabled={busy()}
                      onClick={() =>
                        void run(() => commands.trelloSignIn(), t("Couldn't connect Trello."))
                      }
                    >
                      {current().accounts.length > 0 ? t("Add account") : t("Connect Trello")}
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
                    void run(
                      () => commands.trelloSaveToken(token()),
                      t("Couldn't connect Trello."),
                    );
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
                    <button
                      type="submit"
                      class={primaryButton}
                      disabled={busy() || !token().trim()}
                    >
                      {t("Connect")}
                    </button>
                  </div>
                </form>
              </Show>
              <Show when={current().accounts.length > 0}>
                <DefaultListPicker accounts={current().accounts} />
              </Show>
            </>
          )}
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
function DefaultListPicker(props: { accounts: readonly TrelloAccount[] }): JSX.Element {
  const [boards, { refetch: refetchBoards }] = createResource(trelloVersion, () =>
    commands.trelloBoards(),
  );
  const chosen = defaultList;
  const start = chosen();
  const [board, setBoard] = createSignal(start ? boardKey(start.account, start.board) : "");
  const selected = () => findBoard(ready(boards) ?? [], board());
  const [lists, { refetch: refetchLists }] = createResource(
    () => selected() ?? false,
    async (shown) => (await commands.trelloBoard(shown.account ?? "", shown.id, false)).columns,
  );
  const isChosen = () => {
    const current = chosen();
    const shown = selected();
    return (
      current !== null &&
      shown !== undefined &&
      current.board === shown.id &&
      (current.account ?? shown.account) === shown.account
    );
  };
  const pickBoard = (key: string) => {
    setBoard(key);
    if (!isChosen()) writeSetting("trello.defaultList", null);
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
                value={
                  selected() ? boardKey(selected()?.account ?? null, selected()?.id ?? "") : ""
                }
                onChange={(event) => pickBoard(event.currentTarget.value)}
                class={`${field} w-56 cursor-pointer`}
              >
                <option value="">{t("Choose a board")}</option>
                <For each={boardsByAccount(props.accounts, all())}>
                  {(section) => (
                    <For each={section.groups}>
                      {(group) => (
                        <optgroup
                          label={
                            section.account
                              ? `${accountName(section.account)} · ${group.label}`
                              : group.label
                          }
                        >
                          <For each={group.boards}>
                            {(entry) => (
                              <option value={boardKey(entry.account, entry.id)}>
                                {entry.name}
                              </option>
                            )}
                          </For>
                        </optgroup>
                      )}
                    </For>
                  )}
                </For>
              </select>
              <Show when={selected()}>
                {(shown) => (
                  <select
                    aria-label={t("List for new cards")}
                    value={isChosen() ? (chosen()?.list ?? "") : ""}
                    onChange={(event) =>
                      writeSetting(
                        "trello.defaultList",
                        event.currentTarget.value
                          ? {
                              account: shown().account,
                              board: shown().id,
                              list: event.currentTarget.value,
                            }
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
                )}
              </Show>
            </div>
          )}
        </Match>
      </Switch>
    </div>
  );
}
