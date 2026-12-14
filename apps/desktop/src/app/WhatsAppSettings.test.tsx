import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { WhatsAppPairing } from "../bindings";
import { WhatsAppSettings } from "./WhatsAppSettings";
import { bumpWhatsApp } from "./whatsapp";

afterEach(() => clearMocks());

const qr = (darkFirst: boolean) => ({
  size: 2,
  dark: [darkFirst, !darkFirst, false, true],
});

/** WhatsApp as the backend would answer it: QR codes while pairing, then linked. */
function mockWhatsApp() {
  const state: { signedIn: boolean; pairing: WhatsAppPairing | null } = {
    signedIn: false,
    pairing: null,
  };
  const calls: string[] = [];
  mockIPC((command, args) => {
    calls.push(command);
    switch (command) {
      case "whatsapp_status":
        return { signed_in: state.signedIn, pairing: state.pairing, unread: 0 };
      case "whatsapp_sign_in":
        state.pairing = { qr: qr(true), code: null, expired: false };
        return null;
      case "whatsapp_pair_phone":
        if ((args as { phone: string }).phone.length < 7)
          throw { kind: "Invalid", message: "Check the phone number." };
        state.pairing = { ...(state.pairing ?? { qr: null, expired: false }), code: "ABCD-EFGH" };
        return "ABCD-EFGH";
      case "whatsapp_sign_out":
        state.signedIn = false;
        state.pairing = null;
        return null;
      default:
        return null;
    }
  });
  return { state, calls };
}

const qrPath = () =>
  screen
    .getByRole("img", { name: /QR code/ })
    .querySelector("path")
    ?.getAttribute("d");

describe("WhatsAppSettings", () => {
  it("warns that the client is unofficial before linking", async () => {
    mockWhatsApp();
    render(() => <WhatsAppSettings />);
    expect(await screen.findByRole("button", { name: "Link WhatsApp" })).toBeTruthy();
    expect(screen.getByRole("note").textContent).toContain("through an unofficial client");
  });

  it("shows the QR code, follows its rotation, then shows the link", async () => {
    const { state } = mockWhatsApp();
    render(() => <WhatsAppSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Link WhatsApp" }));

    await screen.findByRole("img", { name: /QR code/ });
    const first = qrPath();
    expect(first).toContain("M4 4h1v1h-1z");

    state.pairing = { qr: qr(false), code: null, expired: false };
    bumpWhatsApp();
    await waitFor(() => expect(qrPath()).not.toBe(first));

    state.pairing = { qr: null, code: null, expired: true };
    bumpWhatsApp();
    expect(await screen.findByRole("button", { name: "Show a new code" })).toBeTruthy();

    state.pairing = null;
    state.signedIn = true;
    bumpWhatsApp();
    expect(await screen.findByText("Linked to WhatsApp")).toBeTruthy();
    expect(screen.getByRole("note")).toBeTruthy();
  });

  it("gives a code to type on the phone instead", async () => {
    const { calls } = mockWhatsApp();
    render(() => <WhatsAppSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Link WhatsApp" }));
    const phone = await screen.findByLabelText(/phone number/);
    fireEvent.input(phone, { target: { value: "+33 6 12 34 56 78" } });
    fireEvent.click(screen.getByRole("button", { name: "Get a code" }));
    expect(await screen.findByText("ABCD-EFGH")).toBeTruthy();
    expect(calls).toContain("whatsapp_pair_phone");
  });

  it("cancels a pairing", async () => {
    const { calls } = mockWhatsApp();
    render(() => <WhatsAppSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Link WhatsApp" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls).toContain("whatsapp_sign_out"));
    expect(await screen.findByRole("button", { name: "Link WhatsApp" })).toBeTruthy();
  });
});
