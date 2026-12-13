import { createSignal, type JSX, Show } from "solid-js";
import { mutedColor, TAG_COLORS } from "../theme/tag-colors";
import { TINT_BG, type Tint } from "./OrbitRing";

/** "Camille Rochat" → "CR"; "news@shop.ch" → "N". */
export function initials(name: string): string {
  const words = name
    .replace(/<.*>/, "")
    .split(/[\s@._-]+/)
    .filter(Boolean);
  const letters = words.length > 1 && !name.includes("@") ? [words[0], words.at(-1)] : [words[0]];
  return letters
    .map((word) => word?.[0]?.toUpperCase() ?? "")
    .join("")
    .slice(0, 2);
}

/** The same person always gets the same color. */
export function avatarColor(key: string): string {
  let hash = 0;
  for (const char of key.toLowerCase()) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return mutedColor(TAG_COLORS[hash % TAG_COLORS.length] as string);
}

/**
 * A photo when there is one and it loads, else initials tinted by kind (a person by default), or
 * plain on a neutral fill. Round, or a rounded square (`square`, as Telegram draws chats).
 */
export function Avatar(props: {
  name: string;
  src?: string | null;
  size?: number;
  tint?: Tint | "neutral";
  square?: boolean;
  /** Initials on a color picked from this key, so each sender keeps their own. */
  colorKey?: string;
}): JSX.Element {
  const size = () => props.size ?? 24;
  const shape = () => (props.square ? "rounded-tile" : "rounded-full");
  const fill = () =>
    props.tint === "neutral"
      ? "bg-hover text-text"
      : `text-elev-2 ${props.colorKey ? "" : TINT_BG[props.tint ?? "person"]}`;
  const [broken, setBroken] = createSignal<string | null>(null);
  const [loaded, setLoaded] = createSignal<string | null>(null);
  const box = () => ({ width: `${size()}px`, height: `${size()}px` });
  const initialsTile = () => (
    <span
      aria-hidden="true"
      class={`flex shrink-0 items-center justify-center font-mono font-medium ${shape()} ${fill()}`}
      style={{
        ...box(),
        background: props.colorKey ? avatarColor(props.colorKey) : undefined,
        "font-size": `${Math.max(7, Math.round(size() * 0.31))}px`,
      }}
    >
      {initials(props.name)}
    </span>
  );
  return (
    <Show when={props.src && props.src !== broken() ? props.src : null} fallback={initialsTile()}>
      {(src) => {
        // A remote photo can take a while: the initials hold its place until it has loaded.
        const showing = () => src().startsWith("data:") || loaded() === src();
        return (
          <span class="relative flex shrink-0" style={box()}>
            <Show when={!showing()}>{initialsTile()}</Show>
            <img
              src={src()}
              alt=""
              decoding="async"
              onLoad={() => setLoaded(src())}
              onError={() => setBroken(src())}
              class={`absolute inset-0 object-cover ${shape()}`}
              classList={{ "opacity-0": !showing() }}
              style={box()}
            />
          </span>
        );
      }}
    </Show>
  );
}
