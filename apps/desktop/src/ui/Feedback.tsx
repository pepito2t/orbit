import CircleX from "lucide-solid/icons/circle-x";
import { For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import { scaledPixels } from "../theme/appearance";
import { secondaryButton } from "./inputs";
import { OrbitMark } from "./OrbitMark";
import { OrbitRing, type Tint } from "./OrbitRing";

/** Work in progress: Orbit's mark turning, in the text colour; announced once by its label. */
export function Spinner(props: { size?: number; label?: string }): JSX.Element {
  return <OrbitMark size={props.size ?? 14} spin label={props.label} class="shrink-0" />;
}

/** Full-area loading: the mark in colour, turning, with an optional line under it. */
export function OrbitLoader(props: { label: string; size?: number }): JSX.Element {
  return (
    <div
      role="status"
      class="flex h-full w-full flex-col items-center justify-center gap-3 text-muted"
    >
      <OrbitMark size={props.size ?? 44} spin class="text-text" />
      <span class="text-xs">{props.label}</span>
    </div>
  );
}

/** Grey bars in the shape of list rows, while a list loads for the first time. */
export function SkeletonRows(props: {
  rows?: number;
  rowHeight?: number;
  label: string;
}): JSX.Element {
  const widths = ["w-3/5", "w-2/5", "w-4/5", "w-1/2", "w-2/3", "w-3/4"];
  return (
    <div
      role="status"
      aria-label={t("Loading {label}", { label: props.label })}
      class="flex flex-col px-3 py-1"
    >
      <For each={Array.from({ length: props.rows ?? 8 }, (_, index) => index)}>
        {(index) => (
          <div
            class="flex items-center gap-2.5"
            style={{ height: `${scaledPixels(props.rowHeight ?? 32)}px` }}
          >
            <span class="size-3.5 shrink-0 animate-pulse rounded-dot bg-hover motion-reduce:animate-none" />
            <span
              class={`h-3 animate-pulse rounded-dot bg-hover motion-reduce:animate-none ${widths[index % widths.length]}`}
            />
          </div>
        )}
      </For>
    </div>
  );
}

/** Grey lines in the shape of a page, while a document or conversation loads. */
export function SkeletonText(props: { lines?: number; label: string }): JSX.Element {
  return (
    <div
      role="status"
      aria-label={t("Loading {label}", { label: props.label })}
      class="flex flex-col gap-2.5 py-2"
    >
      <For each={Array.from({ length: props.lines ?? 5 }, (_, index) => index)}>
        {(index) => (
          <span
            class="h-3 animate-pulse rounded-dot bg-hover motion-reduce:animate-none"
            style={{ width: `${[92, 78, 85, 60, 70][index % 5]}%` }}
          />
        )}
      </For>
    </div>
  );
}

/** What went wrong, and a way to try again. */
export function ErrorState(props: { message: string; onRetry?: () => void }): JSX.Element {
  return (
    <div
      role="alert"
      class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"
    >
      <CircleX size={18} class="text-danger" />
      <p class="text-row">{props.message}</p>
      <Show when={props.onRetry}>
        {(retry) => (
          <button type="button" onClick={() => retry()()} class={`${secondaryButton} h-7 text-xs`}>
            {t("Retry")}
          </button>
        )}
      </Show>
    </div>
  );
}

/** A surface with nothing in it: the ring in the kind's colour, a title, a sentence, an action. */
export function EmptyState(props: {
  title: string;
  message?: string;
  tint?: Tint;
  action?: { label: string; run: () => void };
  class?: string;
}): JSX.Element {
  return (
    <div
      class={`flex h-full flex-col items-center justify-center gap-1.5 p-6 text-center ${props.class ?? ""}`}
    >
      <OrbitRing size={44} tint={props.tint} class="mb-2" />
      <p class="text-row font-medium text-text">{props.title}</p>
      <Show when={props.message}>
        <p class="max-w-64 text-meta text-muted">{props.message}</p>
      </Show>
      <Show when={props.action}>
        {(action) => (
          <button
            type="button"
            onClick={() => action().run()}
            class={`${secondaryButton} mt-2 h-7`}
          >
            {action().label}
          </button>
        )}
      </Show>
    </div>
  );
}
