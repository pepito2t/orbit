import Copy from "lucide-solid/icons/copy";
import { type Accessor, createSignal, type JSX, onCleanup, Show } from "solid-js";
import type { DeviceCodeView } from "../bindings";
import { t } from "../i18n";
import { copyText } from "../ui/clipboard";
import { errorMessage } from "./errors";

const secondary =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-muted hover:text-text";

export interface DeviceSignInSteps<T> {
  start: () => Promise<DeviceCodeView>;
  finish: () => Promise<T>;
  cancel: () => Promise<null>;
  onDone: (result: T) => void;
  /** English text shown when the backend gives no reason. */
  failure: string;
}

export interface DeviceSignIn {
  code: Accessor<DeviceCodeView | null>;
  copied: Accessor<boolean>;
  /** What the copy button says right after a click. */
  feedback: Accessor<"idle" | "done" | "failed">;
  starting: Accessor<boolean>;
  error: Accessor<string | null>;
  setError: (error: string | null) => void;
  run: () => Promise<void>;
  cancel: () => Promise<void>;
  copy: (text: string) => Promise<void>;
}

/** A forge's device flow: show the code (copied right away), then wait for approval. */
export function createDeviceSignIn<T>(steps: DeviceSignInSteps<T>): DeviceSignIn {
  const [code, setCode] = createSignal<DeviceCodeView | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [starting, setStarting] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  const [feedback, setFeedback] = createSignal<"idle" | "done" | "failed">("idle");
  let disposed = false;
  let resetFeedback: ReturnType<typeof setTimeout> | undefined;

  const copy = async (text: string) => {
    const done = await copyText(text);
    if (done) setCopied(true);
    setFeedback(done ? "done" : "failed");
    clearTimeout(resetFeedback);
    resetFeedback = setTimeout(() => setFeedback("idle"), 2000);
  };

  const run = async () => {
    if (starting() || code()) return;
    setError(null);
    setCopied(false);
    setStarting(true);
    try {
      const device = await steps.start();
      if (disposed) return;
      setCode(device);
      setStarting(false);
      void copy(device.user_code);
      const result = await steps.finish();
      setCode(null);
      steps.onDone(result);
    } catch (failure) {
      console.error("device sign-in failed", failure);
      setError(errorMessage(failure, t(steps.failure)));
      setCode(null);
      setStarting(false);
    }
  };

  const cancel = () =>
    steps.cancel().then(
      () => undefined,
      (failure: unknown) => console.error("cancel failed", failure),
    );

  // Closing the panel must stop the backend poll, or reopening leaves a second one running.
  onCleanup(() => {
    disposed = true;
    clearTimeout(resetFeedback);
    if (code()) void cancel();
  });

  return { code, copied, feedback, starting, error, setError, run, cancel, copy };
}

/** The code to enter on the forge's page, while Orbit waits for the approval. */
export function DeviceCodePanel(props: {
  signIn: DeviceSignIn;
  code: DeviceCodeView;
  forge: "GitHub" | "GitLab";
}): JSX.Element {
  return (
    <div class="flex w-full flex-col items-center gap-4 text-center">
      <p class="text-sm text-muted">{t("On {forge}, enter this code:", { forge: props.forge })}</p>
      <div class="flex items-center gap-2">
        <output
          aria-label={t("{forge} code", { forge: props.forge })}
          class="rounded-lg border border-border bg-elev-1 px-4 py-2 font-mono text-2xl tracking-widest"
        >
          {props.code.user_code}
        </output>
        <button
          type="button"
          aria-label={t("Copy code")}
          class={secondary}
          onClick={() => void props.signIn.copy(props.code.user_code)}
        >
          <Copy size={14} />{" "}
          {props.signIn.feedback() === "done"
            ? t("Copied")
            : props.signIn.feedback() === "failed"
              ? t("Couldn't copy")
              : t("Copy")}
        </button>
      </div>
      <Show when={props.signIn.copied()}>
        <p class="text-sm text-accent">
          {t("Code copied — paste it on the {forge} page that just opened.", {
            forge: props.forge,
          })}
        </p>
      </Show>
      <p class="text-xs text-muted">
        {t("The page {url} opened in your browser.", { url: props.code.verification_uri })}
      </p>
      <p class="text-sm" aria-live="polite">
        {t("Waiting for you to approve on {forge}…", { forge: props.forge })}
      </p>
      <button type="button" class={secondary} onClick={() => void props.signIn.cancel()}>
        {t("Cancel")}
      </button>
    </div>
  );
}
