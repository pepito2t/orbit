import Download from "lucide-solid/icons/download";
import ExternalLink from "lucide-solid/icons/external-link";
import Pause from "lucide-solid/icons/pause";
import Play from "lucide-solid/icons/play";
import {
  createResource,
  createSignal,
  For,
  type JSX,
  Match,
  type Resource,
  Show,
  Switch,
} from "solid-js";
import { commands, type MessageMedia } from "../bindings";
import { t } from "../i18n";
import { Dialog } from "../ui/Dialog";
import { smallButton } from "../ui/inputs";
import { errorMessage } from "./errors";
import { createFileActions, FileCard } from "./FileCard";
import type { ThreadMessage } from "./messaging";
import { showError, showToast } from "./state";
import { mediaLabel } from "./telegram";

/** Downloads a message's media (or reads it from the cache) for the window. */
export type LoadMedia = (message: ThreadMessage) => Promise<MessageMedia>;

/** Downloads a message's media without showing it; answers its key, to open or save it. */
export type FetchMedia = (message: ThreadMessage) => Promise<string>;

/** Saves a message's media in the Downloads folder and says under which name. */
export async function downloadMedia(message: ThreadMessage, fetch: FetchMedia): Promise<void> {
  const name = await commands.messageMediaDownload(await fetch(message));
  showToast(t("Saved to Downloads: {name}", { name }), "success");
}

