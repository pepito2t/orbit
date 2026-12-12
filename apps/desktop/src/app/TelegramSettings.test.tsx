import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { TelegramSettings } from "./TelegramSettings";

afterEach(() => clearMocks());

interface Backend {
  available?: boolean;
  password?: string | null;
}

/** Telegram as the backend would answer it: a code, then a password when the account has one. */
function mockTelegram({ available = true, password = null }: Backend = {}) {
  const state = { signedIn: false };
  const calls: string[] = [];
  mockIPC((command, args) => {
    calls.push(command);
    const input = args as Record<string, string>;
    switch (command) {
      case "telegram_status":
        return { available, signed_in: state.signedIn, unread: 0 };
      case "telegram_send_code":
        return null;
      case "telegram_sign_in":
        if (input.code !== "12345")
          throw { kind: "Invalid", message: "Wrong code: check it in Telegram and try again." };
        if (password) return { step: "password", hint: "pet's name" };
        state.signedIn = true;
        return { step: "done" };
      case "telegram_check_password":
        if (input.password !== password) throw { kind: "Invalid", message: "Wrong password." };
        state.signedIn = true;
        return null;
      case "telegram_sign_out":
        state.signedIn = false;
        return null;
      default:
        return null;
    }
  });
  return calls;
}

const fill = (label: RegExp, value: string) =>
  fireEvent.input(screen.getByLabelText(label), { target: { value } });

describe("TelegramSettings", () => {
  it("signs in with a phone number and a code", async () => {
    mockTelegram();
    render(() => <TelegramSettings />);
    await screen.findByLabelText(/phone number/);
    fill(/phone number/, "+41 79 000 00 00");
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));

    await screen.findByLabelText(/code Telegram just sent/);
    fill(/code Telegram just sent/, "00000");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Wrong code");

    fill(/code Telegram just sent/, "12345");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Signed in to Telegram")).toBeTruthy();
  });

  it("asks for the password of an account with two-step verification", async () => {
    mockTelegram({ password: "hunter2" });
    render(() => <TelegramSettings />);
    await screen.findByLabelText(/phone number/);
    fill(/phone number/, "+41 79 000 00 00");
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByLabelText(/code Telegram just sent/);
    fill(/code Telegram just sent/, "12345");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const field = await screen.findByLabelText(/Telegram password/);
    expect(field.getAttribute("type")).toBe("password");
    expect(screen.getByText("Hint: pet's name")).toBeTruthy();
    fill(/Telegram password/, "hunter2");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Signed in to Telegram")).toBeTruthy();
  });

  it("signs out", async () => {
    const calls = mockTelegram();
    render(() => <TelegramSettings />);
    await screen.findByLabelText(/phone number/);
    fill(/phone number/, "+41 79 000 00 00");
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByLabelText(/code Telegram just sent/);
    fill(/code Telegram just sent/, "12345");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(calls).toContain("telegram_sign_out"));
    expect(await screen.findByLabelText(/phone number/)).toBeTruthy();
  });

  it("says so when this build has no Telegram application", async () => {
    mockTelegram({ available: false });
    render(() => <TelegramSettings />);
    expect(await screen.findByText("Telegram isn't available in this build.")).toBeTruthy();
    expect(screen.queryByLabelText(/phone number/)).toBeNull();
  });
});
