import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { settingAt } from "../settings/settings-file";
import {
  MEETINGS_OPEN_IN,
  meetingsInOrbit,
  setMeetingsInOrbit,
  startInstantMeeting,
  toggleMeetingFloat,
  videoProvider,
} from "./meetings";
import { dismissToast, toast } from "./state";

const LINK = "https://meet.google.com/abc-defg-hij";

afterEach(() => {
  clearMocks();
  dismissToast();
});

describe("meetings", () => {
  it("opens Meet in Orbit unless the browser is chosen", () => {
    mockIPC(() => null);
    setMeetingsInOrbit(false);
    expect(settingAt(MEETINGS_OPEN_IN)).toBe("browser");
    expect(meetingsInOrbit()).toBe(false);
    setMeetingsInOrbit(true);
    expect(meetingsInOrbit()).toBe(true);
  });

  it("starts a meeting now, then joins it from the toast", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return command === "start_instant_meeting" ? LINK : null;
    });
    await startInstantMeeting();
    expect(calls[0]).toEqual(["start_instant_meeting", { title: "Instant meeting" }]);
    const shown = toast();
    expect(shown?.tone).toBe("success");
    const join = shown?.actions?.find((action) => action.label === "Join");
    join?.run();
    await vi.waitFor(() => expect(calls).toContainEqual(["join_meeting", { url: LINK }]));
  });

  it("says why a meeting couldn't start", async () => {
    mockIPC((command) => {
      if (command === "start_instant_meeting")
        throw { kind: "invalid", message: "Connect a Google calendar to start a meeting." };
      return null;
    });
    await startInstantMeeting();
    expect(toast()?.tone).toBe("error");
    expect(toast()?.message).toBe("Connect a Google calendar to start a meeting.");
  });

  it("floats the meeting window through the backend", async () => {
    const calls: string[] = [];
    mockIPC((command) => {
      calls.push(command);
      return null;
    });
    toggleMeetingFloat();
    await vi.waitFor(() => expect(calls).toContain("toggle_meeting_float"));
  });
});

describe("video providers", () => {
  it("names the service behind a link", () => {
    expect(videoProvider(LINK)).toBe("Google Meet");
    expect(videoProvider("https://acme.zoom.us/j/123")).toBe("Zoom");
    expect(videoProvider("https://teams.microsoft.com/l/meetup-join/x")).toBe("Microsoft Teams");
  });
});
