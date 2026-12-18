import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import ChevronRight from "lucide-solid/icons/chevron-right";
import FileText from "lucide-solid/icons/file-text";
import FolderGit2 from "lucide-solid/icons/folder-git-2";
import GitBranch from "lucide-solid/icons/git-branch";
import Sparkles from "lucide-solid/icons/sparkles";
import Users from "lucide-solid/icons/users";
import {
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { type AppInfo, commands as ipc } from "../bindings";
import { t } from "../i18n";
import { Avatar } from "../ui/Avatar";
import { Card } from "../ui/Card";
import { copyText } from "../ui/clipboard";
import { SkeletonRows, Spinner } from "../ui/Feedback";
import { listRow, secondaryButton } from "../ui/inputs";
import { OrbitMark } from "../ui/OrbitMark";
import { SectionHeader } from "../ui/SectionHeader";
import { ready } from "./blocks";
import { reportBug } from "./bug-report";
import { openExternal } from "./links";
import { showError } from "./state";
import { checkForUpdates, installUpdate, type UpdateState, updateState } from "./updates";

const REPOSITORY = "https://github.com/pepito2t/orbit";

const minor = (version: string) => version.split(".").slice(0, 2).join(".");

const links = (version: string) =>
  [
    {
      label: t("What's new in {version}", { version: minor(version) }),
      detail: t("changelog"),
      url: `${REPOSITORY}/releases`,
      icon: Sparkles,
    },
    {
      label: t("Licence"),
      detail: "AGPL-3.0",
      url: `${REPOSITORY}/blob/main/LICENSE`,
      icon: FileText,
    },
    {
      label: t("Repository"),
      detail: "github.com/pepito2t/orbit",
      url: REPOSITORY,
      icon: FolderGit2,
    },
    {
      label: t("Git client inspired by Fourchette"),
      detail: "github.com/dovatgabriel/fourchette",
      url: "https://github.com/dovatgabriel/fourchette",
      icon: GitBranch,
    },
  ] as const;

const button = `${secondaryButton} disabled:opacity-60`;

/** What a bug report needs to start with: the version and the system it runs on. */
const diagnostics = (info: AppInfo) =>
  [`Orbit ${info.version}`, info.os, info.arch, info.updates ? "release" : "dev"].join(" · ");

export function AboutSettings(): JSX.Element {
  const [info] = createResource(() => ipc.appInfo());
  return (
    <section
      aria-label={t("About")}
      class="grid grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] items-start gap-5"
    >
      <div class="flex flex-col gap-2.5">
        <Card class="flex items-center gap-4 px-4">
          <OrbitMark size={44} class="shrink-0 text-muted" />
          <div class="flex min-w-0 flex-1 flex-col items-start gap-1">
            <span class="text-title font-semibold">
              <Show when={ready(info)} fallback="Orbit">
                {(current) => `Orbit ${current().version}`}
              </Show>
            </span>
            <Show when={ready(info)}>
              {(current) => (
                <span class="text-meta text-muted">
                  {current().updates ? t("Release build") : t("Development build")} · {current().os}{" "}
                  {current().arch}
                </span>
              )}
            </Show>
            <UpdateStatus />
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

        <Card class="flex flex-col gap-1 px-4 text-row">
          <SectionHeader plain title={t("Resources")} class="mb-1" />
          <ul class="-mx-2 flex flex-col">
            <For each={links(ready(info)?.version ?? "")}>
              {(link) => (
                <li>
                  <button
                    type="button"
                    onClick={() => openExternal(link.url)}
                    class={`${listRow} h-9.5 px-2 text-text`}
                  >
                    <Dynamic
                      component={link.icon}
                      size={14}
                      class="text-muted"
                      aria-hidden="true"
                    />
                    <span class="flex-1 truncate">{link.label}</span>
                    <span class="truncate text-meta text-muted">{link.detail}</span>
                    <ArrowUpRight size={13} class="shrink-0 text-muted" aria-hidden="true" />
                  </button>
                </li>
              )}
            </For>
            <Contributors />
          </ul>
        </Card>
      </div>

      <div class="flex flex-col gap-2.5">
        <Show when={ready(info)}>{(current) => <Diagnostics info={current()} />}</Show>
        <p class="px-1 text-meta text-muted">
          {t(
            "Interface in Geist, icons by Lucide, logos by Simple Icons. Orbit is free software, AGPL-3.0.",
          )}
        </p>
        <Card class="flex flex-col items-start gap-2 px-4">
          <SectionHeader plain title={t("Need a hand?")} />
          <p class="text-row text-muted">
            {t(
              "Send the diagnostics with the report. Nothing leaves this computer until you send it.",
            )}
          </p>
          <button type="button" class={button} onClick={() => void reportBug()}>
            {t("Report a bug")}
          </button>
          <p class="mt-1 text-row text-muted">
            {t(
              "Orbit keeps a week of logs on this computer. They can name your accounts and files: read them before sharing.",
            )}
          </p>
          <button
            type="button"
            class={button}
            onClick={() =>
              void ipc
                .openLogFolder()
                .catch((failure: unknown) =>
                  showError(failure, t("Couldn't open the logs folder.")),
                )
            }
          >
            {t("Open the logs folder")}
          </button>
        </Card>
      </div>
    </section>
  );
}

function Diagnostics(props: { info: AppInfo }): JSX.Element {
  const [copied, setCopied] = createSignal<"idle" | "done" | "failed">("idle");
  return (
    <Card class="flex flex-col gap-2 px-4" aria-label={t("Diagnostics")}>
      <SectionHeader plain title={t("Diagnostics")} />
      <div class="flex items-center gap-3">
        <span class="min-w-0 flex-1 truncate font-mono text-mono text-text">
          {diagnostics(props.info)}
        </span>
        <button
          type="button"
          class="shrink-0 rounded-key px-1 text-meta text-muted hover:text-text"
          onClick={() =>
            void copyText(diagnostics(props.info)).then((done) =>
              setCopied(done ? "done" : "failed"),
            )
          }
        >
          {copied() === "done"
            ? t("Copied")
            : copied() === "failed"
              ? t("Couldn't copy")
              : t("Copy")}
        </button>
      </div>
    </Card>
  );
}

/** A pill under the version once a check has answered. */
function UpdateStatus(): JSX.Element {
  return (
    <Switch>
      <Match when={updateState().phase === "upToDate"}>
        <span
          role="status"
          class="inline-flex h-5 items-center gap-1.5 rounded-full bg-success-soft px-2 text-meta text-success"
        >
          <span aria-hidden="true" class="size-1.5 rounded-full bg-success" />
          {t("Up to date")}
        </span>
      </Match>
      <Match when={inPhase("available")}>
        {(state) => (
          <span class="inline-flex h-5 items-center gap-1.5 rounded-full bg-accent-soft px-2 text-meta text-accent">
            <span aria-hidden="true" class="size-1.5 rounded-full bg-accent" />
            {t("Orbit {version} is available", { version: state().version })}
          </span>
        )}
      </Match>
    </Switch>
  );
}

function inPhase<P extends UpdateState["phase"]>(
  phase: P,
): Extract<UpdateState, { phase: P }> | undefined {
  const state = updateState();
  return state.phase === phase ? (state as Extract<UpdateState, { phase: P }>) : undefined;
}

function UpdateControls(): JSX.Element {
  onMount(() => {
    if (updateState().phase === "idle") void checkForUpdates({ quiet: true });
  });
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
            aria-label={t("Check for updates")}
            title={t("Check for updates")}
            class={button}
          >
            {t("Check")}
          </button>
        </Match>
      </Switch>
    </div>
  );
}

/** A Resources row that unfolds the people who built Orbit, fetched on first open. */
function Contributors(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [people, { refetch }] = createResource(open, () => ipc.contributors());
  return (
    <li>
      <button
        type="button"
        aria-expanded={open()}
        onClick={() => setOpen(!open())}
        class={`${listRow} h-9.5 px-2 text-text`}
      >
        <Users size={14} class="text-muted" aria-hidden="true" />
        <span class="flex-1 truncate">{t("Contributors")}</span>
        <ChevronRight
          size={13}
          aria-hidden="true"
          class="shrink-0 text-muted transition-transform duration-[var(--dur)]"
          classList={{ "rotate-90": open() }}
        />
      </button>
      <Show when={open()}>
        <div class="pb-1 pl-8">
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
                <ul aria-label={t("Contributors")} class="flex flex-col gap-0.5">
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
        </div>
      </Show>
    </li>
  );
}
