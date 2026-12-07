import { render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { MailCompose } from "./MailCompose";
import { setComposing } from "./mail";

afterEach(() => {
  setComposing(null);
  clearMocks();
});

describe("MailCompose", () => {
  it("labels each header field and tabs through them in order", async () => {
    mockIPC(() => []);
    render(() => <MailCompose />);
    setComposing({ to: "", cc: "", subject: "", replyTo: null });
    const to = await screen.findByRole("textbox", { name: "To" });
    await waitFor(() => expect(document.activeElement).toBe(to));
    expect(screen.getByText("To")).toBeTruthy();

    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Cc" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Subject" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
  });
});
