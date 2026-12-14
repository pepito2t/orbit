import { createSignal } from "solid-js";
import { t } from "../i18n";

export const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

export interface Command {
  id: string;
  title: string;
  group: string;
  /** Binding strings: "mod+k", "shift+h", "g h" (sequence), "?". */
  keys?: string[];
  run: () => void;
  when?: () => boolean;
  /** Still fires while a dialog or menu is open (e.g. toggling the palette). */
  allowInOverlay?: boolean;
  /** Hidden from the palette (the shortcut still works). */
  hideInPalette?: boolean;
}

export interface Chord {
  /** ⌘ on macOS, Ctrl elsewhere. */
  mod: boolean;
  /** The Control key itself, on every platform (vim-style "ctrl+w"). */
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
}

export type Binding = Chord[];

const SEQUENCE_TIMEOUT_MS = 1000;

const CODE_BY_KEY: Record<string, string> = {
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  "/": "Slash",
  ";": "Semicolon",
  ",": "Comma",
  ".": "Period",
  escape: "Escape",
  enter: "Enter",
  backspace: "Backspace",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
};

export function parseBinding(binding: string): Binding {
  return binding
    .trim()
    .split(/\s+/)
    .map((chord) => {
      const parts = chord.split("+");
      const key = (parts.pop() ?? "").toLowerCase();
      const modifiers = new Set(parts.map((part) => part.toLowerCase()));
      return {
        mod: modifiers.has("mod"),
        ctrl: modifiers.has("ctrl"),
        alt: modifiers.has("alt"),
        shift: modifiers.has("shift"),
        key: key === "" ? "+" : key,
      };
    });
}

function codeFor(key: string): string | undefined {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return CODE_BY_KEY[key];
}

/**
 * Chords with Cmd/Ctrl/Alt match the physical key (`event.code`), because Option on macOS
 * changes `event.key` (Option+[ types "“"). Plain keys match the typed character, so "?"
 * works on any layout.
 */
export function matchesChord(event: KeyboardEvent, chord: Chord, isMac = IS_MAC): boolean {
  const wantMeta = isMac && chord.mod;
  const wantCtrl = isMac ? chord.ctrl : chord.mod || chord.ctrl;
  if (event.metaKey !== wantMeta || event.ctrlKey !== wantCtrl || event.altKey !== chord.alt) {
    return false;
  }

  if (chord.mod || chord.ctrl || chord.alt) {
    const code = codeFor(chord.key);
    // "=", "-", "+" sit on different keys from one layout to another: match what they type.
    if (code === undefined && chord.key.length === 1) return event.key === chord.key;
    return event.shiftKey === chord.shift && event.code === code;
  }

  const typed = event.key.toLowerCase();
  const isSymbol = chord.key.length === 1 && !/[a-z0-9]/.test(chord.key);
  if (isSymbol) return typed === chord.key;
  return event.shiftKey === chord.shift && typed === chord.key;
}

function hasModifier(chord: Chord): boolean {
  return chord.mod || chord.ctrl || chord.alt;
}

export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

export function isOverlayOpen(): boolean {
  return document.querySelector('[role="dialog"], [role="menu"], [role="alertdialog"]') !== null;
}

