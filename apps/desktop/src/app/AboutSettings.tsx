import Bug from "lucide-solid/icons/bug";
import ExternalLink from "lucide-solid/icons/external-link";
import FileText from "lucide-solid/icons/file-text";
import FolderGit2 from "lucide-solid/icons/folder-git-2";
import Sparkles from "lucide-solid/icons/sparkles";
import { createResource, For, type JSX, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { commands as ipc } from "../bindings";
import { t } from "../i18n";
import { appIcon } from "../theme/appearance";
import { Avatar } from "../ui/Avatar";
import { Card } from "../ui/Card";
import { SkeletonRows, Spinner } from "../ui/Feedback";
import { listRow, secondaryButton } from "../ui/inputs";
import { SectionHeader } from "../ui/SectionHeader";
import { APP_ICON_IMAGES } from "./AppearanceSettings";
import { ready } from "./blocks";
import { reportBug } from "./bug-report";
import { openExternal } from "./links";
import { checkForUpdates, installUpdate, type UpdateState, updateState } from "./updates";

const REPOSITORY = "https://github.com/pepito2t/orbit";

const LINKS = [
  { label: "Repository", open: () => openExternal(REPOSITORY), icon: FolderGit2 },
  {
    label: "Releases and changelog",
    open: () => openExternal(`${REPOSITORY}/releases`),
    icon: Sparkles,
  },
  { label: "Report a bug", open: reportBug, icon: Bug },
  {
    label: "License (AGPL-3.0)",
    open: () => openExternal(`${REPOSITORY}/blob/main/LICENSE`),
    icon: FileText,
  },
] as const;

const button = `${secondaryButton} disabled:opacity-60`;

export function AboutSettings(): JSX.Element {
  const [info] = createResource(() => ipc.appInfo());
  return (
    <section
      aria-label={t("About")}
      class="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] items-start gap-5"
    >
      <div class="flex flex-col gap-4">
        <Card class="flex items-center gap-4 p-4">
          <img src={APP_ICON_IMAGES[appIcon()]} alt="" class="size-13" />
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="text-title font-semibold">Orbit</span>
            <Show when={ready(info)}>
              {(current) => (
                <span class="font-mono text-mono text-muted">
                  {t("Version {version}", { version: current().version })}
                </span>
              )}
            </Show>
          </div>
          <Show when={ready(info)}>
            {(current) => (
              <Show
                when={current().updates}
                fallback={
                  <p class="text-meta text-muted">{t("This build doesn't look for updates.")}</p>
                }
              >
                <UpdateControls />
              </Show>
            )}
          </Show>
        </Card>

        <Card class="flex flex-col gap-1.5 text-row">
          <SectionHeader title={t("Resources")} class="mb-1" />
          <ul class="flex flex-col">
            <For each={LINKS}>
              {(link) => (
                <li>
                  <button
                    type="button"
                    onClick={() => void link.open()}
                    class={`${listRow} h-8 px-2 text-text`}
                  >
                    <Dynamic
                      component={link.icon}
                      size={14}
                      class="text-muted"
                      aria-hidden="true"
                    />
                    <span class="flex-1 truncate">{t(link.label)}</span>
                    <ExternalLink size={13} class="text-faint" aria-hidden="true" />
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Card>
      </div>

      <Contributors />
    </section>
  );
}

function inPhase<P extends UpdateState["phase"]>(
  phase: P,
): Extract<UpdateState, { phase: P }> | undefined {
  const state = updateState();
  return state.phase === phase ? (state as Extract<UpdateState, { phase: P }>) : undefined;
}

function UpdateControls(): JSX.Element {
  return (
    <div class="flex flex-col items-end gap-1">
      <Switch>
        <Match when={updateState().phase === "checking"}>
          <button type="button" disabled class={button}>
            <Spinner />
            {t("Checking for updates…")}
          </button>
        </Match>
        <Match when={inPhase("downloading")}>
          {(state) => (
            <p role="status" class="flex items-center gap-2 text-meta text-muted">
              <Spinner />
              {t("Downloading Orbit {version}…", { version: state().version })}
              <Show when={state().percent ?? undefined}>
                {(percent) => <span class="tabular-nums">{percent()}%</span>}
              </Show>
            </p>
          )}
        </Match>
        <Match when={inPhase("available")}>
          {(state) => (
            <button type="button" onClick={() => void installUpdate()} class={button}>
              {t("Update to {version}", { version: state().version })}
            </button>
          )}
        </Match>
        <Match when={true}>
          <button
            type="button"
            onClick={() => void checkForUpdates({ quiet: false })}
            class={button}
          >
            {t("Check for updates")}
          </button>
          <Show when={updateState().phase === "upToDate"}>
            <span role="status" class="text-meta text-success">
              {t("Orbit is up to date.")}
            </span>
          </Show>
        </Match>
      </Switch>
    </div>
  );
}

function Contributors(): JSX.Element {
  const [people, { refetch }] = createResource(() => ipc.contributors());
  return (
    <Card class="flex flex-col gap-3 text-row">
      <SectionHeader title={t("Contributors")} tint="person" />
      <Switch>
        <Match when={people.loading}>
          <SkeletonRows rows={3} rowHeight={28} label={t("Contributors")} />
        </Match>
        <Match when={people.error}>
          <p class="flex items-center gap-2 text-meta text-muted">
            {t("Couldn't load the contributors.")}
            <button type="button" onClick={() => void refetch()} class={button}>
              {t("Retry")}
            </button>
          </p>
        </Match>
        <Match when={ready(people)}>
          {(list) => (
            <ul class="flex flex-col gap-0.5">
              <For each={list()}>
                {(person) => (
                  <li>
                    <button
                      type="button"
                      onClick={() => openExternal(person.profile_url)}
                      class={`${listRow} h-8 px-2 text-text`}
                    >
                      <Avatar name={person.login} src={person.avatar} size={22} />
                      {person.login}
                    </button>
                  </li>
                )}
              </For>
            </ul>
          )}
        </Match>
      </Switch>
    </Card>
  );
}
