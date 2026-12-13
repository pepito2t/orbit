import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { type JSX, Show } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { initialLayout } from "./layout";
import { MessagesTitle } from "./MessagesTitle";
import { isMessages } from "./messages";
import { Rail } from "./Rail";
import { activeRoute, updateLayout } from "./state";
import { openTelegramChat, telegramChat } from "./telegram";

afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
  clearMocks();
});

function signIn(apps: { whatsapp: boolean; telegram: boolean }): void {
  mockIPC(
    (command) => {
      if (command === "whatsapp_status")
        return { signed_in: apps.whatsapp, pairing: null, unread: 3 };
      if (command === "telegram_status")
        return { available: true, signed_in: apps.telegram, unread: 2 };
      if (command === "forge_accounts") return [];
      return 0;
    },
    { shouldMockEvents: true },
  );
  updateLayout(() => initialLayout());
}

const shownModule = () => {
  const route = activeRoute();
  return route?.type === "module" ? route.module : undefined;
};

/** The rail beside the Messages sidebar title, as the app lays them out. */
function MessagesShell(): JSX.Element {
  return (
    <>
      <Rail activeModule={shownModule()} />
      <Show when={isMessages(shownModule()) && shownModule()}>
        {(app) => <MessagesTitle current={app() as "whatsapp" | "telegram"} />}
      </Show>
    </>
  );
}

const messagesButton = () => screen.getByRole("button", { name: /^Messages/ });
const pressed = () => screen.getByRole("button", { pressed: true }).textContent;

describe("Messages", () => {
  it("replaces WhatsApp and Telegram in the rail, sums their badges and switches app", async () => {
    signIn({ whatsapp: true, telegram: true });
    render(() => <MessagesShell />);
    await screen.findByRole("button", { name: "Messages, 5 waiting" });
    expect(screen.queryByRole("button", { name: /^WhatsApp/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Telegram/ })).toBeNull();

    fireEvent.click(messagesButton());
    await screen.findByRole("group", { name: "Messaging app" });
    expect(messagesButton().getAttribute("aria-current")).toBe("page");
    expect(messagesButton().getAttribute("aria-label")).toBe("Messages");

    fireEvent.click(screen.getByRole("button", { name: /^Telegram/ }));
    expect(shownModule()).toBe("telegram");
    expect(pressed()).toMatch(/^Telegram/);

    // Back from elsewhere, Messages opens on the app last shown.
    updateLayout(() => initialLayout());
    fireEvent.click(messagesButton());
    expect(shownModule()).toBe("telegram");
  });

  it("keeps the plain title with a single signed-in app", async () => {
    signIn({ whatsapp: true, telegram: false });
    render(() => <MessagesShell />);
    await screen.findByRole("button", { name: "Messages, 3 waiting" });
    fireEvent.click(messagesButton());
    expect(shownModule()).toBe("whatsapp");
    expect(await screen.findByRole("heading", { name: "WhatsApp" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Messaging app" })).toBeNull();
  });

  it("opens a Telegram chat link on Messages with Telegram picked", async () => {
    signIn({ whatsapp: true, telegram: true });
    render(() => <MessagesShell />);
    await screen.findByRole("button", { name: "Messages, 5 waiting" });
    openTelegramChat(42);
    expect(telegramChat()).toBe(42);
    await waitFor(() => expect(messagesButton().getAttribute("aria-current")).toBe("page"));
    expect(pressed()).toMatch(/^Telegram/);
  });
});
