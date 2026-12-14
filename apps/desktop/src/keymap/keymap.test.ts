import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type Command,
  createKeymap,
  formatBinding,
  matchesChord,
  parseBinding,
  platformLabel,
} from "./keymap";

function press(init: KeyboardEventInit, target: EventTarget = document.body): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "target", { value: target });
  return event;
}

const chord = (binding: string) => {
  const [first] = parseBinding(binding);
  if (!first) throw new Error(`empty binding ${binding}`);
  return first;
};

describe("matchesChord", () => {
  it("uses Cmd on macOS and Ctrl elsewhere for mod", () => {
    expect(
      matchesChord(press({ key: "k", code: "KeyK", metaKey: true }), chord("mod+k"), true),
    ).toBe(true);
    expect(
      matchesChord(press({ key: "k", code: "KeyK", ctrlKey: true }), chord("mod+k"), true),
    ).toBe(false);
    expect(
      matchesChord(press({ key: "k", code: "KeyK", ctrlKey: true }), chord("mod+k"), false),
    ).toBe(true);
  });

  it("matches ⌘= ⌘- ⌘+ by the character typed, on any layout", () => {
    // French Mac AZERTY: "-" sits where US has "=", and "=" where US has "/".
    const azertyMinus = press({ key: "-", code: "Equal", metaKey: true });
    expect(matchesChord(azertyMinus, chord("mod+-"), true)).toBe(true);
    expect(matchesChord(azertyMinus, chord("mod+="), true)).toBe(false);
    const shiftedPlus = press({ key: "+", code: "Equal", metaKey: true, shiftKey: true });
    expect(matchesChord(shiftedPlus, chord("mod++"), true)).toBe(true);
    expect(
      matchesChord(press({ key: "=", code: "Equal", ctrlKey: true }), chord("mod+="), false),
    ).toBe(true);
  });

  it("matches Option combos by physical key, whatever character they type", () => {
    const optionBracket = press({ key: "“", code: "BracketLeft", altKey: true });
    expect(matchesChord(optionBracket, chord("alt+["), true)).toBe(true);
  });

  it("requires shift for shifted letters and rejects it otherwise", () => {
    expect(matchesChord(press({ key: "H", code: "KeyH", shiftKey: true }), chord("shift+h"))).toBe(
      true,
    );
    expect(matchesChord(press({ key: "h", code: "KeyH" }), chord("shift+h"))).toBe(false);
    expect(matchesChord(press({ key: "H", code: "KeyH", shiftKey: true }), chord("h"))).toBe(false);
  });

  it("matches symbols by the typed character, shift or not", () => {
    expect(matchesChord(press({ key: "?", code: "Slash", shiftKey: true }), chord("?"))).toBe(true);
  });

  it("tells Control from Command on macOS, and treats them alike elsewhere", () => {
    const ctrlW = press({ key: "w", code: "KeyW", ctrlKey: true });
    expect(matchesChord(ctrlW, chord("ctrl+w"), true)).toBe(true);
    expect(matchesChord(ctrlW, chord("mod+w"), true)).toBe(false);
    expect(
      matchesChord(press({ key: "w", code: "KeyW", metaKey: true }), chord("ctrl+w"), true),
    ).toBe(false);
    expect(matchesChord(ctrlW, chord("ctrl+w"), false)).toBe(true);
    expect(formatBinding("ctrl+w h", true)).toEqual([["⌃", "W"], ["H"]]);
  });

  it("rejects plain keys when a modifier is held", () => {
    expect(matchesChord(press({ key: "c", code: "KeyC", metaKey: true }), chord("c"), true)).toBe(
      false,
    );
  });
});

describe("formatBinding", () => {
  it("renders platform-specific key caps", () => {
    expect(formatBinding("mod+shift+k", true)).toEqual([["⌘", "⇧", "K"]]);
    expect(formatBinding("mod+escape", false)).toEqual([["Ctrl", "Esc"]]);
    expect(formatBinding("g h", true)).toEqual([["G"], ["H"]]);
  });
});

describe("platformLabel", () => {
  it("spells the macOS symbols out elsewhere", () => {
    expect(platformLabel("⌘⇧S", true)).toBe("⌘⇧S");
    expect(platformLabel("⌘⇧S", false)).toBe("Ctrl+Shift+S");
    expect(platformLabel("⌘⌥2", false)).toBe("Ctrl+Alt+2");
    expect(platformLabel("⌘↵", false)).toBe("Ctrl+↵");
  });
});

