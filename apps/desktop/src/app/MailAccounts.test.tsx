import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { NewMailAccount } from "../bindings";
import { MailAccounts } from "./MailAccounts";

afterEach(() => clearMocks());

describe("MailAccounts", () => {
  it("connects a Gmail account from the keyboard with Gmail's servers", async () => {
    const sent: NewMailAccount[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [];
      if (command === "add_mail_account") {
        sent.push((args as { input: NewMailAccount }).input);
        return {
          id: "a1",
          name: "x",
          email: "x",
          google: false,
          avatar: null,
          last_sync_at: null,
          last_error: null,
        };
      }
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Gmail" }));
    const email = await screen.findByRole("textbox", { name: "Adresse" });
    await waitFor(() => expect(document.activeElement).toBe(email));

    fireEvent.input(email, { target: { value: "me@gmail.com" } });
    fireEvent.input(screen.getByLabelText("Mot de passe"), { target: { value: "app-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Connecter" }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      email: "me@gmail.com",
      password: "app-pass",
      imap_host: "imap.gmail.com",
      imap_port: 993,
      imap_security: "tls",
      smtp_host: "smtp.gmail.com",
      smtp_port: 465,
    });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Adresse" })).toBeNull());
  });

  it("shows why the server refused", async () => {
    mockIPC((command) => {
      if (command === "mail_accounts") return [];
      if (command === "add_mail_account") {
        throw { kind: "Invalid", message: "Identifiants refusés par le serveur." };
      }
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Gmail" }));
    fireEvent.click(await screen.findByRole("button", { name: "Connecter" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Identifiants refusés");
  });
});
