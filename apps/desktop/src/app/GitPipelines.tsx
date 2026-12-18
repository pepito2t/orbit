import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import CircleMinus from "lucide-solid/icons/circle-minus";
import CirclePlay from "lucide-solid/icons/circle-play";
import CircleSlash from "lucide-solid/icons/circle-slash";
import CircleX from "lucide-solid/icons/circle-x";
import ExternalLink from "lucide-solid/icons/external-link";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import { createEffect, createResource, createSignal, type JSX, on, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  commands,
  type JobView_Serialize as JobView,
  type PipelineView_Serialize as PipelineView,
  type RunStatusView,
} from "../bindings";
import { t } from "../i18n";
import { ErrorState, SkeletonText } from "../ui/Feedback";
import { iconButton } from "../ui/inputs";
import { List } from "../ui/List";
import { loadState, ready } from "./blocks";
import { errorMessage } from "./errors";
import { openExternal } from "./links";
import { clock, relativeTime } from "./time-groups";

const PIPELINES_LABEL = "Pipelines";
const JOBS_LABEL = "Jobs";

const STATUS: Record<RunStatusView, { label: string; tone: string; icon: typeof CircleCheck }> = {
  success: { label: "Passed", tone: "text-diff-added", icon: CircleCheck },
  failed: { label: "Failed", tone: "text-danger", icon: CircleX },
  running: { label: "Running", tone: "text-accent", icon: LoaderCircle },
  pending: { label: "Pending", tone: "text-kind-mail", icon: CircleDashed },
  canceled: { label: "Canceled", tone: "text-muted", icon: CircleSlash },
  skipped: { label: "Skipped", tone: "text-muted", icon: CircleMinus },
  manual: { label: "Manual", tone: "text-muted", icon: CirclePlay },
};

export function StatusIcon(props: { status: RunStatusView }): JSX.Element {
  const status = () => STATUS[props.status];
  return (
    <span
      role="img"
      aria-label={t(status().label)}
      title={t(status().label)}
      class={`flex shrink-0 ${status().tone}`}
    >
      <Dynamic
        component={status().icon}
        size={14}
        class={props.status === "running" ? "animate-spin motion-reduce:animate-none" : ""}
      />
    </span>
  );
}

/** `1h 2m`, `3m 5s`, `12s`. */
export function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${whole % 60}s`;
  return `${whole}s`;
}

/** From its start until it finished, or until now while it runs. */
function duration(start: number | null, end: number | null): string | null {
  if (start === null) return null;
  return formatDuration((end ?? clock().getTime() / 1000) - start);
}

function pipelineTitle(pipeline: PipelineView): string {
  return (
    pipeline.title ??
    pipeline.workflow ??
    t("Pipeline #{number}", { number: pipeline.number ?? "" })
  );
}

function PipelineRow(props: { pipeline: PipelineView }): JSX.Element {
  const pipeline = () => props.pipeline;
  const details = () =>
    [
      `#${pipeline().number}`,
      pipeline().title ? pipeline().workflow : null,
      pipeline().branch || null,
      pipeline().sha.slice(0, 8),
      pipeline().actor ?? pipeline().event?.replaceAll("_", " "),
      relativeTime(new Date((pipeline().created_at ?? 0) * 1000)),
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <div class="flex w-full min-w-0 items-center gap-2">
      <StatusIcon status={pipeline().status} />
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="truncate text-sm">{pipelineTitle(pipeline())}</span>
        <span class="truncate text-xs text-muted">{details()}</span>
      </div>
      <span class="shrink-0 text-xs text-muted tabular-nums">
        {duration(pipeline().created_at, pipeline().finished_at)}
      </span>
    </div>
  );
}

export function JobRow(props: { job: JobView }): JSX.Element {
  return (
    <div class="flex w-full min-w-0 items-center gap-2 text-sm">
      <StatusIcon status={props.job.status} />
      <span class="truncate">{props.job.name}</span>
      <Show when={props.job.stage}>
        {(stage) => <span class="shrink-0 text-xs text-muted">{stage()}</span>}
      </Show>
      <span class="ml-auto shrink-0 text-xs text-muted tabular-nums">
        {duration(props.job.started_at, props.job.finished_at)}
      </span>
    </div>
  );
}

