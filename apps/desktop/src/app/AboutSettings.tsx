import { createResource, For, type JSX, Match, Show, Switch } from "solid-js";
import { commands as ipc } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { SkeletonRows, Spinner } from "../ui/Feedback";
import { OrbitMark } from "../ui/OrbitMark";
import { ready } from "./blocks";
import { openExternal } from "./ForgeView";
import { checkForUpdates, installUpdate, type UpdateState, updateState } from "./updates";

const REPOSITORY = "https://github.com/pepito2t/orbit";

const LINKS = [
  { label: "Repository", url: REPOSITORY },
  { label: "Releases and changelog", url: `${REPOSITORY}/releases` },
  { label: "Report an issue", url: `${REPOSITORY}/issues/new` },
  { label: "License (AGPL-3.0)", url: `${REPOSITORY}/blob/main/LICENSE` },
] as const;

const button =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:text-text disabled:opacity-60";

export function AboutSettings(): JSX.Element {
  const [info] = createResource(() => ipc.appInfo());
  return (
    <section class="flex flex-col gap-5">
      <div class="flex items-center gap-3">
        <span class="rounded-xl border border-accent/30 bg-accent/12 p-1.5">
          <OrbitMark size={40} tone="accent" class="text-text" />
        </span>
        <div class="flex flex-col">
          <span class="text-base font-medium">Orbit</span>
          <Show when={ready(info)}>
            {(current) => (
              <span class="text-xs text-muted">
                {t("Version {version}", { version: current().version })}
              </span>
            )}
          </Show>
        </div>
      </div>

      <Show when={ready(info)}>
        {(current) => (
          <Show
            when={current().updates}
            fallback={<p class="text-xs text-muted">{t("This build doesn't look for updates.")}</p>}
          >
            <UpdateControls />
          </Show>
        )}
      </Show>

      <ul class="flex flex-col gap-1">
        <For each={LINKS}>
          {(link) => (
            <li>
              <button
                type="button"
                onClick={() => openExternal(link.url)}
                class="text-xs text-accent hover:underline"
              >
                {t(link.label)}
              </button>
            </li>
          )}
        </For>
      </ul>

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
    <div class="flex items-center gap-3">
      <Switch>
        <Match when={updateState().phase === "checking"}>
          <button type="button" disabled class={button}>
            <Spinner />
            {t("Checking for updates…")}
          </button>
        </Match>
        <Match when={inPhase("downloading")}>
          {(state) => (
            <p role="status" class="flex items-center gap-2 text-xs text-muted">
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
            <span role="status" class="text-xs text-muted">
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
    <div class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-muted">{t("Contributors")}</h3>
      <Switch>
        <Match when={people.loading}>
          <SkeletonRows rows={3} rowHeight={28} label={t("Contributors")} />
        </Match>
        <Match when={people.error}>
          <p class="flex items-center gap-2 text-xs text-muted">
            {t("Couldn't load the contributors.")}
            <button type="button" onClick={() => void refetch()} class={button}>
              {t("Retry")}
            </button>
          </p>
        </Match>
        <Match when={ready(people)}>
          {(list) => (
            <ul class="flex flex-wrap gap-x-4 gap-y-2">
              <For each={list()}>
                {(person) => (
                  <li>
                    <button
                      type="button"
                      onClick={() => openExternal(person.profile_url)}
                      class="flex items-center gap-2 text-xs hover:underline"
                    >
                      <Avatar name={person.login} src={person.avatar} size={20} />
                      {person.login}
                    </button>
                  </li>
                )}
              </For>
            </ul>
          )}
        </Match>
      </Switch>
    </div>
  );
}
