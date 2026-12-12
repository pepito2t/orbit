import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { NewChatDialog, newChatFor, setNewChatFor } from "./NewChatDialog";
import { setWhatsAppChat, whatsappChat } from "./whatsapp";

afterEach(() => {
  clearMocks();
  setNewChatFor(null);
  setWhatsAppChat(null);
});

describe("NewChatDialog", () => {
  it("opens the chat of a number on WhatsApp, and says why when it can't", async () => {
    mockIPC((command, args) => {
      if (command !== "whatsapp_start_chat") return null;
      if ((args as { phone: string }).phone === "+41 79 000 00 09") {
        return "41790000009@s.whatsapp.net";
      }
      throw "This number isn't on WhatsApp.";
    });
    render(() => <NewChatDialog messenger="whatsapp" />);
    setNewChatFor("whatsapp");
    const field = await screen.findByLabelText("Phone number");

    fireEvent.input(field, { target: { value: "+41 79 000 00 08" } });
    fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
    expect((await screen.findByRole("alert")).textContent).toContain("isn't on WhatsApp");
    expect(newChatFor()).toBe("whatsapp");

    fireEvent.input(field, { target: { value: "+41 79 000 00 09" } });
    fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
    await waitFor(() => expect(whatsappChat()).toBe("41790000009@s.whatsapp.net"));
    expect(newChatFor()).toBeNull();
  });
});