function JobLog(props: { path: string; job: JobView }): JSX.Element {
  const [log, { refetch }] = createResource(
    () => ({ repo: props.path, id: props.job.id }),
    ({ repo, id }) => commands.forgeJobLog(repo, id),
  );
  let pre: HTMLPreElement | undefined;
  createEffect(
    on(
      () => ready(log),
      () => {
        if (pre) pre.scrollTop = pre.scrollHeight;
      },
    ),
  );
  return (
    <section
      aria-label={t("Log of {name}", { name: props.job.name })}
      class="flex min-h-0 flex-1 flex-col"
    >
      <header class="flex items-center gap-2 border-y border-border px-3 py-1.5 text-xs">
        <span class="truncate font-medium">{props.job.name}</span>
        <span class="text-muted">{t("Last 400 lines")}</span>
        <span class="ml-auto flex gap-1">
          <button
            type="button"
            aria-label={t("Reload the log")}
            title={t("Reload the log")}
            onClick={() => void refetch()}
            class={`${iconButton} size-6`}
          >
            <RefreshCw size={13} />
          </button>
          <Show when={props.job.url}>
            {(url) => (
              <button
                type="button"
                aria-label={t("Open the job on the web")}
                title={t("Open the job on the web")}
                onClick={() => openExternal(url())}
                class={`${iconButton} size-6`}
              >
                <ExternalLink size={13} />
              </button>
            )}
          </Show>
        </span>
      </header>
      <Show
        when={!log.error}
        fallback={
          <ErrorState
            message={errorMessage(log.error, t("Couldn't load the log."))}
            onRetry={() => void refetch()}
          />
        }
      >
        <Show when={log.state !== "pending"} fallback={<SkeletonText label={t("Log")} />}>
          <pre
            ref={pre}
            class="min-h-0 flex-1 overflow-auto bg-elev-1 px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all select-text"
          >
            {ready(log) || t("The log is empty.")}
          </pre>
        </Show>
      </Show>
    </section>
  );
}

/** The repo's CI/CD: recent pipelines, the selected one's jobs, and a job's log. */
export function GitPipelines(props: { path: string }): JSX.Element {
  const [list, { refetch }] = createResource(
    () => props.path,
    (repo) => commands.forgePipelines(repo),
  );
  const pipelines = () => ready(list)?.pipelines ?? [];
  const [index, setIndex] = createSignal(0);
  const pipeline = () => pipelines()[Math.min(index(), Math.max(0, pipelines().length - 1))];

  const [jobs, { refetch: refetchJobs }] = createResource(
    () => {
      const shown = pipeline();
      return shown ? { repo: props.path, id: shown.id } : false;
    },
    ({ repo, id }) => commands.forgePipelineJobs(repo, id),
  );
  const [jobIndex, setJobIndex] = createSignal(-1);
  createEffect(on(pipeline, () => setJobIndex(-1)));
  const job = () => ready(jobs)?.[jobIndex()];

  return (
    <div class="relative flex min-h-0 flex-1">
      <section class="flex min-w-0 flex-1 flex-col border-r border-border">
        <header class="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
          <span class="truncate font-medium">{ready(list)?.project ?? t(PIPELINES_LABEL)}</span>
          <button
            type="button"
            aria-label={t("Refresh the pipelines")}
            title={t("Refresh the pipelines")}
            onClick={() => void refetch()}
            class={`${iconButton} ml-auto size-6`}
          >
            <RefreshCw size={13} />
          </button>
        </header>
        <div class="min-h-0 flex-1">
          <List
            items={pipelines()}
            {...loadState(list, refetch)}
            label={t(PIPELINES_LABEL)}
            rowHeight={44}
            selectedIndex={index()}
            onSelect={setIndex}
            onOpen={() =>
              document
                .querySelector<HTMLElement>(`[role="listbox"][aria-label="${t(JOBS_LABEL)}"]`)
                ?.focus()
            }
            empty={
              <p tabIndex={-1} data-autofocus class="p-4 text-sm text-muted outline-none">
                {t("No pipelines yet.")}
              </p>
            }
            renderRow={(entry) => <PipelineRow pipeline={entry} />}
          />
        </div>
      </section>
      <section class="flex min-w-0 flex-1 flex-col">
        <Show when={pipeline()}>
          {(shown) => (
            <header class="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
              <StatusIcon status={shown().status} />
              <span class="truncate font-medium">{pipelineTitle(shown())}</span>
              <button
                type="button"
                aria-label={t("Open the pipeline on the web")}
                title={t("Open the pipeline on the web")}
                onClick={() => openExternal(shown().url)}
                class={`${iconButton} ml-auto size-6`}
              >
                <ExternalLink size={13} />
              </button>
            </header>
          )}
        </Show>
        <div class="min-h-0 flex-1" classList={{ "max-h-[40%]": job() !== undefined }}>
          <List
            items={ready(jobs) ?? []}
            {...loadState(jobs, refetchJobs)}
            label={t(JOBS_LABEL)}
            selectedIndex={jobIndex()}
            onSelect={setJobIndex}
            empty={<p class="p-4 text-sm text-muted">{t("No jobs.")}</p>}
            renderRow={(entry) => <JobRow job={entry} />}
          />
        </div>
        <Show when={job()} keyed>
          {(shown) => <JobLog path={props.path} job={shown} />}
        </Show>
      </section>
    </div>
  );
}
