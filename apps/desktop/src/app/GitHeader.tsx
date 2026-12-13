import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Ellipsis from "lucide-solid/icons/ellipsis";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { type BranchView, commands, type RemoteAction, type StatusView } from "../bindings";
import { t } from "../i18n";
import { Spinner } from "../ui/Feedback";
import { iconButton, menuContent, menuItem } from "../ui/inputs";
import { ready } from "./blocks";
import { GIT_SIDEBAR_LABEL } from "./GitSidebar";
import {
  branchActions,
  type GitAction,
  type GitPlace,
  gitBusy,
  gitVersion,
  runGit,
  setGitPlace,
  showActions,
  stashActions,
  stashAll,
  tagActions,
} from "./git";
import { setSidebarOpen, sidebarOpen } from "./state";

/** Fetch, pull or push the repo, with a toast once done. */
export function remoteAction(path: string, action: RemoteAction): void {
  const label = { fetch: t("Fetch"), pull: t("Pull"), push: t("Push") }[action];
  void runGit(label, () => commands.gitRemote(path, action), t("{label} done", { label }));
}

export function focusGitSidebar(): void {
  setSidebarOpen(true);
  queueMicrotask(() =>
    document.querySelector<HTMLElement>(`[aria-label="${t(GIT_SIDEBAR_LABEL)}"]`)?.focus(),
  );
}

/** Brings the hidden sidebar back; nothing while it shows. */
export function SidebarButton(): JSX.Element {
  return (
    <Show when={!sidebarOpen()}>
      <button
        type="button"
        aria-label={t("Show the sidebar")}
        title={t("Show the sidebar")}
        onClick={focusGitSidebar}
        class={`${iconButton} size-6 shrink-0`}
      >
        <PanelLeftOpen size={13} />
      </button>
    </Show>
  );
}

/** A column's header row: 44 px, a bottom rule, its title on the left. */
export function PaneHeader(props: { children: JSX.Element; class?: string }): JSX.Element {
  return (
    <header
      class={`flex h-11 shrink-0 items-center gap-2 border-b border-border px-3.5 ${props.class ?? ""}`}
    >
      {props.children}
    </header>
  );
}

/** A ref picked in the repo menu: where it points, then what can be done with it. */
function showRef(title: string, place: GitPlace, actions: GitAction[]): void {
  const all = [{ label: t("Show in the history"), run: () => setGitPlace(place) }, ...actions];
  // Once the menu has closed and given the focus back: a dialog opened before it would close too.
  setTimeout(() => showActions(title, all));
}

const subTrigger = `${menuItem} justify-between data-[expanded]:bg-hover`;

/** The repo's remote actions behind `···`, with what is waiting either way, then its secondary
 * views: its forge items and CI/CD, remote branches, tags and stashes. */
