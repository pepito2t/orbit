import Mic from "lucide-solid/icons/mic";
import Send from "lucide-solid/icons/send";
import Trash from "lucide-solid/icons/trash";
import { createEffect, createSignal, type JSX, on, onCleanup, Show } from "solid-js";
import { t } from "../i18n";
import { iconButton } from "../ui/inputs";
import { playTime, Waveform } from "./MediaContent";
import { showError, showToast } from "./state";
import { MAX_VOICE_SECONDS, pcmBase64, type Recording, startRecording } from "./voice-recorder";

const LIVE_BARS = 48;

/** Why the microphone didn't start, in words the user can act on. */
function micFailure(failure: unknown): string {
  return failure instanceof DOMException && failure.name === "NotAllowedError"
    ? t(
        "Orbit can't use the microphone. Allow it in System Settings, Privacy & Security, Microphone.",
      )
    : t("Couldn't start recording.");
}

/**
 * The microphone button, then while recording a bar with the time, the live waveform, and
 * buttons to drop or send. Not recording, it shows `children`, the microphone, then `send`.
 */
export function VoiceRecorder(props: {
  chatKey: string;
  disabled: boolean;
  onSend: (pcm: string) => Promise<unknown>;
  children: JSX.Element;
  send: JSX.Element;
}): JSX.Element {
  const [recording, setRecording] = createSignal<Recording | null>(null);
  const [levels, setLevels] = createSignal<number[]>([]);
  const [seconds, setSeconds] = createSignal(0);
  const [sending, setSending] = createSignal(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  // The microphone prompt can outlive this bar or its chat; such a late recording must stop.
  let closed = false;
  let starting = false;

  const reset = () => {
    clearInterval(timer);
    setRecording(null);
    setLevels([]);
    setSeconds(0);
  };

  const start = async () => {
    const chat = props.chatKey;
    if (starting) return;
    starting = true;
    try {
      const started = await startRecording((level) =>
        setLevels((bars) => [...bars.slice(1 - LIVE_BARS), Math.round(level * 100)]),
      );
      if (closed || chat !== props.chatKey) {
        started.cancel();
        setLevels([]);
        return;
      }
      setRecording(started);
      const began = Date.now();
      timer = setInterval(() => {
        const elapsed = Math.floor((Date.now() - began) / 1000);
        setSeconds(elapsed);
        if (elapsed >= MAX_VOICE_SECONDS) void send();
      }, 250);
    } catch (failure) {
      console.error("microphone not started", failure);
      showToast(micFailure(failure), "error");
    } finally {
      starting = false;
    }
  };

  const cancel = () => {
    recording()?.cancel();
    reset();
  };

  const send = async () => {
    const current = recording();
    if (!current || sending()) return;
    const pcm = current.stop();
    reset();
    setSending(true);
    try {
      await props.onSend(pcmBase64(pcm));
    } catch (failure) {
      showError(failure, t("Couldn't send the voice message."));
    } finally {
      setSending(false);
    }
  };

  onCleanup(() => {
    closed = true;
    cancel();
  });
  // Switching chats drops a recording rather than sending it to the next chat.
  createEffect(on(() => props.chatKey, cancel, { defer: true }));

  return (
    <Show
      when={recording()}
      fallback={
        <>
          {props.children}
          <button
            type="button"
            aria-label={t("Record a voice message")}
            title={t("Record a voice message")}
            disabled={props.disabled || sending()}
            onClick={() => void start()}
            class={`${iconButton} size-7 shrink-0`}
          >
            <Mic size={15} />
          </button>
          {props.send}
        </>
      }
    >
      <fieldset
        aria-label={t("Recording")}
        class="m-0 flex min-w-0 flex-1 items-center gap-2 border-0 p-0"
      >
        <button
          type="button"
          aria-label={t("Delete the recording")}
          title={t("Delete the recording")}
          onClick={cancel}
          class={`${iconButton} size-7 shrink-0`}
        >
          <Trash size={15} />
        </button>
        <span aria-hidden="true" class="size-2 shrink-0 animate-pulse rounded-full bg-danger" />
        <span class="shrink-0 font-mono text-mono text-text" aria-live="off">
          {playTime(seconds())}
        </span>
        <span class="flex min-w-0 flex-1 justify-end text-accent">
          <Waveform levels={levels()} progress={1} />
        </span>
        <button
          type="button"
          aria-label={t("Send the voice message")}
          title={t("Send the voice message")}
          onClick={() => void send()}
          class="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-accent-contrast hover:bg-accent-hover"
        >
          <Send size={14} />
        </button>
      </fieldset>
    </Show>
  );
}