// Control characters and text direction marks: "invoice\u202efdp.exe" would read "invoiceexe.pdf".
const HIDDEN_CHARACTERS = /[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

/** The sender's name for a media, safe to show; null without one. */
const shownName = (message: ThreadMessage): string | null =>
  message.file?.name?.replace(HIDDEN_CHARACTERS, "").trim() || null;

/** A document's card: a click opens it, its button saves it to Downloads. */
function DocumentCard(props: { message: ThreadMessage; fetch: FetchMedia }): JSX.Element {
  const name = () => shownName(props.message) ?? mediaLabel("file");
  const actions = createFileActions({
    name,
    download: () => downloadMedia(props.message, props.fetch),
    downloadFailed: t("Couldn't download the file."),
    open: async (confirmed) =>
      commands.messageMediaOpen(await props.fetch(props.message), confirmed),
  });
  return (
    <>
      <FileCard
        name={name()}
        size={props.message.file?.size || null}
        label={t("Open {name}", { name: name() })}
        busy={actions.busy()}
        onClick={actions.open}
        onDownload={actions.download}
      />
      {actions.confirmDialog()}
    </>
  );
}

const isPicture = (media: MessageMedia | undefined) =>
  !!media?.url && media.mime.startsWith("image/");

/** `m:ss` for a player. */
export function playTime(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** A photo, sticker or video opened large, with Save and Open. */
function MediaViewer(props: {
  message: ThreadMessage;
  media: Resource<MessageMedia>;
  onClose: () => void;
}): JSX.Element {
  // Reading a resource whose load failed throws.
  const loaded = () => (props.media.error ? undefined : props.media());
  const title = () => (props.message.media ? mediaLabel(props.message.media) : t("Media"));
  const actions = createFileActions({
    name: () => shownName(props.message) ?? title(),
    download: async () => {
      const media = loaded();
      if (media && (await commands.messageMediaSave(media.key)))
        showToast(t("File saved"), "success");
    },
    downloadFailed: t("Couldn't save the file."),
    open: async (confirmed) => {
      const media = loaded();
      return media ? commands.messageMediaOpen(media.key, confirmed) : true;
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && props.onClose()}
      title={title()}
      class="flex max-h-[80vh] max-w-4xl flex-col p-4"
      actions={
        <Show when={loaded()}>
          <button
            type="button"
            class={smallButton}
            disabled={actions.busy()}
            onClick={actions.download}
          >
            <Download size={13} aria-hidden="true" />
            {t("Save")}
          </button>
          <button
            type="button"
            class={smallButton}
            disabled={actions.busy()}
            onClick={actions.open}
          >
            <ExternalLink size={13} aria-hidden="true" />
            {t("Open")}
          </button>
        </Show>
      }
    >
      <div class="flex min-h-0 flex-1 items-center justify-center">
        <Switch>
          <Match when={props.media.error}>
            <p role="alert" class="text-muted">
              {errorMessage(props.media.error, t("Couldn't load the media."))}
            </p>
          </Match>
          <Match when={props.media.loading}>
            <span role="status" class="text-muted">
              {t("Loading {label}", { label: mediaLabel(props.message.media ?? "file") })}
            </span>
          </Match>
          <Match when={!props.media()?.url}>
            <p class="text-muted">{t("Too large to show here: open or save it.")}</p>
          </Match>
          <Match when={isPicture(props.media())}>
            <img src={props.media()?.url ?? ""} alt="" class="max-h-[70vh] object-contain" />
          </Match>
          <Match when={props.media()?.url}>
            {(url) => (
              // biome-ignore lint/a11y/useMediaCaption: chat videos come without captions
              <video src={url()} controls autoplay class="max-h-[70vh] max-w-full" />
            )}
          </Match>
        </Switch>
      </div>
      {actions.confirmDialog()}
    </Dialog>
  );
}

/** A click opens the viewer, which downloads the media then. */
function useViewer(props: { message: ThreadMessage; load: LoadMedia }) {
  const [open, setOpen] = createSignal(false);
  const [media] = createResource(open, () => props.load(props.message));
  const viewer = () => (
    <Show when={open()}>
      <MediaViewer message={props.message} media={media} onClose={() => setOpen(false)} />
    </Show>
  );
  return { show: () => setOpen(true), viewer };
}

/** A photo or sticker, downloaded as soon as its bubble shows; the preview stands in meanwhile. */
function InlinePicture(props: {
  message: ThreadMessage;
  load: LoadMedia;
  fallback: JSX.Element;
}): JSX.Element {
  const [media] = createResource(() => props.load(props.message));
  const [open, setOpen] = createSignal(false);
  const sticker = () => props.message.media === "sticker";
  return (
    <Show when={!media.error && (media.loading || isPicture(media()))} fallback={props.fallback}>
      <button
        type="button"
        aria-label={t("Open {label}", { label: mediaLabel(props.message.media ?? "photo") })}
        onClick={() => setOpen(true)}
        class="block overflow-hidden rounded-tile"
      >
        <Show
          when={isPicture(media()) && media()?.url}
          fallback={
            <Show
              when={props.message.thumbnail}
              fallback={
                <span class="block h-40 w-56 animate-pulse bg-hover motion-reduce:animate-none" />
              }
            >
              {(thumbnail) => (
                <img
                  src={`data:image/jpeg;base64,${thumbnail()}`}
                  alt=""
                  class="max-h-72 min-w-32 blur-sm"
                />
              )}
            </Show>
          }
        >
          {(url) => (
            <img
              src={url()}
              alt=""
              class="object-contain"
              classList={{ "max-h-72": !sticker(), "size-32": sticker() }}
            />
          )}
        </Show>
      </button>
      <Show when={open()}>
        <MediaViewer message={props.message} media={media} onClose={() => setOpen(false)} />
      </Show>
    </Show>
  );
}

/** A video's preview with a play mark; a click opens it large. */
function VideoCard(props: { message: ThreadMessage; load: LoadMedia }): JSX.Element {
  const { show, viewer } = useViewer(props);
  return (
    <>
      <button
        type="button"
        aria-label={t("Play {label}", { label: mediaLabel("video") })}
        onClick={show}
        class="relative flex min-h-24 min-w-40 items-center justify-center overflow-hidden rounded-tile bg-hover"
      >
        <Show when={props.message.thumbnail}>
          {(thumbnail) => (
            <img
              src={`data:image/jpeg;base64,${thumbnail()}`}
              alt=""
              class="max-h-72 w-full object-cover"
            />
          )}
        </Show>
        <span class="absolute flex size-10 items-center justify-center rounded-full bg-accent text-accent-contrast shadow-card">
          <Play size={18} aria-hidden="true" />
        </span>
      </button>
      {viewer()}
    </>
  );
}

/** A voice message's bars, from 0 to 100; those before `progress` (0 to 1) are drawn full. */
export function Waveform(props: { levels: readonly number[]; progress?: number }): JSX.Element {
  return (
    <span aria-hidden="true" class="flex h-6 min-w-0 flex-1 items-center gap-[2px]">
      <For each={props.levels}>
        {(level, index) => (
          <span
            class="w-[3px] shrink-0 rounded-full bg-current"
            classList={{
              "opacity-40": index() >= Math.round((props.progress ?? 0) * props.levels.length),
            }}
            style={{ height: `${Math.max(12, level)}%` }}
          />
        )}
      </For>
    </span>
  );
}

/** A voice message's bars in a bubble: this many, so the waveform stays short. */
const BUBBLE_BARS = 16;

/** `levels` cut into `count` even slices, each kept as its loudest level. */
export function compactLevels(levels: readonly number[], count: number): number[] {
  if (levels.length <= count) return [...levels];
  return Array.from({ length: count }, (_, index) =>
    Math.max(
      ...levels.slice(
        Math.floor((index * levels.length) / count),
        Math.floor(((index + 1) * levels.length) / count),
      ),
    ),
  );
}

/** Play and pause, a position slider and the time; the audio downloads at the first play. */
function AudioPlayer(props: { message: ThreadMessage; load: LoadMedia }): JSX.Element {
  let audio: HTMLAudioElement | undefined;
  const [media, setMedia] = createSignal<MessageMedia | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [playing, setPlaying] = createSignal(false);
  const [time, setTime] = createSignal(0);
  const [duration, setDuration] = createSignal(0);
  const voice = () => props.message.voice;
  const bars = () => {
    const levels = voice()?.waveform;
    return levels?.length ? compactLevels(levels, BUBBLE_BARS) : undefined;
  };

  const toggle = async () => {
    if (!media()) {
      setLoading(true);
      try {
        setMedia(await props.load(props.message));
      } catch (failure) {
        showError(failure, t("Couldn't load the media."));
        return;
      } finally {
        setLoading(false);
      }
      if (!media()?.url) {
        showError(null, t("Too large to show here: open or save it."));
        return;
      }
    }
    if (!audio) return;
    if (audio.paused) await audio.play();
    else audio.pause();
  };

  return (
    <div class="flex min-w-44 items-center gap-2">
      <button
        type="button"
        aria-label={playing() ? t("Pause") : t("Play")}
        title={playing() ? t("Pause") : t("Play")}
        disabled={loading()}
        onClick={() => void toggle()}
        class="flex size-6 shrink-0 items-center justify-center rounded-full disabled:opacity-50"
        classList={{
          "bg-accent text-accent-contrast hover:bg-accent-hover": !props.message.outgoing,
          "bg-accent-contrast text-accent": props.message.outgoing,
        }}
      >
        <Show when={playing()} fallback={<Play size={12} />}>
          <Pause size={12} />
        </Show>
      </button>
      <span
        class="relative flex min-w-0 items-center"
        classList={{ "flex-1": !bars(), "text-accent": !props.message.outgoing }}
      >
        <Show when={bars()}>
          {(levels) => (
            <Waveform levels={levels()} progress={duration() ? time() / duration() : 0} />
          )}
        </Show>
        <input
          type="range"
          aria-label={t("Playback position")}
          min={0}
          max={duration() || 1}
          step={0.1}
          value={time()}
          disabled={!media()}
          onInput={(event) => {
            if (audio) audio.currentTime = Number(event.currentTarget.value);
          }}
          class="min-w-0 flex-1 accent-current"
          classList={{ "absolute inset-0 opacity-0": !!bars() }}
        />
      </span>
      <span class={`ml-auto shrink-0 ${media() || voice() ? "font-mono text-mono" : "text-meta"}`}>
        {media()
          ? `${playTime(time())} / ${playTime(duration())}`
          : voice()
            ? playTime(voice()?.seconds ?? 0)
            : mediaLabel(props.message.media ?? "audio")}
      </span>
      <Show when={media()?.url}>
        {(url) => (
          // biome-ignore lint/a11y/useMediaCaption: voice messages come without captions
          <audio
            ref={audio}
            src={url()}
            preload="metadata"
            onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
            onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
          />
        )}
      </Show>
    </div>
  );
}

/**
 * What a bubble shows of its media: a picture, a video, a player, a document's card, else
 * `fallback` (its kind as a word).
 */
export function MediaContent(props: {
  message: ThreadMessage;
  load: LoadMedia;
  fetch?: FetchMedia;
  fallback: JSX.Element;
}): JSX.Element {
  return (
    <Switch fallback={props.fallback}>
      <Match when={props.message.media === "file" && props.message.file && props.fetch}>
        {(fetch) => <DocumentCard message={props.message} fetch={fetch()} />}
      </Match>
      <Match when={props.message.media === "photo" || props.message.media === "sticker"}>
        <InlinePicture message={props.message} load={props.load} fallback={props.fallback} />
      </Match>
      <Match when={props.message.media === "video"}>
        <VideoCard message={props.message} load={props.load} />
      </Match>
      <Match when={props.message.media === "audio" || props.message.media === "voice"}>
        <AudioPlayer message={props.message} load={props.load} />
      </Match>
    </Switch>
  );
}
