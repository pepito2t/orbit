import { render, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TelegramChat } from "../bindings";
import { TelegramAvatar } from "./TelegramAvatar";
import { PHOTO_RETRY_MS } from "./telegram";

afterEach(() => {
  clearMocks();
  vi.restoreAllMocks();
});

const chat = (id: number, photo: string | null): TelegramChat => ({
  id,
  name: "Ana Lima",
  last: null,
  unread: 0,
  muted: false,
  photo,
  read_outbox: 0,
  presence: null,
});

const PHOTO = "data:image/jpeg;base64,AAAA";

describe("TelegramAvatar", () => {
  it("asks for the chat's photo by its exact id and shows it", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return PHOTO;
    });
    const { container } = render(() => (
      <TelegramAvatar chat={chat(-1001234567890, "6012345678901234567")} size={32} />
    ));
    await waitFor(() => expect(container.querySelector(`img[src="${PHOTO}"]`)).toBeTruthy());
    expect(calls).toEqual([
      ["telegram_photo", { chat: -1001234567890, photo: "6012345678901234567" }],
    ]);
  });

  it("shows the initials without asking when there is no photo", async () => {
    const calls: unknown[] = [];
    mockIPC((command) => {
      calls.push(command);
      return PHOTO;
    });
    const { getByText } = render(() => <TelegramAvatar chat={chat(8, null)} size={32} />);
    expect(getByText("AL")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual([]);
  });

  it("asks again for a failed photo once the list reloads after a while", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let failing = true;
    let asked = 0;
    mockIPC(() => {
      asked += 1;
      if (failing) throw new Error("Telegram unreachable");
      return PHOTO;
    });
    const first = render(() => <TelegramAvatar chat={chat(9, "555")} size={32} />);
    await waitFor(() => expect(asked).toBe(1));
    expect(first.getByText("AL")).toBeTruthy();
    first.unmount();

    failing = false;
    const soon = render(() => <TelegramAvatar chat={chat(9, "555")} size={32} />);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(asked).toBe(1);
    expect(soon.getByText("AL")).toBeTruthy();
    soon.unmount();

    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + PHOTO_RETRY_MS);
    const later = render(() => <TelegramAvatar chat={chat(9, "555")} size={32} />);
    await waitFor(() => expect(later.container.querySelector(`img[src="${PHOTO}"]`)).toBeTruthy());
    expect(asked).toBe(2);
  });
});
