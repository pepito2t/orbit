import { commands } from "../bindings";
import { t } from "../i18n";
import { settingAt } from "../settings/settings-file";
import { openMeetingNote } from "./meeting-notes";
import { showError } from "./state";

export const MEETING_NOTES_ON = "calendar.meetingNotes.enabled";
export const MEETING_NOTES_FOLDER = "calendar.meetingNotes.folder";

/** Joining a meeting opens its notes unless turned off. */
export const meetingNotesOn = (): boolean => settingAt(MEETING_NOTES_ON) !== false;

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
    if (!meetingNotesOn()) return;
    const event = await commands.calendarEvent(eventId);
    if (event) await openMeetingNote(event);
  } catch (failure) {
    showError(failure, t("Couldn't open the meeting notes."));
  }
}
