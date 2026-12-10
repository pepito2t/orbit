import { createSignal, type JSX, Show } from "solid-js";
import { TAG_COLORS } from "../theme/tag-colors";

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
  return TAG_COLORS[hash % TAG_COLORS.length] as string;
}

/** A photo when there is one and it loads, else colored initials. */
export function Avatar(props: { name: string; src?: string | null; size?: number }): JSX.Element {
  const size = () => props.size ?? 24;
  const [broken, setBroken] = createSignal<string | null>(null);
  return (
    <Show
      when={props.src && props.src !== broken() ? props.src : null}
      fallback={
        <span
          aria-hidden="true"
          class="flex shrink-0 items-center justify-center rounded-full font-medium text-on-color"
          style={{
            width: `${size()}px`,
            height: `${size()}px`,
            "font-size": `${Math.round(size() * 0.42)}px`,
            background: avatarColor(props.name),
          }}
        >
          {initials(props.name)}
        </span>
      }
    >
      {(src) => (
        <img
          src={src()}
          alt=""
          onError={() => setBroken(src())}
          class="shrink-0 rounded-full object-cover"
          style={{ width: `${size()}px`, height: `${size()}px` }}
        />
      )}
    </Show>
  );
}
