import Archive from "lucide-solid/icons/archive";
import FileDiff from "lucide-solid/icons/file-diff";
import GitBranch from "lucide-solid/icons/git-branch";
import History from "lucide-solid/icons/git-commit-vertical";
import Tag from "lucide-solid/icons/tag";
import { createMemo, createResource, type JSX, Match, Show, Switch } from "solid-js";
import { type BranchView, commands, type StashView, type TagView } from "../bindings";
import { t } from "../i18n";
import { List } from "../ui/List";
import { ready } from "./blocks";
import {
  branchActions,
  type GitPlace,
  gitPlace,
  gitRepo,
  gitVersion,
  setGitPlace,
  showActions,
  stashActions,
  tagActions,
} from "./git";
import { focusPaneElement } from "./state";

/** The sidebar list's label: `b` in the Repos module focuses it. */
export const GIT_SIDEBAR_LABEL = "Branches, tags and stashes";

type Entry = { key: string; section: string } & (
  | { kind: "changes" }
  | { kind: "history" }
  | { kind: "branch"; branch: BranchView; label: string }
  | { kind: "tag"; tag: TagView }
  | { kind: "stash"; stash: StashView }
);

const placeKey = (place: GitPlace): string =>
  place.kind === "changes"
    ? "changes"
    : place.kind === "stash"
      ? `stash:${place.index}`
      : (place.ref ?? "history");

function placeOf(entry: Entry): GitPlace {
  switch (entry.kind) {
    case "changes":
      return { kind: "changes" };
    case "history":
      return { kind: "history" };
    case "branch":
      return { kind: "history", commit: entry.branch.commit, ref: entry.key };
    case "tag":
      return { kind: "history", commit: entry.tag.commit, ref: entry.key };
    case "stash":
      return { kind: "stash", index: entry.stash.index, message: entry.stash.message };
  }
}

/** The active repo's sections: changes, history, branches, remotes, tags and stashes. */
export function GitSidebar(): JSX.Element {
  const [refs] = createResource(
    () => (gitRepo() ? { repo: gitRepo() as string, version: gitVersion() } : false),
    ({ repo }) => commands.gitRefs(repo),
  );
  const current = () =>
    ready(refs)?.branches.find((branch) => branch.current && !branch.remote)?.name ?? null;

  const entries = createMemo<Entry[]>(() => {
    const path = gitRepo();
    const loaded = ready(refs);
    if (!path) return [];
    const name = path.split(/[\\/]/).pop() ?? path;
    const list: Entry[] = [
      { key: "changes", section: name, kind: "changes" },
      { key: "history", section: name, kind: "history" },
    ];
    if (!loaded) return list;
    for (const branch of loaded.branches.filter((entry) => !entry.remote)) {
      list.push({
        key: `branch:${branch.name}`,
        section: t("Branches"),
        kind: "branch",
        branch,
        label: branch.name,
      });
    }
    for (const remote of loaded.remotes) {
      const prefix = `${remote}/`;
      for (const branch of loaded.branches.filter(
        (entry) => entry.remote && entry.name.startsWith(prefix),
      )) {
        list.push({
          key: `remote:${branch.name}`,
          section: t("Remote {name}", { name: remote }),
          kind: "branch",
          branch,
          label: branch.name.slice(prefix.length),
        });
      }
    }
    for (const tag of loaded.tags) {
      list.push({ key: `tag:${tag.name}`, section: t("Tags"), kind: "tag", tag });
    }
    for (const stash of loaded.stashes) {
      list.push({ key: `stash:${stash.index}`, section: t("Stashes"), kind: "stash", stash });
    }
    return list;
  });
  const selected = () => {
    const place = gitPlace();
    const at = entries().findIndex((entry) => entry.key === placeKey(place));
    // A renamed or deleted branch: still in the history.
    return at >= 0 ? at : place.kind === "history" ? 1 : 0;
  };

  const open = (index: number) => {
    const entry = entries()[index];
    const path = gitRepo();
    if (!entry || !path) return;
    if (entry.kind === "branch")
      showActions(entry.branch.name, branchActions(path, entry.branch, current()));
    else if (entry.kind === "tag")
      showActions(entry.tag.name, tagActions(path, entry.tag, current()));
    else if (entry.kind === "stash")
      showActions(entry.stash.message, stashActions(path, entry.stash));
    else focusPaneElement();
  };

  return (
    <Show
      when={gitRepo()}
      fallback={<p class="px-2 text-xs text-muted">{t("Add a Git repo to manage it here.")}</p>}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: `a` bubbles up from the list inside */}
      <div
        class="-mx-2 min-h-0 flex-1"
        onKeyDown={(event) => {
          if (event.key !== "a" || event.metaKey || event.ctrlKey || event.altKey) return;
          event.preventDefault();
          open(selected());
        }}
      >
        <List
          items={entries()}
          label={t(GIT_SIDEBAR_LABEL)}
          rowHeight={28}
          selectedIndex={selected()}
          onSelect={(index) => {
            const entry = entries()[index];
            if (entry) setGitPlace(placeOf(entry));
          }}
          onOpen={open}
          sectionOf={(entry) => entry.section}
          renderRow={(entry) => <SidebarRow entry={entry} />}
        />
      </div>
    </Show>
  );
}

function SidebarRow(props: { entry: Entry }): JSX.Element {
  const icon = "shrink-0 text-muted";
  return (
    <div class="flex w-full min-w-0 items-center gap-2 text-sm">
      <Switch>
        <Match when={props.entry.kind === "changes"}>
          <FileDiff size={14} class={icon} />
          <span class="truncate">{t("Changes")}</span>
        </Match>
        <Match when={props.entry.kind === "history"}>
          <History size={14} class={icon} />
          <span class="truncate">{t("History")}</span>
        </Match>
        <Match when={props.entry.kind === "branch" && props.entry}>
          {(entry) => (
            <>
              <GitBranch size={14} class={icon} />
              <span class="truncate" classList={{ "font-semibold": entry().branch.current }}>
                {entry().label}
              </span>
              <Show when={entry().branch.current}>
                <span
                  role="img"
                  aria-label={t("Current branch")}
                  title={t("Current branch")}
                  class="ml-auto size-1.5 shrink-0 rounded-full bg-accent"
                />
              </Show>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "tag" && props.entry}>
          {(entry) => (
            <>
              <Tag size={14} class={icon} />
              <span class="truncate" title={entry().tag.message}>
                {entry().tag.name}
              </span>
            </>
          )}
        </Match>
        <Match when={props.entry.kind === "stash" && props.entry}>
          {(entry) => (
            <>
              <Archive size={14} class={icon} />
              <span class="truncate" title={entry().stash.message}>
                {entry().stash.message}
              </span>
            </>
          )}
        </Match>
      </Switch>
    </div>
  );
}
