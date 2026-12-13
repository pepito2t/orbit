import { render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { DownloadEvent } from "@tauri-apps/plugin-updater";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const plugin = vi.hoisted(() => ({ check: vi.fn(), relaunch: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: plugin.check }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: plugin.relaunch }));

const contributors = [
  { login: "pepito2t", avatar: null, profile_url: "https://github.com/pepito2t" },
];

function fakeUpdate(download: (onEvent: (event: DownloadEvent) => void) => Promise<void>) {
  return { version: "0.2.0", close: vi.fn(async () => {}), downloadAndInstall: vi.fn(download) };
}

/** Fresh modules per test: the update state lives at module level, like in the app. */
async function load() {
  vi.resetModules();
  const updates = await import("./updates");
  const state = await import("./state");
  return { ...updates, ...state };
}

beforeEach(() => {
  vi.resetModules();
  mockIPC((command) => {
    if (command === "app_info")
      return { version: "0.1.0", database_path: "/o.db", executable_path: "/o", updates: true };
    if (command === "contributors") return contributors;
    return null;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  clearMocks();
  plugin.check.mockReset();
  plugin.relaunch.mockReset();
  vi.restoreAllMocks();
});

describe("updates", () => {
  it("offers a new version with Update and Later; dismissing stops the startup nag", async () => {
    plugin.check.mockResolvedValue(fakeUpdate(async () => {}));
    const app = await load();
    await app.checkForUpdates({ quiet: true });
    expect(app.toast()?.message).toBe("Orbit 0.2.0 is available");
    const actions = app.toast()?.actions ?? [];
    expect(actions.map((action) => action.label)).toEqual(["Update", "Later"]);

    actions[1]?.run();
    expect(app.toast()).toBeNull();
    expect(localStorage.getItem("orbit.update.dismissed")).toBe("0.2.0");
    await app.checkForUpdates({ quiet: true });
    expect(app.toast()).toBeNull();
    await app.checkForUpdates({ quiet: false });
    expect(app.toast()?.message).toBe("Orbit 0.2.0 is available");
  });

  it("shows the download progress, then restarts", async () => {
    const seen: (number | null | undefined)[] = [];
    let app: Awaited<ReturnType<typeof load>> | undefined;
    plugin.check.mockResolvedValue(
      fakeUpdate(async (onEvent) => {
        onEvent({ event: "Started", data: { contentLength: 200 } });
        seen.push(app?.toast()?.progress);
        onEvent({ event: "Progress", data: { chunkLength: 100 } });
        seen.push(app?.toast()?.progress);
        onEvent({ event: "Progress", data: { chunkLength: 100 } });
        seen.push(app?.toast()?.progress);
        onEvent({ event: "Finished" });
      }),
    );
    app = await load();
    await app.checkForUpdates({ quiet: false });
    app.toast()?.actions?.[0]?.run();
    await waitFor(() => expect(plugin.relaunch).toHaveBeenCalledOnce());
    expect(seen).toEqual([null, 50, 100]);
    expect(app.toast()?.message).toBe("Restarting Orbit…");
  });

  it("writes the pending saves before restarting", async () => {
    const order: string[] = [];
    plugin.check.mockResolvedValue(fakeUpdate(async () => {}));
    plugin.relaunch.mockImplementation(async () => {
      order.push("relaunch");
    });
    const app = await load();
    const { pendingSaves } = await import("./pending-saves");
    pendingSaves.add(async () => {
      order.push("save");
    });
    await app.checkForUpdates({ quiet: false });
    app.toast()?.actions?.[0]?.run();
    await waitFor(() => expect(order).toEqual(["save", "relaunch"]));
  });

  it("says what failed, and keeps the update on offer", async () => {
    plugin.check.mockRejectedValueOnce(new Error("offline"));
    const app = await load();
    await app.checkForUpdates({ quiet: true });
    expect(app.toast()).toBeNull();
    plugin.check.mockRejectedValueOnce(new Error("offline"));
    await app.checkForUpdates({ quiet: false });
    expect(app.toast()).toMatchObject({ tone: "error" });
    expect(app.toast()?.message).toMatch(/^Couldn't check for updates\./);

    plugin.check.mockResolvedValue(
      fakeUpdate(async () => {
        throw new Error("bad signature");
      }),
    );
    await app.checkForUpdates({ quiet: false });
    await app.installUpdate();
    expect(app.toast()?.message).toMatch(/^Couldn't install the update\./);
    expect(app.updateState()).toEqual({ phase: "available", version: "0.2.0" });
    expect(plugin.relaunch).not.toHaveBeenCalled();
  });

  it("never looks in a build without updates", async () => {
    mockIPC((command) =>
      command === "app_info"
        ? { version: "0.1.0", database_path: "/o.db", executable_path: "/o", updates: false }
        : null,
    );
    const app = await load();
    await app.checkForUpdates({ quiet: false });
    expect(plugin.check).not.toHaveBeenCalled();
    expect(app.updateState()).toEqual({ phase: "idle" });
  });
});

describe("Settings › About", () => {
  it("checks on opening, with a spinner, then offers the update and shows its progress", async () => {
    let finish: () => void = () => {};
    let answer: (update: unknown) => void = () => {};
    plugin.check.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { AboutSettings } = await import("./AboutSettings");
    render(() => <AboutSettings />);
    expect(await screen.findByText("Orbit 0.1.0")).toBeTruthy();
    expect(
      ((await screen.findByRole("button", { name: "Checking for updates…" })) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    const user = userEvent.setup();
    answer(
      fakeUpdate(async (onEvent) => {
        onEvent({ event: "Started", data: { contentLength: 100 } });
        onEvent({ event: "Progress", data: { chunkLength: 40 } });
        await new Promise<void>((resolve) => (finish = resolve));
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Update to 0.2.0" }));
    expect(await screen.findByText("40%")).toBeTruthy();
    finish();
    await waitFor(() => expect(plugin.relaunch).toHaveBeenCalledOnce());
  });

  it("lists contributors, with a quiet retry when offline", async () => {
    let calls = 0;
    mockIPC((command) => {
      if (command === "app_info")
        return { version: "0.1.0", database_path: "/o.db", executable_path: "/o", updates: false };
      if (command !== "contributors") return null;
      calls += 1;
      if (calls === 1) throw { kind: "Internal" };
      return contributors;
    });
    const { AboutSettings } = await import("./AboutSettings");
    render(() => <AboutSettings />);
    expect(await screen.findByText("This build doesn't look for updates.")).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Contributors" }));
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "pepito2t" })).toBeTruthy();
  });
});
