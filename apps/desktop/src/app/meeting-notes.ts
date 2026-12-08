import { commands, type EventView } from "../bindings";
import { t } from "../i18n";
import { notifyDataChanged } from "./blocks";
import { eventDay, timeRange } from "./calendar";
import { showBeside } from "./layout";
import { updateLayout } from "./state";

export interface MeetingNoteDraft {
  title: string;
  markdown: string;
}

// Names and titles come from other people's invitations: never let them become Markdown.
const escapeMarkdown = (text: string): string => text.replace(/[\\`*_[\]<>#|~!]/g, "\\$&");

/** "<title> — <day>", then when, who and where, then empty Notes and Action items. */
export function meetingNoteDraft(event: EventView): MeetingNoteDraft {
  const day = eventDay(event);
  const people = event.attendees
    .map((person) => escapeMarkdown(person.name || person.email))
    .join(", ");
  const header = [
    `- ${t("When")}: ${day} · ${timeRange(event)}`,
    ...(people ? [`- ${t("Attendees")}: ${people}`] : []),
    ...(event.link ? [`- ${t("Event")}: <${event.link}>`] : []),
    ...(event.meet ? [`- ${t("Call")}: <${event.meet}>`] : []),
  ];
  return {
    title: `${event.title.trim() || t("(untitled)")} — ${day}`,
    markdown: [...header, "", `## ${t("Notes")}`, "", `## ${t("Action items")}`, "", "- [ ] "].join(
      "\n",
    ),
  };
}

/** Opens the event's notes beside what is on screen, creating them the first time. */
export async function openMeetingNote(event: EventView): Promise<void> {
  const draft = meetingNoteDraft(event);
  const note = await commands.createMeetingNote(event.id, draft.title, draft.markdown);
  notifyDataChanged();
  updateLayout((current) => showBeside(current, { type: "block", id: note.id }));
}
