import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { NotificationSettings_Serialize } from "../bindings";
import { NOTIFICATION_KINDS, NotificationSettingsPanel } from "./NotificationSettings";

afterEach(() => {
  clearMocks();
  localStorage.clear();
});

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
  paused_until: null,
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

    fireEvent.click(screen.getByRole("switch", { name: /Hold everything overnight/ }));
    await waitFor(() => expect(saved.at(-1)?.quiet_hours.enabled).toBe(true));

    fireEvent.click(screen.getByRole("switch", { name: /Desktop notifications/ }));
    await waitFor(() => expect(saved.at(-1)?.do_not_disturb).toBe(true));
    const sound = screen.getByRole("switch", { name: /A single soft tone/ });
    const soundWasOn = (sound as HTMLInputElement).checked;
    fireEvent.click(sound);
    await waitFor(() =>
      expect(saved.at(-1)?.rules.every((rule) => rule.sound === !soundWasOn)).toBe(true),
    );
  });

  it("switches the weekly digest off and on from its card", async () => {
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

    const card = await screen.findByRole("region", { name: "Digest" });
    expect(within(card).getByText("Mon 08:00")).toBeTruthy();
    const digest = within(card).getByRole("switch", { name: "Weekly digest" });
    expect((digest as HTMLInputElement).checked).toBe(true);
    fireEvent.click(digest);
    await waitFor(() =>
      expect(saved.at(-1)?.rules.find((rule) => rule.kind === "system.digest")?.delivery).toBe(
        "muted",
      ),
    );
    fireEvent.click(digest);
    await waitFor(() =>
      expect(saved.at(-1)?.rules.find((rule) => rule.kind === "system.digest")?.delivery).toBe(
        "system",
      ),
    );
  });

  it("sets a whole service to mentions only, and mutes everything for an hour", async () => {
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

    const forges = await screen.findByRole("group", { name: "Forges notifications" });
    expect(within(forges).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(within(forges).getByRole("button", { name: "Mentions" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const forgeOn = saved[0]?.rules
      .filter((rule) => rule.kind.startsWith("forge.") && rule.delivery === "system")
      .map((rule) => rule.kind);
    expect(forgeOn).toEqual(["forge.review_requested", "forge.mentioned", "forge.assigned"]);
    expect(saved[0]?.rules.find((rule) => rule.kind === "mail.other")?.delivery).toBe("system");
    expect(
      within(forges).getByRole("button", { name: "Mentions" }).getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Mute for an hour" }));
    await waitFor(() => expect(saved.at(-1)?.paused_until).toBeGreaterThan(Date.now()));
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await waitFor(() => expect(saved.at(-1)?.paused_until).toBeNull());
  });

  it("keeps only the messages to you when WhatsApp is set to mentions", async () => {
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
    const whatsapp = await screen.findByRole("group", { name: "WhatsApp notifications" });
    fireEvent.click(within(whatsapp).getByRole("button", { name: "Mentions" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const delivery = (kind: string) => saved[0]?.rules.find((rule) => rule.kind === kind)?.delivery;
    expect(delivery("whatsapp.direct")).toBe("system");
    expect(delivery("whatsapp.message")).toBe("muted");
    expect(delivery("telegram.message")).toBe("system");
  });

  it("reads Mail as All while Mail in Other stays off, and leaves it alone", async () => {
    const saved: NotificationSettings_Serialize[] = [];
    const otherOff = {
      ...settings,
      rules: settings.rules.map((rule) =>
        rule.kind === "mail.other" ? { ...rule, delivery: "muted" as const } : rule,
      ),
    };
    mockIPC((command, args) => {
      if (command === "notification_settings") return otherOff;
      if (command === "mail_accounts") return [];
      if (command === "set_notification_settings") {
        saved.push((args as { settings: NotificationSettings_Serialize }).settings);
      }
      return null;
    });
    render(() => <NotificationSettingsPanel />);

    const mail = await screen.findByRole("group", { name: "Mail notifications" });
    expect(within(mail).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(within(mail).getByRole("button", { name: "Off" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    const mailRules = saved[0]?.rules.filter((rule) => rule.kind.startsWith("mail.")) ?? [];
    expect(mailRules.every((rule) => rule.delivery === "muted")).toBe(true);
    fireEvent.click(within(mail).getByRole("button", { name: "All" }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]?.rules.find((rule) => rule.kind === "mail.other")?.delivery).toBe("muted");
  });

  it("turns every badge off and brings the previous styles back", async () => {
    const saved: NotificationSettings_Serialize[] = [];
    mockIPC((command, args) => {
      if (command === "notification_settings") return settings;
      if (command === "mail_accounts") return [];
      if (command === "badge_counts") return { mail: 3 };
      if (command === "telegram_status") return { available: true, signed_in: true, unread: 5 };
      if (command === "set_notification_settings") {
        saved.push((args as { settings: NotificationSettings_Serialize }).settings);
      }
      return null;
    });
    render(() => <NotificationSettingsPanel />);

    expect(await screen.findByText("3 unread")).toBeTruthy();
    expect(await screen.findByText("5 unread")).toBeTruthy();

    const badges = await screen.findByRole("switch", { name: /Badges on the rail/ });
    fireEvent.click(badges);
    await waitFor(() =>
      expect(Object.values(saved.at(-1)?.badges ?? {}).every((style) => style === "none")).toBe(
        true,
      ),
    );
    fireEvent.click(badges);
    await waitFor(() => expect(saved.at(-1)?.badges).toEqual(settings.badges));
  });

  it("edits the quiet hours times from the popover", async () => {
    const saved: NotificationSettings_Serialize[] = [];
    mockIPC((command, args) => {
      if (command === "notification_settings")
        return { ...settings, quiet_hours: { ...settings.quiet_hours, enabled: true } };
      if (command === "mail_accounts") return [];
      if (command === "set_notification_settings") {
        saved.push((args as { settings: NotificationSettings_Serialize }).settings);
      }
      return null;
    });
    render(() => <NotificationSettingsPanel />);

    fireEvent.click(await screen.findByRole("button", { name: "Quiet hours, 20:00 to 08:00" }));
    fireEvent.click(await screen.findByRole("switch", { name: "All weekend" }));
    await waitFor(() => expect(saved.at(-1)?.quiet_hours.weekends).toBe(true));
  });
});
