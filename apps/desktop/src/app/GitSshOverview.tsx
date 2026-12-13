import GitBranch from "lucide-solid/icons/git-branch";
import GitPullRequestArrow from "lucide-solid/icons/git-pull-request-arrow";
import Server from "lucide-solid/icons/server";
import Terminal from "lucide-solid/icons/terminal";
import { createResource, For, type JSX, Show } from "solid-js";
import { commands, type StatusView } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { SkeletonText } from "../ui/Feedback";
import { card, primaryButton, secondaryButton } from "../ui/inputs";
import { openApps } from "./AppsSettings";
import { ready } from "./blocks";
import { remoteAction, SidebarButton } from "./GitHeader";
import { type GitPlace, gitVersion, remoteHost } from "./git";
import { relativeTime, shortTime } from "./time-groups";

const RECENT_COMMITS = 8;

/** A repo over SSH at a glance: where it lives, its last commits, remotes, branches and working
 * tree; the Git views are one click away. */
export function GitSshOverview(props: {
  path: string;
  status: StatusView | undefined;
  onOpenGit: (place: GitPlace) => void;
}): JSX.Element {
  const [refs] = createResource(
    () => ({ repo: props.path, version: gitVersion() }),
    ({ repo }) => commands.gitRefs(repo),
  );
  const [log] = createResource(
    () => ({ repo: props.path, version: gitVersion() }),
    ({ repo }) => commands.gitLog(repo),
  );
  const host = () => remoteHost(props.path) ?? "";
  const folder = () => props.path.slice(`ssh://${host()}`.length);
  const name = () => folder().split("/").filter(Boolean).pop() ?? folder();
  const branches = () => (ready(refs)?.branches ?? []).filter((branch) => !branch.remote);
  const files = () => props.status?.files ?? [];
  const staged = () => files().filter((file) => file.staged).length;

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <header class="flex shrink-0 items-start gap-3 px-5 pt-3.5 pb-3">
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <div class="flex min-w-0 items-center gap-2">
            <SidebarButton />
            <GitBranch size={16} class="shrink-0 text-kind-forge" />
            <h1 class="truncate text-title font-semibold text-text">{name()}</h1>
            <span class="flex h-6 shrink-0 items-center rounded-full bg-hover px-2.5 text-meta text-muted">
              {t("Over SSH")}
            </span>
          </div>
          <p class="flex min-w-0 items-center gap-2 text-meta text-muted">
            <Server size={13} class="shrink-0" />
            <span class="truncate font-mono text-mono">
              {host()} {folder()}
            </span>
            <Show when={props.status?.branch}>
              {(branch) => (
                <>
                  <span aria-hidden="true">·</span>
                  <span class="shrink-0 font-mono text-mono text-accent">{branch()}</span>
                </>
              )}
            </Show>
            <Show when={ready(refs)}>
              <span class="shrink-0">{t("{count} branches", { count: branches().length })}</span>
            </Show>
            <Show when={ready(refs)?.fetched_at}>
              {(at) => (
                <>
                  <span aria-hidden="true">·</span>
                  <span class="shrink-0">
                    {t("fetched {when}", { when: relativeTime(new Date(at() * 1000)) })}
                  </span>
                </>
              )}
            </Show>
          </p>
        </div>
        <button
          type="button"
          onClick={() => remoteAction(props.path, "fetch")}
          class={secondaryButton}
        >
          {t("Fetch")}
        </button>
        <button
          type="button"
          onClick={() => props.onOpenGit({ kind: "changes" })}
          class={primaryButton}
        >
          {t("Open in Git")}
        </button>
      </header>
      <p class="flex shrink-0 items-center gap-2.5 bg-accent-soft px-5 py-2.5 text-row text-text">
        <Terminal size={14} class="shrink-0 text-accent" />
        <span class="min-w-0 flex-1">
          {t(
            "Git runs on the server: Orbit keeps no clone on this computer. Every action goes over SSH.",
          )}
        </span>
        <button
          type="button"
          onClick={() => openApps("git")}
          class="shrink-0 text-meta text-accent hover:underline"
        >
          {t("Git settings")}
        </button>
      </p>
      <div class="flex min-h-0 flex-1 gap-5 overflow-y-auto p-5">
        <section aria-label={t("Recent commits")} class="flex min-w-0 flex-1 flex-col gap-1">
          <div class="flex items-center gap-2 pb-1">
            <h2 class="text-row font-semibold text-text">{t("Recent commits")}</h2>
            <span class="font-mono text-mono text-muted">{ready(log)?.length ?? ""}</span>
            <button
              type="button"
              onClick={() => props.onOpenGit({ kind: "history" })}
              class="ml-auto text-meta text-accent hover:underline"
            >
              {t("View all")}
            </button>
          </div>
          <Show when={ready(log)} fallback={<SkeletonText label={t("Recent commits")} lines={6} />}>
            {(commits) => (
              <ul class="flex flex-col">
                <For each={commits().slice(0, RECENT_COMMITS)}>
                  {(commit) => (
                    <li>
                      <button
                        type="button"
                        onClick={() => props.onOpenGit({ kind: "history", commit: commit.id })}
                        class="flex h-9 w-full min-w-0 items-center gap-3 rounded-key px-2 text-left text-row hover:bg-hover"
                      >
                        <span class="size-1.5 shrink-0 rounded-full bg-accent" />
                        <span class="min-w-0 flex-1 truncate text-text">{commit.subject}</span>
                        <span title={commit.author} class="flex shrink-0">
                          <Avatar name={commit.author} size={20} />
                        </span>
                        <span class="w-14 shrink-0 font-mono text-mono text-muted">
                          {commit.short}
                        </span>
                        <span class="w-20 shrink-0 text-right font-mono text-mono text-muted">
                          {shortTime(new Date((commit.at ?? 0) * 1000))}
                        </span>
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            )}
          </Show>
        </section>
        <aside class="flex w-[300px] shrink-0 flex-col gap-3">
          <OverviewCard title={t("Remotes")}>
            <For
              each={ready(refs)?.remote_urls ?? []}
              fallback={<p class="text-meta text-muted">{t("No remote.")}</p>}
            >
              {(remote) => (
                <p class="flex items-start gap-2 font-mono text-mono">
                  <GitPullRequestArrow size={13} class="mt-0.5 shrink-0 text-kind-forge" />
                  <span class="shrink-0 text-muted">{remote.name}</span>
                  <span class="min-w-0 break-all text-text">{remote.url}</span>
                </p>
              )}
            </For>
            <For each={ready(refs)?.forge_repos ?? []}>
              {(repo) => (
                <p class="text-meta text-muted">
                  {t("Pull requests for {repo} show in the Forges inbox.", { repo })}
                </p>
              )}
            </For>
          </OverviewCard>
          <OverviewCard title={t("Branches")}>
            <For each={branches()}>
              {(branch) => (
                <p class="flex h-6 items-center gap-2 text-meta">
                  <GitBranch size={13} class="shrink-0 text-muted" />
                  <span class="min-w-0 flex-1 truncate font-mono text-mono text-text">
                    {branch.name}
                  </span>
                  <Show when={branch.ahead > 0}>
                    <span class="shrink-0 font-mono text-mono text-muted">↑{branch.ahead}</span>
                  </Show>
                  <Show when={branch.current}>
                    <span class="shrink-0 text-accent">{t("current")}</span>
                  </Show>
                </p>
              )}
            </For>
          </OverviewCard>
          <OverviewCard title={t("Working tree")}>
            <p class="text-meta text-muted">
              {files().length === 0
                ? t("Clean: nothing to commit.")
                : t("{changed} changed files, {staged} staged", {
                    changed: files().length,
                    staged: staged(),
                  })}
            </p>
            <button
              type="button"
              onClick={() => props.onOpenGit({ kind: "changes" })}
              class={`${secondaryButton} mt-1 w-fit`}
            >
              {t("Review in Git")}
            </button>
          </OverviewCard>
        </aside>
      </div>
    </div>
  );
}

function OverviewCard(props: { title: string; children: JSX.Element }): JSX.Element {
  return (
    <section aria-label={props.title} class={`${card} flex flex-col gap-1.5 p-3.5`}>
      <h2 class="pb-0.5 text-row font-semibold text-text">{props.title}</h2>
      {props.children}
    </section>
  );
}