describe("createKeymap", () => {
  let ran: string[];
  const command = (id: string, keys: string, extra: Partial<Command> = {}): Command => ({
    id,
    title: id,
    group: "Test",
    keys: [keys],
    run: () => ran.push(id),
    ...extra,
  });

  /** What the window listeners do: the capture handler first, then the bubbling one. */
  const pressBoth = (keymap: ReturnType<typeof createKeymap>, event: KeyboardEvent) => {
    keymap.handleKeyDownCapture(event);
    keymap.handleKeyDown(event);
  };

  beforeEach(() => {
    ran = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("runs single-chord commands and prevents the default action", () => {
    const keymap = createKeymap(() => [command("palette", "mod+k")], { isMac: true });
    const event = press({ key: "k", code: "KeyK", metaKey: true });
    keymap.handleKeyDown(event);
    expect(ran).toEqual(["palette"]);
    expect(event.defaultPrevented).toBe(true);
  });

  it("runs two-key sequences within the timeout", () => {
    const keymap = createKeymap(() => [command("home", "g h"), command("docs", "g d")]);
    keymap.handleKeyDown(press({ key: "g", code: "KeyG" }));
    expect(keymap.pending()?.key).toBe("g");
    pressBoth(keymap, press({ key: "d", code: "KeyD" }));
    expect(ran).toEqual(["docs"]);
    expect(keymap.pending()).toBeNull();
  });

  it("gives a sequence's second key priority over a component that uses it", () => {
    const keymap = createKeymap(() => [command("home", "g h")]);
    const board = document.createElement("div");
    document.body.append(board);
    let boardGotH = false;
    // Like the kanban: "h" moves a column and stops there.
    board.addEventListener("keydown", (event) => {
      if (event.key === "h") {
        boardGotH = true;
        event.preventDefault();
      }
    });
    const capture = (event: Event) => keymap.handleKeyDownCapture(event as KeyboardEvent);
    const bubble = (event: Event) => keymap.handleKeyDown(event as KeyboardEvent);
    window.addEventListener("keydown", capture, true);
    window.addEventListener("keydown", bubble);
    try {
      board.dispatchEvent(
        new KeyboardEvent("keydown", { key: "g", code: "KeyG", bubbles: true, cancelable: true }),
      );
      board.dispatchEvent(
        new KeyboardEvent("keydown", { key: "h", code: "KeyH", bubbles: true, cancelable: true }),
      );
    } finally {
      window.removeEventListener("keydown", capture, true);
      window.removeEventListener("keydown", bubble);
    }
    expect(ran).toEqual(["home"]);
    expect(boardGotH).toBe(false);
  });

  it("drops a sequence after the timeout", () => {
    const keymap = createKeymap(() => [command("home", "g h")], { timeoutMs: 1000 });
    keymap.handleKeyDown(press({ key: "g", code: "KeyG" }));
    vi.advanceTimersByTime(1500);
    expect(keymap.pending()).toBeNull();
    pressBoth(keymap, press({ key: "h", code: "KeyH" }));
    expect(ran).toEqual([]);
  });

  it("ignores events a focused component already handled", () => {
    const keymap = createKeymap(() => [command("create", "c")]);
    const event = press({ key: "c", code: "KeyC" });
    event.preventDefault();
    keymap.handleKeyDown(event);
    expect(ran).toEqual([]);
  });

  it("only lets modifier chords through while typing in a field", () => {
    const keymap = createKeymap(() => [command("create", "c"), command("palette", "mod+k")], {
      isMac: true,
    });
    const input = document.createElement("input");
    keymap.handleKeyDown(press({ key: "c", code: "KeyC" }, input));
    keymap.handleKeyDown(press({ key: "k", code: "KeyK", metaKey: true }, input));
    expect(ran).toEqual(["palette"]);
  });

  it("only runs overlay-safe commands while a dialog is open", () => {
    document.body.innerHTML = '<div role="dialog"></div>';
    const keymap = createKeymap(
      () => [command("close", "mod+escape"), command("palette", "mod+k", { allowInOverlay: true })],
      { isMac: true },
    );
    keymap.handleKeyDown(press({ key: "Escape", code: "Escape", metaKey: true }));
    keymap.handleKeyDown(press({ key: "k", code: "KeyK", metaKey: true }));
    expect(ran).toEqual(["palette"]);
  });

  it("skips commands whose condition is false", () => {
    const keymap = createKeymap(() => [command("create", "c", { when: () => false })]);
    keymap.handleKeyDown(press({ key: "c", code: "KeyC" }));
    expect(ran).toEqual([]);
  });
});
