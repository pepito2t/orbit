import { commands } from "../bindings";
import { t } from "../i18n";
import { settingAt, writeSetting } from "../settings/settings-file";
import { copyText } from "../ui/clipboard";
import { notifyDataChanged } from "./blocks";
import { openMeetingNote } from "./meeting-notes";
import { showError, showToast } from "./state";

export const MEETING_NOTES_ON = "calendar.meetingNotes.enabled";
export const MEETING_NOTES_FOLDER = "calendar.meetingNotes.folder";
export const MEETINGS_OPEN_IN = "calendar.meetings.openIn";

/** Joining a meeting opens its notes unless turned off. */
export const meetingNotesOn = (): boolean => settingAt(MEETING_NOTES_ON) !== false;

/** Google Meet opens in an Orbit window unless the browser is chosen (ADR 0045). */
export const meetingsInOrbit = (): boolean => settingAt(MEETINGS_OPEN_IN) !== "browser";

export const setMeetingsInOrbit = (inOrbit: boolean): void =>
  writeSetting(MEETINGS_OPEN_IN, inOrbit ? "orbit" : "browser");

/** WebKitGTK can't hold a call: on Linux, meetings always open in the browser. */
export const IN_APP_MEETINGS =
  typeof navigator !== "undefined" && !/Linux/.test(navigator.userAgent);

/** The service behind a video-call link, for its label. */
export function videoProvider(url: string): string {
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  })();
  if (host === "zoom.us" || host.endsWith(".zoom.us")) return "Zoom";
  if (host === "teams.microsoft.com" || host === "teams.live.com") return "Microsoft Teams";
  return "Google Meet";
}

/** A meeting to join, with what is known about its event (notes can hang off it). */
export interface Meeting {
  url: string;
  eventId?: string | null;
  title?: string | null;
}

/**
 * The one way Orbit joins a meeting: Meet opens in Orbit's meeting window (or the browser),
 * then the event's notes open beside it, unless turned off in Settings. Rejects when the link
 * can't be opened.
 */
export async function joinMeeting(meeting: Meeting): Promise<void> {
  await commands.joinMeeting(meeting.url);
  if (meeting.eventId) await openNotesOnJoin(meeting.eventId);
}

async function openNotesOnJoin(eventId: string): Promise<void> {
  try {
    if (!meetingNotesOn()) return;
    const event = await commands.calendarEvent(eventId);
    if (event) await openMeetingNote(event);
  } catch (failure) {
    showError(failure, t("Couldn't open the meeting notes."));
  }
}

/** A Google Meet starting now: its link is copied, and the toast offers to join. */
export async function startInstantMeeting(): Promise<void> {
  let url: string;
  try {
    url = await commands.startInstantMeeting(t("Instant meeting"));
  } catch (failure) {
    showError(failure, t("Couldn't start a meeting."));
    return;
  }
  notifyDataChanged();
  const copied = await copyText(url);
  showToast(copied ? t("Meeting link copied") : t("Meeting ready: {url}", { url }), "success", {
    actions: [
      {
        label: t("Join"),
        run: () =>
          void joinMeeting({ url }).catch((failure: unknown) =>
            showError(failure, t("Couldn't open the link.")),
          ),
      },
    ],
  });
}

export function toggleMeetingFloat(): void {
  commands
    .toggleMeetingFloat()
    .catch((failure: unknown) => showError(failure, t("Couldn't float the meeting window.")));
}
