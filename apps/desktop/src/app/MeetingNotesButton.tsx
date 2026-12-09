import NotebookPen from "lucide-solid/icons/notebook-pen";
import { createResource, type JSX } from "solid-js";
import { commands, type EventView } from "../bindings";
import { t } from "../i18n";
import { smallButton } from "../ui/inputs";
import { dataVersion, ready } from "./blocks";
import { openMeetingNote } from "./meeting-notes";
import { showError } from "./state";

export const MEETING_NOTES_KEY = "o";

export function openEventNotes(event: EventView): void {
  openMeetingNote(event).catch((failure: unknown) =>
    showError(failure, t("Couldn't open the meeting notes.")),
  );
}

/** "Meeting notes" when the event has some, "Add notes" before. */
export function MeetingNotesButton(props: { event: EventView }): JSX.Element {
  const [note] = createResource(
    () => ({ id: props.event.id, version: dataVersion() }),
    ({ id }) => commands.meetingNote(id),
  );
  const label = () => (ready(note) ? t("Meeting notes") : t("Add notes"));
  return (
    <button
      type="button"
      title={`${label()} (${MEETING_NOTES_KEY})`}
      onClick={() => openEventNotes(props.event)}
      class={smallButton}
    >
      <NotebookPen size={12} /> {label()}
    </button>
  );
}
