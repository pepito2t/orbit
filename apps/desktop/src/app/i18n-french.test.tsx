import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { setLanguage } from "../i18n";
import { HomeView } from "./HomeView";
import { relativeTime, timeGroup } from "./time-groups";

afterEach(() => {
  setLanguage("system");
  clearMocks();
});

describe("French interface", () => {
  it("renders the Home empty state in French", async () => {
    setLanguage("fr");
    mockIPC((command) => (command === "home_feed" ? [] : null));
    render(() => <HomeView paneIndex={0} focused={false} />);
    await screen.findByText("Tout est traité. Rien de neuf ici.");
    expect(screen.getByText("Ce qui a changé")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Toute l'activité" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Non lu" })).toBeTruthy());
  });

  it("words relative times and day groups in French", () => {
    setLanguage("fr");
    const now = new Date(2026, 11, 7, 20, 0);
    expect(relativeTime(new Date(2026, 11, 7, 19, 59, 30), now)).toBe("à l'instant");
    expect(relativeTime(new Date(2026, 11, 7, 19, 30), now)).toBe("il y a 30 minutes");
    expect(relativeTime(new Date(2026, 11, 6, 20), now)).toBe("hier");
    expect(timeGroup(new Date(2026, 11, 6, 23), now)).toBe("Hier");
    expect(timeGroup(new Date(2026, 11, 3, 10), now)).toBe("La semaine dernière");
    expect(timeGroup(new Date(2026, 10, 26, 10), now)).toBe("Jeudi 26 novembre");
    setLanguage("en");
    expect(relativeTime(new Date(2026, 11, 6, 20), now)).toBe("yesterday");
  });
});
