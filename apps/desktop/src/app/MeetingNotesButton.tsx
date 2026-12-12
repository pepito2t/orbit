import type { EventView } from "../bindings";
import { t } from "../i18n";
import { openMeetingNote } from "./meeting-notes";
import { showError } from "./state";

export const MEETING_NOTES_KEY = "o";

export function openEventNotes(event: EventView): void {
  openMeetingNote(event).catch((failure: unknown) =>
    showError(failure, t("Couldn't open the meeting notes.")),
  );
}
