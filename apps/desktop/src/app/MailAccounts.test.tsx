import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { NewMailAccount } from "../bindings";
import { MailAccounts } from "./MailAccounts";
import { toast } from "./state";

afterEach(() => clearMocks());

describe("MailAccounts", () => {
  it("connects Gmail with an app password, from the keyboard", async () => {
    const sent: NewMailAccount[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return { client_id: "", has_secret: false };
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
    fireEvent.click(await screen.findByRole("button", { name: "+ Gmail (app password)" }));
    const email = await screen.findByRole("textbox", { name: "Address" });
    await waitFor(() => expect(document.activeElement).toBe(email));

    fireEvent.input(email, { target: { value: "me@gmail.com" } });
    fireEvent.input(screen.getByLabelText("Password"), { target: { value: "app-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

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
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Address" })).toBeNull());
    expect(toast()).toMatchObject({ message: "Account connected", tone: "success" });
  });

  it("shows why the server refused", async () => {
    mockIPC((command) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return { client_id: "", has_secret: false };
      if (command === "add_mail_account") {
        throw { kind: "Invalid", message: "Credentials rejected by the server." };
      }
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Gmail (app password)" }));
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Credentials rejected");
  });

  it("saves the Google Cloud client, then signs in with Google", async () => {
    let client = { client_id: "", has_secret: false };
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return client;
      if (command === "set_google_client") {
        calls.push(args);
        client = { client_id: "id.apps.googleusercontent.com", has_secret: true };
      }
      if (command === "connect_google") {
        calls.push("connect");
        return {
          id: "a1",
          name: "Thomas",
          email: "me@gmail.com",
          google: true,
          avatar: null,
          last_sync_at: null,
          last_error: null,
        };
      }
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.input(await screen.findByLabelText("Google client ID"), {
      target: { value: "id.apps.googleusercontent.com" },
    });
    fireEvent.input(screen.getByLabelText("Google client secret"), {
      target: { value: "s3cret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls[0]).toEqual({
        clientId: "id.apps.googleusercontent.com",
        clientSecret: "s3cret",
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Continue with Google" }));
    await waitFor(() => expect(calls).toContain("connect"));
  });
});
