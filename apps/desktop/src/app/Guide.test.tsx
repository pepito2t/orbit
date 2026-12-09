import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { APPS } from "./AppsSettings";
import { GuideDialog, guideId, openGuide } from "./Guide";
import { GUIDES } from "./guides";

afterEach(() => clearMocks());

describe("connection guides", () => {
  it("exist for every app that can be linked, and end on a success", () => {
    for (const app of APPS.filter((entry) => !entry.soon)) {
      const guide = GUIDES[app.guide ?? app.id];
      expect(guide, app.id).toBeTruthy();
      expect(guide?.steps.length, app.id).toBeGreaterThanOrEqual(2);
      expect(guide?.steps.at(-1)?.scene.kind, app.id).toBe("done");
    }
    for (const guide of Object.values(GUIDES)) {
      for (const step of guide.steps) {
        for (const link of step.links ?? []) expect(link.url).toMatch(/^https:\/\//);
      }
    }
  });

  it("renders several copy chips and copies the one clicked", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(() => <GuideDialog />);
    openGuide("orbit");
    expect(await screen.findByText("An OAuth App on GitHub")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy Homepage URL" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("http://localhost"));
    expect(screen.getAllByRole("button", { name: /^Copy / })).toHaveLength(3);
    expect(await screen.findAllByText("Copied")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Copy Application name" }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("Orbit"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Copy Application name" }).textContent).toContain(
        "Copied",
      ),
    );
    expect(screen.getAllByText("Copied")).toHaveLength(1);
  });

  it("walks through the steps with the arrows, opens links in the browser and copies", async () => {
    const opened: string[] = [];
    mockIPC((command, args) => {
      if (command === "open_external") opened.push((args as { url: string }).url);
      return null;
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(() => <GuideDialog />);
    openGuide("google");
    expect(await screen.findByText("Your Google Cloud project")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Create a project/ }));
    await waitFor(() => expect(opened).toEqual(["https://console.cloud.google.com/projectcreate"]));

    const next = screen.getByRole("button", { name: /Next/ });
    fireEvent.keyDown(next, { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("button", { name: /Next/ }), { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("tab", { name: /Step 4/ }));
    expect(await screen.findByText("Add the permissions")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Copy Scopes/ }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "https://mail.google.com/\nhttps://www.googleapis.com/auth/calendar\nhttps://www.googleapis.com/auth/drive.readonly",
      ),
    );
    expect(await screen.findByText("Copied")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Step 9/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Let's go/ }));
    await waitFor(() => expect(guideId()).toBeNull());
  });
});