const SYMBOLS_MAC: Record<string, string> = { mod: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧" };
const SYMBOLS_OTHER: Record<string, string> = {
  mod: "Ctrl",
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
};
const KEY_LABELS: Record<string, string> = {
  escape: "Esc",
  enter: "↵",
  space: "Space",
  backspace: "⌫",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  home: "Home",
  end: "End",
  pageup: "PgUp",
  pagedown: "PgDn",
};

const MAC_MODIFIERS: Record<string, string> = { "⌘": "Ctrl+", "⌥": "Alt+", "⇧": "Shift+" };

/** A label written with macOS symbols ("⌘⇧S") as this platform reads it ("Ctrl+Shift+S"). */
export function platformLabel(label: string, isMac = IS_MAC): string {
  return isMac ? label : label.replace(/[⌘⌥⇧]/g, (symbol) => MAC_MODIFIERS[symbol] ?? symbol);
}

/** Each chord as the list of key caps to draw, e.g. "mod+k" → [["⌘", "K"]]. */
export function formatBinding(binding: string, isMac = IS_MAC): string[][] {
  const symbols = isMac ? SYMBOLS_MAC : SYMBOLS_OTHER;
  return parseBinding(binding).map((chord) => {
    const caps: string[] = [];
    if (chord.mod) caps.push(t(symbols.mod ?? ""));
    if (chord.ctrl && !(chord.mod && !isMac)) caps.push(t(symbols.ctrl ?? ""));
    if (chord.alt) caps.push(t(symbols.alt ?? ""));
    if (chord.shift) caps.push(t(symbols.shift ?? ""));
    const label = KEY_LABELS[chord.key];
    caps.push(label ? t(label) : chord.key.toUpperCase());
    return caps;
  });
}

interface KeymapOptions {
  isMac?: boolean;
  timeoutMs?: number;
}

export function createKeymap(commands: () => readonly Command[], options: KeymapOptions = {}) {
  const isMac = options.isMac ?? IS_MAC;
  const timeoutMs = options.timeoutMs ?? SEQUENCE_TIMEOUT_MS;
  const [pending, setPending] = createSignal<Chord | null>(null);
  let expiry: ReturnType<typeof setTimeout> | undefined;

  const candidates = (event: KeyboardEvent) => {
    const overlay = isOverlayOpen();
    const editable = isEditable(event.target);
    return commands()
      .filter((command) => (command.when ? command.when() : true))
      .filter((command) => !overlay || command.allowInOverlay)
      .flatMap((command) =>
        (command.keys ?? []).map((keys) => ({ command, binding: parseBinding(keys) })),
      )
      .filter(({ binding }) => !(overlay || editable) || binding.every(hasModifier));
  };

  const run = (event: KeyboardEvent, command: Command) => {
    event.preventDefault();
    setPending(null);
    command.run();
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return;
    if (["Shift", "Meta", "Control", "Alt"].includes(event.key)) return;
    const options = candidates(event);
    // A sequence's second key was already taken by handleKeyDownCapture: any other key ends it.
    setPending(null);

    const single = options.find(
      ({ binding }) => binding.length === 1 && binding[0] && matchesChord(event, binding[0], isMac),
    );
    if (single) {
      run(event, single.command);
      return;
    }

    const prefix = options.find(
      ({ binding }) => binding.length === 2 && binding[0] && matchesChord(event, binding[0], isMac),
    );
    if (prefix?.binding[0]) {
      event.preventDefault();
      setPending(prefix.binding[0]);
      clearTimeout(expiry);
      expiry = setTimeout(() => setPending(null), timeoutMs);
    }
  };

  /**
   * Capture phase, before any component: once a sequence is started ("g …"), its second key
   * belongs to the sequence, even if a list or the kanban would use that key ("h", "l"…).
   */
  const handleKeyDownCapture = (event: KeyboardEvent): void => {
    const started = pending();
    if (!started || event.isComposing) return;
    const second = candidates(event).find(
      ({ binding }) =>
        binding.length === 2 &&
        sameChord(binding[0], started) &&
        binding[1] !== undefined &&
        matchesChord(event, binding[1], isMac),
    );
    if (second) {
      event.stopPropagation();
      run(event, second.command);
    }
  };

  return { handleKeyDown, handleKeyDownCapture, pending };
}

function sameChord(a: Chord | undefined, b: Chord): boolean {
  return (
    a !== undefined &&
    a.key === b.key &&
    a.mod === b.mod &&
    a.ctrl === b.ctrl &&
    a.alt === b.alt &&
    a.shift === b.shift
  );
}
