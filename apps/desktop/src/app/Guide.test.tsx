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
    expect(await screen.findByText("Ton projet Google Cloud")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Créer un projet/ }));
    await waitFor(() => expect(opened).toEqual(["https://console.cloud.google.com/projectcreate"]));

    const next = screen.getByRole("button", { name: /Suivant/ });
    fireEvent.keyDown(next, { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("button", { name: /Suivant/ }), { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("tab", { name: /Étape 4/ }));
    expect(await screen.findByText("Ajoute les autorisations")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Copier les deux adresses/ }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        "https://mail.google.com/\nhttps://www.googleapis.com/auth/calendar",
      ),
    );
    expect(await screen.findByRole("button", { name: /Copié/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Étape 9/ }));
    fireEvent.click(await screen.findByRole("button", { name: /C'est parti/ }));
    await waitFor(() => expect(guideId()).toBeNull());
  });
});
