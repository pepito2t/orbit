import { commands } from "../bindings";
import { t } from "../i18n";
import { showOrNavigate } from "./layout";
import { openMeetingNote } from "./meeting-notes";
import { showError, updateLayout } from "./state";
import { loadWebApps } from "./web-apps";

/** A meeting to join, with what is known about its event (notes can hang off it). */
export interface Meeting {
  url: string;
  eventId?: string | null;
  title?: string | null;
}

/**
 * The one way Orbit joins a meeting. Google Meet opens in Orbit's "Google Meet" web app unless
 * the user prefers the browser or the platform can't use the camera there; other links go to
 * the browser. Then the event's notes open beside it, unless turned off in Settings. Rejects
 * when the link can't be opened.
 */
export async function joinMeeting(meeting: Meeting): Promise<void> {
  const app = await commands.joinMeeting(meeting.url);
  if (app) {
    await loadWebApps();
    // Joining again must not turn the note pane, focused since the first join, into Meet.
    updateLayout((current) => showOrNavigate(current, { type: "web", id: app.id }));
  }
  if (meeting.eventId) await openNotesOnJoin(meeting.eventId);
}

async function openNotesOnJoin(eventId: string): Promise<void> {
  try {
    if (!(await commands.meetingSettings()).notes) return;
    const event = await commands.calendarEvent(eventId);
    if (event) await openMeetingNote(event);
  } catch (failure) {
    showError(failure, t("Couldn't open the meeting notes."));
  }
}
