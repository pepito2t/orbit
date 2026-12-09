import { createSignal } from "solid-js";
import { type Command, IS_MAC } from "./keymap";

const STORAGE_KEY = "orbit.shortcuts";

type Overrides = Record<string, string[]>;

function load(): Overrides {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string[]] =>
          Array.isArray(entry[1]) && entry[1].every((key) => typeof key === "string"),
      ),
    );
  } catch (error) {
    console.warn("Ignoring unreadable shortcut settings", error);
    return {};
  }
}

const [overrides, setOverrides] = createSignal<Overrides>(load());

function save(next: Overrides): void {
  setOverrides(next);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
}

/** The shortcuts in effect for a command: the user's choice, else the default. */
export function keysFor(command: Command): string[] | undefined {
  return overrides()[command.id] ?? command.keys;
}

/** The first shortcut in effect for a command, for hints drawn outside the palette and help. */
export function shortcutFor(id: string, defaultKeys: string): string {
  return overrides()[id]?.[0] ?? defaultKeys;
}

export function isCustomized(id: string): boolean {
  return id in overrides();
}

export function setShortcut(id: string, keys: string[]): void {
  save({ ...overrides(), [id]: keys });
}

export function resetShortcut(id: string): void {
  const { [id]: _removed, ...rest } = overrides();
  save(rest);
}

export function resetAllShortcuts(): void {
  save({});
}

/** Commands with the user's shortcuts applied; feed this to the keymap, palette and help. */
export function withOverrides(commands: readonly Command[]): Command[] {
  return commands.map((command) => ({ ...command, keys: keysFor(command) }));
}

const KEY_BY_CODE: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Slash: "/",
  Semicolon: ";",
  Comma: ",",
  Period: ".",
  Escape: "escape",
  Enter: "enter",
  Backspace: "backspace",
  ArrowUp: "arrowup",
  ArrowDown: "arrowdown",
  ArrowLeft: "arrowleft",
  ArrowRight: "arrowright",
};

/** The binding string ("mod+shift+k", "?", "g") a key press stands for; null for lone modifiers. */
export function chordFromEvent(event: KeyboardEvent, isMac = IS_MAC): string | null {
  if (["Shift", "Meta", "Control", "Alt", "CapsLock"].includes(event.key)) return null;
  const mod = isMac ? event.metaKey : event.ctrlKey;
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
  else key = KEY_BY_CODE[event.code];

  if (!mod && !event.altKey && !(isMac && event.ctrlKey)) {
    const isLetter = key !== undefined && /^[a-z]$/.test(key);
    if (isLetter) return event.shiftKey ? `shift+${key}` : (key ?? null);
    if (key && key.length > 1) return event.shiftKey ? `shift+${key}` : key;
    // Symbols are matched by the character typed, so "?" needs no "shift+".
    return event.key.length === 1 ? event.key : null;
  }
  if (!key) return null;
  const ctrl = isMac && event.ctrlKey;
  return [mod && "mod", ctrl && "ctrl", event.altKey && "alt", event.shiftKey && "shift", key]
    .filter(Boolean)
    .join("+");
}
