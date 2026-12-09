import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { NotificationSettings_Serialize } from "../bindings";
import { NOTIFICATION_KINDS, NotificationSettingsPanel } from "./NotificationSettings";

afterEach(() => clearMocks());

const settings: NotificationSettings_Serialize = {
  rules: NOTIFICATION_KINDS.map((kind) => ({ kind, delivery: "system", sound: false })),
  do_not_disturb: false,
  muted_accounts: [],
  vip: [],
  muted_senders: [],
  badges: {
    mail: "number",
    calendar: "number",
    tasks: "number",
    forges: "number",
    agent: "dot",
  },
  summary_hour: 9,
  quiet_hours: {
    enabled: false,
    from: 1200,
    to: 480,
    weekends: false,
    allow_vip: true,
    allow_calendar: true,
  },
};

describe("notification settings", () => {
  it("saves a kind's delivery, a VIP and quiet hours", async () => {
    const saved: NotificationSettings_Serialize[] = [];
    mockIPC((command, args) => {
      if (command === "notification_settings") return settings;
      if (command === "mail_accounts") return [];
      if (command === "set_notification_settings") {
        saved.push((args as { settings: NotificationSettings_Serialize }).settings);
      }
      return null;
    });
    render(() => <NotificationSettingsPanel />);

    const merged = await screen.findByRole("combobox", { name: "Merged pull requests" });
    expect(screen.queryByRole("option", { name: "In Orbit" })).toBeNull();
    fireEvent.change(merged, { target: { value: "muted" } });
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.rules.find((rule) => rule.kind === "forge.merged")?.delivery).toBe("muted");

    fireEvent.input(screen.getByRole("textbox", { name: "VIP" }), {
      target: { value: "Boss@X.ch" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Add" })[0] as HTMLElement);
    await waitFor(() => expect(saved.at(-1)?.vip).toEqual(["boss@x.ch"]));

    fireEvent.click(screen.getAllByRole("checkbox", { name: "Quiet hours" })[0] as HTMLElement);
    await waitFor(() => expect(saved.at(-1)?.quiet_hours.enabled).toBe(true));
  });
});