export function RepoMenu(props: { path: string; status?: StatusView }): JSX.Element {
  const ahead = () => props.status?.ahead ?? 0;
  const behind = () => props.status?.behind ?? 0;
  // Loaded once the menu opens: over SSH each load is a round trip to the server.
  const [open, setOpen] = createSignal(false);
  const [refs] = createResource(
    () => open() && { repo: props.path, version: gitVersion() },
    ({ repo }) => commands.gitRefs(repo),
  );
  const current = () => props.status?.branch ?? null;
  const remoteBranches = (): BranchView[] =>
    (ready(refs)?.branches ?? []).filter((branch) => branch.remote);
  return (
    <span class="flex shrink-0 items-center gap-1.5 text-meta text-muted">
      <Show when={gitBusy()}>
        {(label) => (
          <span class="flex items-center gap-1">
            <Spinner size={12} /> {label()}…
          </span>
        )}
      </Show>
      <DropdownMenu onOpenChange={setOpen}>
        <DropdownMenu.Trigger
          aria-label={t("Repo actions")}
          title={t("Repo actions")}
          class={`${iconButton} size-6`}
        >
          <Ellipsis size={14} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class={menuContent}>
            <DropdownMenu.Item class={menuItem} onSelect={() => remoteAction(props.path, "fetch")}>
              {t("Fetch")}
            </DropdownMenu.Item>
            <DropdownMenu.Item class={menuItem} onSelect={() => remoteAction(props.path, "pull")}>
              {behind() > 0 ? t("Pull ({count} behind)", { count: behind() }) : t("Pull")}
            </DropdownMenu.Item>
            <DropdownMenu.Item class={menuItem} onSelect={() => remoteAction(props.path, "push")}>
              {ahead() > 0 ? t("Push ({count} ahead)", { count: ahead() }) : t("Push")}
            </DropdownMenu.Item>
            <DropdownMenu.Item class={menuItem} onSelect={() => stashAll(props.path)}>
              {t("Stash all changes…")}
            </DropdownMenu.Item>
            <Show when={(ready(refs)?.forge_repos ?? []).length > 0}>
              <DropdownMenu.Separator class="my-1 border-border" />
              <DropdownMenu.Item
                class={menuItem}
                onSelect={() => setGitPlace({ kind: "inbox", repos: ready(refs)?.forge_repos })}
              >
                {t("Pull requests & issues")}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                class={menuItem}
                onSelect={() => setGitPlace({ kind: "pipelines" })}
              >
                {t("CI/CD")}
              </DropdownMenu.Item>
            </Show>
            <Show when={ready(refs)}>
              {(loaded) => (
                <>
                  <DropdownMenu.Separator class="my-1 border-border" />
                  <RefMenu label={t("Remote branches")} items={remoteBranches()}>
                    {(branch) => (
                      <DropdownMenu.Item
                        class={menuItem}
                        onSelect={() =>
                          showRef(
                            branch.name,
                            { kind: "history", commit: branch.commit },
                            branchActions(props.path, branch, current(), loaded().remotes),
                          )
                        }
                      >
                        <span class="truncate font-mono text-mono">{branch.name}</span>
                      </DropdownMenu.Item>
                    )}
                  </RefMenu>
                  <RefMenu label={t("Tags")} items={loaded().tags}>
                    {(tag) => (
                      <DropdownMenu.Item
                        class={menuItem}
                        onSelect={() =>
                          showRef(
                            tag.name,
                            { kind: "history", commit: tag.commit },
                            tagActions(props.path, tag, current()),
                          )
                        }
                      >
                        <span class="truncate">{tag.name}</span>
                      </DropdownMenu.Item>
                    )}
                  </RefMenu>
                  <RefMenu label={t("Stashes")} items={loaded().stashes}>
                    {(stash) => (
                      <DropdownMenu.Item
                        class={menuItem}
                        onSelect={() =>
                          showRef(
                            stash.message,
                            {
                              kind: "stash",
                              index: stash.index,
                              commit: stash.commit,
                              message: stash.message,
                            },
                            stashActions(props.path, stash),
                          )
                        }
                      >
                        <span class="truncate">{stash.message}</span>
                      </DropdownMenu.Item>
                    )}
                  </RefMenu>
                </>
              )}
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </span>
  );
}

/** A submenu of refs, left out while there are none. */
function RefMenu<T>(props: {
  label: string;
  items: readonly T[];
  children: (item: T) => JSX.Element;
}): JSX.Element {
  return (
    <Show when={props.items.length > 0}>
      <DropdownMenu.Sub>
        <DropdownMenu.SubTrigger class={subTrigger}>
          {props.label}
          <ChevronRight size={12} class="text-muted" />
        </DropdownMenu.SubTrigger>
        <DropdownMenu.Portal>
          <DropdownMenu.SubContent class={`${menuContent} max-h-80 max-w-72 overflow-y-auto`}>
            <For each={props.items}>{(item) => props.children(item)}</For>
          </DropdownMenu.SubContent>
        </DropdownMenu.Portal>
      </DropdownMenu.Sub>
    </Show>
  );
}
