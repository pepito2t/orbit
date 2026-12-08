import { commands } from "../bindings";
import { loadWebApps, openWebApp } from "./web-apps";

/** A meeting to join, with what is known about its event (notes can hang off it). */
export interface Meeting {
  url: string;
  eventId?: string | null;
  title?: string | null;
}

/**
 * The one way Orbit joins a meeting. Google Meet opens in Orbit's "Google Meet" web app unless
 * the user prefers the browser or the platform can't use the camera there; other links go to
 * the browser. Rejects when the link can't be opened.
 */
export async function joinMeeting(meeting: Meeting): Promise<void> {
  const app = await commands.joinMeeting(meeting.url);
  if (!app) return;
  await loadWebApps();
  openWebApp(app.id);
}
