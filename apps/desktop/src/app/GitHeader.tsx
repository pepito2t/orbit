import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import Ellipsis from "lucide-solid/icons/ellipsis";
import PanelLeftOpen from "lucide-solid/icons/panel-left-open";
import { type JSX, Show } from "solid-js";
import { commands, type RemoteAction, type StatusView } from "../bindings";
import { t } from "../i18n";
import { Spinner } from "../ui/Feedback";
import { iconButton, menuContent, menuItem } from "../ui/inputs";
import { GIT_SIDEBAR_LABEL } from "./GitSidebar";
import { gitBusy, runGit, stashAll } from "./git";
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

/** The repo's remote actions behind `···`, with what is waiting either way. */
export function RepoMenu(props: { path: string; status?: StatusView }): JSX.Element {
  const ahead = () => props.status?.ahead ?? 0;
  const behind = () => props.status?.behind ?? 0;
  return (
    <span class="flex shrink-0 items-center gap-1.5 text-meta text-muted">
      <Show when={gitBusy()}>
        {(label) => (
          <span class="flex items-center gap-1">
            <Spinner size={12} /> {label()}…
          </span>
        )}
      </Show>
      <DropdownMenu>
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
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </span>
  );
}
