import { afterEach, describe, expect, it } from "vitest";
import type { Command } from "./keymap";
import {
  chordFromEvent,
  isCustomized,
  keysFor,
  resetAllShortcuts,
  resetShortcut,
  setShortcut,
  withOverrides,
} from "./overrides";

const press = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);
const command: Command = {
  id: "go.home",
  title: "Home",
  group: "Nav",
  keys: ["g h"],
  run: () => {},
};

afterEach(() => resetAllShortcuts());

describe("chordFromEvent", () => {
  it("records modifier chords by physical key", () => {
    expect(chordFromEvent(press({ key: "k", code: "KeyK", metaKey: true }), true)).toBe("mod+k");
    expect(chordFromEvent(press({ key: "“", code: "BracketLeft", altKey: true }), true)).toBe(
      "alt+[",
    );
    expect(
      chordFromEvent(press({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }), false),
    ).toBe("mod+shift+k");
  });

  it("records plain keys and symbols as typed", () => {
    expect(chordFromEvent(press({ key: "c", code: "KeyC" }))).toBe("c");
    expect(chordFromEvent(press({ key: "H", code: "KeyH", shiftKey: true }))).toBe("shift+h");
    expect(chordFromEvent(press({ key: "?", code: "Slash", shiftKey: true }))).toBe("?");
    expect(chordFromEvent(press({ key: "Escape", code: "Escape", shiftKey: true }))).toBe(
      "shift+escape",
    );
  });

  it("ignores lone modifiers", () => {
    expect(chordFromEvent(press({ key: "Shift", code: "ShiftLeft", shiftKey: true }))).toBeNull();
  });
});

describe("shortcut overrides", () => {
  it("replaces, persists and resets a command's shortcut", () => {
    setShortcut("go.home", ["mod+1"]);
    expect(keysFor(command)).toEqual(["mod+1"]);
    expect(isCustomized("go.home")).toBe(true);
    expect(JSON.parse(localStorage.getItem("orbit.settings") ?? "{}").shortcuts).toEqual({
      "go.home": ["mod+1"],
    });
    expect(withOverrides([command])[0]?.keys).toEqual(["mod+1"]);

    resetShortcut("go.home");
    expect(keysFor(command)).toEqual(["g h"]);
  });
});
