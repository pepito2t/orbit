import { commands, type EventView } from "../bindings";
import { t } from "../i18n";
import { setCalendarAccount, setEventToShow, setInvitationsOnly } from "./calendar";
import { navigate } from "./layout";
import { showError, updateLayout } from "./state";

/** Opens the calendar on an event, with its details. */
export const showEvent = (event: EventView): void => {
  // Either filter could hide it.
  setInvitationsOnly(false);
  setCalendarAccount(null);
  setEventToShow(event);
  updateLayout((current) => navigate(current, { type: "module", module: "calendar" }));
};

export const openEvent = async (id: string): Promise<void> => {
  try {
    const event = await commands.calendarEvent(id);
    if (event) showEvent(event);
    else updateLayout((current) => navigate(current, { type: "module", module: "calendar" }));
  } catch (failure) {
    showError(failure, t("Couldn't open the event."));
  }
};
