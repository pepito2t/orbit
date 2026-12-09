import { commands } from "../bindings";
import { t } from "../i18n";
import { openMeetingNote } from "./meeting-notes";
import { showError } from "./state";

/** A meeting to join, with what is known about its event (notes can hang off it). */
export interface Meeting {
  url: string;
  eventId?: string | null;
  title?: string | null;
}

/**
 * The one way Orbit joins a meeting: the link opens in the browser, then the event's notes open
 * beside it, unless turned off in Settings. Rejects when the link can't be opened.
 */
export async function joinMeeting(meeting: Meeting): Promise<void> {
  await commands.joinMeeting(meeting.url);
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
