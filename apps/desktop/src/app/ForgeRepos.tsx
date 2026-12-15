import Book from "lucide-solid/icons/book";
import { createResource, createSignal, Index, type JSX, Show } from "solid-js";
import { commands, type ForgeAccountView, type ForgeRepoView } from "../bindings";
import { t } from "../i18n";
import { Spinner } from "../ui/Feedback";
import { field, NO_TEXT_ASSIST, switchInput } from "../ui/inputs";
import { notifyDataChanged, ready } from "./blocks";
import { errorMessage } from "./errors";

/** Repositories shown before "Manage" opens the whole list. */
const SHOWN = 5;

/** An account's repositories; one turned off leaves the Forges lists, badges and notifications. */
export function ForgeRepos(props: { account: ForgeAccountView }): JSX.Element {
  const [repos, { mutate }] = createResource(
    () => props.account.id,
    (id) => commands.forgeAccountRepos(id),
  );
  const [managing, setManaging] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const all = () => ready(repos) ?? [];
  const shown = () => {
    if (!managing()) return all().slice(0, SHOWN);
    const needle = query().trim().toLowerCase();
    return all().filter((entry) => entry.repo.toLowerCase().includes(needle));
  };
  const mark = (repo: string, followed: boolean) =>
    mutate((list) => list?.map((entry) => (entry.repo === repo ? { ...entry, followed } : entry)));
  const follow = async (entry: ForgeRepoView, followed: boolean) => {
    mark(entry.repo, followed);
    try {
      await commands.setForgeRepoFollowed(props.account.id, entry.repo, followed);
      setError(null);
      notifyDataChanged();
    } catch (failure) {
      console.error("set_forge_repo_followed failed", failure);
      mark(entry.repo, !followed);
      setError(t("Couldn't save this choice."));
    }
  };
  const login = () => `@${props.account.login}`;

  return (
    <section aria-label={t("Repositories of {login}", { login: login() })} class="flex flex-col">
      <Show when={repos.loading}>
        <p class="flex items-center gap-2 text-meta text-muted">
          <Spinner /> {t("Loading repositories…")}
        </p>
      </Show>
      <Show when={all().length > 0}>
        <div class="flex items-center gap-2 pb-1">
          <h4 class="min-w-0 flex-1 truncate text-row font-medium">
            {all().length === 1
              ? t("1 repository · {login}", { login: login() })
              : t("{count} repositories · {login}", { count: all().length, login: login() })}
          </h4>
          <Show when={all().length > SHOWN}>
            <button
              type="button"
              aria-expanded={managing()}
              class="shrink-0 rounded-key px-1 text-meta font-medium text-accent hover:underline"
              onClick={() => {
                setQuery("");
                setManaging(!managing());
              }}
            >
              {managing() ? t("Show less") : t("Manage")}
            </button>
          </Show>
        </div>
        <Show when={managing()}>
          <input
            {...NO_TEXT_ASSIST}
            type="search"
            aria-label={t("Filter repositories")}
            placeholder={t("Filter repositories")}
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            class={`${field} mb-1`}
          />
        </Show>
        <ul class="flex flex-col">
          <Index
            each={shown()}
            fallback={<li class="py-1 text-meta text-muted">{t("No repository matches.")}</li>}
          >
            {(entry) => (
              <li>
                <label
                  class="flex h-7 items-center gap-2"
                  classList={{ "text-muted": !entry().followed }}
                >
                  <Book size={13} aria-hidden="true" class="shrink-0 text-muted" />
                  <span class="min-w-0 flex-1 truncate font-mono text-mono">{entry().repo}</span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-checked={entry().followed}
                    checked={entry().followed}
                    onChange={(event) => void follow(entry(), event.currentTarget.checked)}
                    class={switchInput}
                  />
                </label>
              </li>
            )}
          </Index>
        </ul>
        <p class="pt-1 text-meta text-muted">
          {t(
            "Turned off, a repository's issues and pull requests leave your lists and stop notifying you.",
          )}
        </p>
      </Show>
      <Show
        when={
          error() ??
          (repos.error ? errorMessage(repos.error, t("Couldn't list the repositories.")) : null)
        }
      >
        {(message) => (
          <p role="alert" class="text-meta text-danger">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}
