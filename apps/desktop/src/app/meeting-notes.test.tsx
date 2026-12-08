import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Block, EventView } from "../bindings";
import { editorExtensions } from "../editor/extensions";
import { currentRoute, initialLayout } from "./layout";
import { meetingNoteDraft } from "./meeting-notes";
import { joinMeeting } from "./meetings";
import { layout, updateLayout } from "./state";

const event = (overrides: Partial<EventView> = {}): EventView => ({
  calendar_id: "c",
  calendar_name: "Work",
  color: null,
  account_id: "a",
  id: "standup_20261209T090000Z",
  title: "Standup",
  description: null,
  location: null,
  start: new Date(2026, 11, 9, 9, 0).toISOString(),
  end: new Date(2026, 11, 9, 9, 15).toISOString(),
  all_day: false,
  start_date: null,
  end_date: null,
  link: "https://calendar.google.com/event?eid=1",
  editable: true,
  declined: false,
  recurring: true,
  series_id: "standup",
  response: null,
  attendees: [
    {
      email: "ada@example.com",
      name: "Ada *Lovelace*",
      response: "accepted",
      organizer: true,
      is_self: false,
    },
    {
      email: "bob@example.com",
      name: null,
      response: "needsAction",
      organizer: false,
      is_self: true,
    },
  ],
  meet: "https://meet.google.com/abc-defg-hij",
  reminders: null,
  busy: true,
  color_id: null,
  private: false,
  repeat: null,
  google: true,
  can_respond: true,
  ...overrides,
});

describe("meeting note template", () => {
  it("names the occurrence and lists when, who and where, then empty sections", () => {
    const draft = meetingNoteDraft(event());
    expect(draft.title).toBe("Standup — 2026-12-09");
    expect(draft.markdown).toBe(
      [
        "- When: 2026-12-09 · 09:00 – 09:15",
        "- Attendees: Ada \\*Lovelace\\*, bob@example.com",
        "- Event: <https://calendar.google.com/event?eid=1>",
        "- Call: <https://meet.google.com/abc-defg-hij>",
        "",
        "## Notes",
        "",
        "## Action items",
        "",
        "- [ ] ",
      ].join("\n"),
    );
  });

  it("leaves out what the event doesn't have", () => {
    const draft = meetingNoteDraft(
      event({
        title: " ",
        attendees: [],
        link: null,
        meet: null,
        all_day: true,
        start_date: "2026-12-10",
      }),
    );
    expect(draft.title).toBe("(untitled) — 2026-12-10");
    expect(draft.markdown.split("\n")[0]).toBe("- When: 2026-12-10 · All day");
    expect(draft.markdown).not.toContain("Attendees");
    expect(draft.markdown).not.toContain("Call");
  });

  it("survives the editor: the empty task and the links stay", () => {
    const element = document.createElement("div");
    const editor = new Editor({
      element,
      extensions: editorExtensions({ loroDoc: null, wikiTargets: new Map() }),
    });
    editor.commands.setContent(meetingNoteDraft(event()).markdown, { contentType: "markdown" });
    const out = editor.getMarkdown();
    editor.destroy();
    expect(out).toContain("## Action items");
    expect(out).toContain("- [ ]");
    expect(out).toContain("https://meet.google.com/abc-defg-hij");
    expect(out).toContain("Ada \\*Lovelace\\*");
  });
});

describe("joining a meeting", () => {
  let created: string[] = [];
  let notesOn = true;
  const note: Block = {
    id: "note-1",
    kind: "doc",
    title: "Standup — 2026-12-09",
    created_at: "",
    updated_at: "",
    archived_at: null,
    done_at: null,
  };

  beforeEach(() => {
    created = [];
    notesOn = true;
    updateLayout(() => initialLayout());
    mockIPC((command, args) => {
      if (command === "join_meeting")
        return { id: "meet", name: "Google Meet", url: "", icon: null };
      if (command === "web_apps") return [{ id: "meet", name: "Google Meet", url: "", icon: null }];
      if (command === "meeting_settings")
        return { in_orbit: true, supported: true, notes: notesOn };
      if (command === "calendar_event") return event();
      if (command === "create_meeting_note") {
        created.push((args as { eventId: string }).eventId);
        return note;
      }
      return null;
    });
  });
  afterEach(() => clearMocks());

  const routes = () => layout.panes.map((pane) => currentRoute(pane));

  it("opens Meet, then the event's notes beside it, once", async () => {
    const meeting = { url: "https://meet.google.com/abc-defg-hij", eventId: event().id };
    await joinMeeting(meeting);
    expect(created).toEqual(["standup_20261209T090000Z"]);
    expect(routes()).toEqual([
      { type: "web", id: "meet" },
      { type: "block", id: "note-1" },
    ]);
    expect(layout.focused).toBe(1);

    await joinMeeting(meeting);
    expect(routes()).toEqual([
      { type: "web", id: "meet" },
      { type: "block", id: "note-1" },
    ]);
    expect(layout.focused).toBe(1);
  });

  it("opens no notes when the setting is off", async () => {
    notesOn = false;
    await joinMeeting({ url: "https://meet.google.com/abc-defg-hij", eventId: event().id });
    expect(created).toEqual([]);
    expect(routes()).toEqual([{ type: "web", id: "meet" }]);
  });
});
