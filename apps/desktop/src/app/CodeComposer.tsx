import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { type Agent, commands, type Mode } from "../bindings";
import { t } from "../i18n";
import { checkbox } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { ready } from "./blocks";
import { DangerNote, PromptBox } from "./CodeSession";
import { AGENT_NAMES, modeLabel } from "./code";
import { errorMessage } from "./errors";
import { remoteHost } from "./git";
import { showToast } from "./state";

const REPO_KEY = "orbit.code.repo";
const AGENT_KEY = "orbit.code.agent";
const MODES: Mode[] = ["ask", "accept_edits", "auto"];

const select =
  "h-7 min-w-0 rounded-tile border border-border bg-elev-2 px-2 text-meta text-text focus:border-accent focus:outline-none";

function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private storage unavailable: the choice lasts for this session.
  }
}

/**
 * A new code session: which repository (one of the Git client's), which coding agent (the
 * installed ones), how much it may do alone, and whether it works in a separate copy.
 */
export function CodeComposer(props: { onStarted: (id: string) => void }): JSX.Element {
  const [repos] = createResource(async () =>
    (await commands.gitRepos()).filter((entry) => !remoteHost(entry.path)),
  );
  const [agents] = createResource(() => commands.codeAgents());
  const installed = () => (ready(agents) ?? []).filter((entry) => entry.path !== null);
  const [repo, setRepo] = createSignal<string | null>(remembered(REPO_KEY));
  const [agent, setAgent] = createSignal<string | null>(remembered(AGENT_KEY));
  const [mode, setMode] = createSignal<Mode>("accept_edits");
  const [worktree, setWorktree] = createSignal(false);
  const chosenRepo = () => {
    const known = ready(repos) ?? [];
    return known.find((entry) => entry.path === repo())?.path ?? known[0]?.path ?? null;
  };
  const chosenAgent = (): Agent | null => {
    const known = installed();
    return known.find((entry) => entry.agent === agent())?.agent ?? known[0]?.agent ?? null;
  };

  const start = async (prompt: string) => {
    const path = chosenRepo();
    const cli = chosenAgent();
    if (!path || !cli) return false;
    try {
      props.onStarted(await commands.startCodeSession(path, cli, mode(), worktree(), prompt));
      return true;
    } catch (failure) {
      showToast(errorMessage(failure, t("The coding agent couldn't start.")), "error");
      return false;
    }
  };

  return (
    <div class="flex flex-col gap-2">
      <Show when={repos.state === "ready" && agents.state === "ready"}>
        <Show
          when={(ready(repos) ?? []).length > 0}
          fallback={
            <p class="text-meta text-muted">
              {t("Add a repository in the Git client first: code sessions work in one.")}
            </p>
          }
        >
          <Show
            when={installed().length > 0}
            fallback={
              <button
                type="button"
                onClick={() => openApps("ai")}
                class="self-start text-left text-meta text-accent hover:underline"
              >
                {t(
                  "No coding agent found. Install Claude Code, Codex or opencode, or give its path in Settings › AI.",
                )}
              </button>
            }
          >
            <div class="flex flex-wrap items-center gap-1.5">
              <select
                aria-label={t("Repository")}
                class={select}
                value={chosenRepo() ?? ""}
                onChange={(event) => {
                  setRepo(event.currentTarget.value);
                  remember(REPO_KEY, event.currentTarget.value);
                }}
              >
                <For each={ready(repos)}>
                  {(entry) => <option value={entry.path}>{entry.name}</option>}
                </For>
              </select>
              <select
                aria-label={t("Coding agent")}
                class={select}
                value={chosenAgent() ?? ""}
                onChange={(event) => {
                  setAgent(event.currentTarget.value);
                  remember(AGENT_KEY, event.currentTarget.value);
                }}
              >
                <For each={installed()}>
                  {(entry) => <option value={entry.agent}>{AGENT_NAMES[entry.agent]}</option>}
                </For>
              </select>
              <select
                aria-label={t("Permissions")}
                class={select}
                value={mode()}
                onChange={(event) => setMode(event.currentTarget.value as Mode)}
              >
                <For each={MODES}>
                  {(entry) => <option value={entry}>{modeLabel(entry)}</option>}
                </For>
              </select>
            </div>
            <label class="flex items-center gap-1.5 text-meta text-muted">
              <input
                type="checkbox"
                class={checkbox}
                checked={worktree()}
                onChange={(event) => setWorktree(event.currentTarget.checked)}
              />
              {t("In a separate copy (its own branch)")}
            </label>
            <Show when={mode() === "auto"}>
              <DangerNote
                text={t(
                  "Auto runs any command without asking. A malicious repository could make the agent read your Orbit data (mail, messages) and send it out. Use it only on code you trust.",
                )}
              />
            </Show>
            <PromptBox placeholder={t("What should the agent do?")} autofocus onSend={start} />
          </Show>
        </Show>
      </Show>
    </div>
  );
}
