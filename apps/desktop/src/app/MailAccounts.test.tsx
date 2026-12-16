import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import type { MailAccountView, MailServersView, NewMailAccount } from "../bindings";
import { MailAccounts } from "./MailAccounts";
import { toast } from "./state";

afterEach(() => clearMocks());

const connected: MailAccountView = {
  id: "a1",
  name: "x",
  email: "x",
  google: false,
  provider: "imap",
  has_mail: true,
  avatar: null,
  last_sync_at: null,
  last_error: null,
};

const BUILTIN = { client_id: "", has_secret: false, builtin: true };

const servers = (host: string, fromIspdb = false): MailServersView => ({
  imap_host: `imap.${host}`,
  imap_port: 993,
  imap_security: "tls",
  smtp_host: `smtp.${host}`,
  smtp_port: 465,
  smtp_security: "tls",
  username: null,
  from_ispdb: fromIspdb,
});

/** The "Other (IMAP)" form, with detection answered by `detect` and connections recorded. */
async function openImapForm(detect: (email: string) => unknown) {
  const looked: string[] = [];
  const sent: NewMailAccount[] = [];
  mockIPC((command, args) => {
    if (command === "mail_accounts") return [];
    if (command === "google_client_settings") return BUILTIN;
    if (command === "detect_mail_servers") {
      const { email } = args as { email: string };
      looked.push(email);
      return detect(email);
    }
    if (command === "add_mail_account") {
      sent.push((args as { input: NewMailAccount }).input);
      return connected;
    }
    return null;
  });
  render(() => <MailAccounts />);
  fireEvent.click(await screen.findByRole("button", { name: "+ Other (IMAP)" }));
  const email = await screen.findByRole("textbox", { name: "Address" });
  const type = (value: string) => {
    fireEvent.input(email, { target: { value } });
    fireEvent.blur(email);
  };
  return { looked, sent, email, type };
}

describe("MailAccounts", () => {
  it("finds the servers from the address and connects with just a password", async () => {
    const sent: NewMailAccount[] = [];
    const looked: string[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "detect_mail_servers") {
        looked.push((args as { email: string }).email);
        return {
          imap_host: "imap.fastmail.com",
          imap_port: 993,
          imap_security: "tls",
          smtp_host: "smtp.fastmail.com",
          smtp_port: 465,
          smtp_security: "tls",
        };
      }
      if (command === "add_mail_account") {
        sent.push((args as { input: NewMailAccount }).input);
        return connected;
      }
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Other (IMAP)" }));
    const email = await screen.findByRole("textbox", { name: "Address" });
    await waitFor(() => expect(document.activeElement).toBe(email));

    fireEvent.input(email, { target: { value: "me@fastmail.com" } });
    fireEvent.blur(email);
    await screen.findByText(/imap\.fastmail\.com and smtp\.fastmail\.com/);
    expect((screen.getByText("Advanced").parentElement as HTMLDetailsElement).open).toBe(false);
    fireEvent.input(screen.getByLabelText("Password"), { target: { value: "app-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(looked).toEqual(["me@fastmail.com"]);
    expect(sent[0]).toMatchObject({
      email: "me@fastmail.com",
      password: "app-pass",
      imap_host: "imap.fastmail.com",
      smtp_host: "smtp.fastmail.com",
      smtp_port: 465,
    });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Address" })).toBeNull());
    expect(toast()).toMatchObject({ message: "Account connected", tone: "success" });
  });

  it("asks for the servers of an unknown provider and shows why the server refused", async () => {
    mockIPC((command) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "detect_mail_servers") return null;
      if (command === "add_mail_account") {
        throw { kind: "Invalid", message: "Credentials refused by the server." };
      }
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ Other (IMAP)" }));
    const email = await screen.findByRole("textbox", { name: "Address" });
    fireEvent.input(email, { target: { value: "me@small.example" } });
    fireEvent.blur(email);
    expect(await screen.findByLabelText("Server IMAP")).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByText("Advanced").parentElement as HTMLDetailsElement).open).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Credentials refused");
  });

  it("clears the servers of an unknown address and looks up an address changed before Connect", async () => {
    const form = await openImapForm((email) =>
      email.endsWith("@gmail.com") ? servers("gmail.com") : null,
    );
    form.type("me@gmail.com");
    await screen.findByText(/imap\.gmail\.com/);
    fireEvent.input(form.email, { target: { value: "me@corp.example" } });
    fireEvent.submit(form.email.closest("form") as HTMLFormElement);
    await waitFor(() => expect(form.sent).toHaveLength(1));
    expect(form.looked).toEqual(["me@gmail.com", "me@corp.example"]);
    expect(form.sent[0]).toMatchObject({ email: "me@corp.example", imap_host: "", smtp_host: "" });
  });

  it("looks up an address once, however often the fields are left", async () => {
    const form = await openImapForm(() => servers("fastmail.com"));
    form.type("me@fastmail.com");
    await screen.findByText(/imap\.fastmail\.com/);
    fireEvent.blur(form.email);
    fireEvent.focus(screen.getByLabelText("Password"));
    form.type(" Me@Fastmail.com ");
    expect(form.looked).toEqual(["me@fastmail.com"]);
  });

  it("ignores the answer for an address that was changed meanwhile", async () => {
    const answers: Record<string, (found: MailServersView) => void> = {};
    const form = await openImapForm(
      (email) =>
        new Promise((resolve) => {
          answers[email] = resolve;
        }),
    );
    form.type("me@old.example");
    form.type("me@new.example");
    await waitFor(() => expect(Object.keys(answers)).toHaveLength(2));
    answers["me@new.example"]?.(servers("new.example"));
    await screen.findByText(/imap\.new\.example/);
    answers["me@old.example"]?.(servers("old.example"));
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(form.sent).toHaveLength(1));
    expect(form.sent[0]).toMatchObject({ imap_host: "imap.new.example" });
  });

  it("never overwrites a server typed by hand, and uses the provider's username hint", async () => {
    const form = await openImapForm(() => ({ ...servers("corp.example"), username: "me" }));
    fireEvent.input(screen.getByLabelText("Server IMAP"), {
      target: { value: "mail.mine.example" },
    });
    form.type("me@corp.example");
    await screen.findByText(/smtp\.corp\.example/);
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(form.sent).toHaveLength(1));
    expect(form.sent[0]).toMatchObject({
      imap_host: "mail.mine.example",
      smtp_host: "smtp.corp.example",
      username: "me",
    });
  });

  it("lets detection fill a port field that was typed in then cleared", async () => {
    const form = await openImapForm(() => servers("corp.example"));
    const port = screen.getByLabelText("Port IMAP");
    fireEvent.input(port, { target: { value: "1993" } });
    fireEvent.input(port, { target: { value: "" } });
    form.type("me@corp.example");
    await screen.findByText(/imap\.corp\.example/);
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(form.sent).toHaveLength(1));
    expect(form.sent[0]).toMatchObject({ imap_port: 993 });
  });

  it("offers STARTTLS for outgoing mail only", async () => {
    await openImapForm(() => null);
    const options = (label: string) =>
      Array.from((screen.getByLabelText(label) as HTMLSelectElement).options, (o) => o.value);
    expect(options("Security IMAP")).not.toContain("starttls");
    expect(options("Security SMTP")).toContain("starttls");
  });

  it("says when Thunderbird's database is used, and only then", async () => {
    const form = await openImapForm((email) =>
      email.endsWith("@fastmail.com") ? servers("fastmail.com") : servers("corp.example", true),
    );
    const notice = "Looks up the servers in Thunderbird's public database";
    form.type("me@fastmail.com");
    await screen.findByText(/imap\.fastmail\.com/);
    expect(screen.queryByText(notice)).toBeNull();
    form.type("me@corp.example");
    await screen.findByText(/imap\.corp\.example/);
    expect(screen.getByText(notice)).toBeTruthy();
  });

  it("connects iCloud with an app-specific password and links to Apple's page", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "open_external") calls.push(args);
      if (command === "connect_icloud") {
        calls.push(args);
        return { ...connected, provider: "icloud" };
      }
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ iCloud" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create an app-specific password" }));
    fireEvent.input(screen.getByLabelText("Apple Account address"), {
      target: { value: "me@icloud.com" },
    });
    fireEvent.input(screen.getByLabelText("App-specific password"), {
      target: { value: "abcd-efgh-ijkl-mnop" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(calls).toContainEqual({ email: "me@icloud.com", password: "abcd-efgh-ijkl-mnop" }),
    );
    expect(calls).toContainEqual({ url: "https://appleid.apple.com/account/manage" });
  });

  it("asks only for the app-specific password when the Apple address is already known", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [{ ...connected, email: "me@icloud.com" }];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "connect_icloud") calls.push(args);
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ iCloud" }));
    const password = await screen.findByLabelText("App-specific password");
    await waitFor(() => expect(document.activeElement).toBe(password));
    expect(screen.queryByLabelText("Apple Account address")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Create an app-specific password" })).toHaveLength(
      1,
    );
    fireEvent.input(password, { target: { value: "abcd-efgh-ijkl-mnop" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(calls).toContainEqual({ email: "me@icloud.com", password: "abcd-efgh-ijkl-mnop" }),
    );
  });

  it("never prefills the Apple address with a non-Apple Orbit account", async () => {
    let asked = false;
    mockIPC((command) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "current_user") {
        asked = true;
        return { github_id: 7, login: "me", name: null, email: "me@github.example", avatar: null };
      }
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "+ iCloud" }));
    const address = (await screen.findByLabelText("Apple Account address")) as HTMLInputElement;
    await waitFor(() => expect(asked).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.getByLabelText("Apple Account address")).toBe(address);
    expect(address.value).toBe("");
  });

  it("shows the Google button first, before iCloud and IMAP", async () => {
    mockIPC((command) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      return null;
    });
    render(() => <MailAccounts />);
    const google = await screen.findByRole("button", { name: "Sign in with Google" });
    const icloud = screen.getByRole("button", { name: "+ iCloud" });
    expect(google.compareDocumentPosition(icloud) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("offers Outlook only when a Microsoft application is there", async () => {
    let client = { client_id: "", available: false, builtin: false };
    const calls: string[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "microsoft_client_settings") return client;
      if (command === "set_microsoft_client") {
        const { clientId } = args as { clientId: string };
        client = { client_id: clientId, available: true, builtin: false };
      }
      if (command === "connect_microsoft") {
        calls.push(command);
        return { ...connected, provider: "microsoft" };
      }
      return null;
    });
    render(() => <MailAccounts />);
    const soon = await screen.findByRole("button", { name: /Outlook\s*Soon/ });
    expect((soon as HTMLButtonElement).disabled).toBe(true);

    const advanced = await screen.findByText("Advanced: use your own Microsoft application");
    const details = advanced.parentElement as HTMLDetailsElement;
    const id = "11111111-2222-3333-4444-555555555555";
    fireEvent.input(screen.getByLabelText("Microsoft application (client) ID"), {
      target: { value: id },
    });
    fireEvent.submit(details.querySelector("form") as HTMLFormElement);
    fireEvent.click(await screen.findByRole("button", { name: "+ Outlook" }));
    await waitFor(() => expect(calls).toEqual(["connect_microsoft"]));
    expect(client.client_id).toBe(id);
  });

  it("offers to reconnect an Outlook account in trouble", async () => {
    const hints: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts")
        return [{ ...connected, email: "me@hotmail.fr", provider: "microsoft", last_error: "x" }];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "microsoft_client_settings")
        return { client_id: "", available: true, builtin: true };
      if (command === "connect_microsoft") hints.push(args);
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(hints).toEqual([{ loginHint: "me@hotmail.fr" }]));
  });

  it("signs in with Orbit's Google client in one click, own client tucked away", async () => {
    const calls: unknown[] = [];
    mockIPC((command) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return BUILTIN;
      if (command === "connect_google") {
        calls.push("connect");
        return { ...connected, google: true, provider: "google" };
      }
      return null;
    });
    render(() => <MailAccounts />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with Google" }));
    await waitFor(() => expect(calls).toContain("connect"));
    const advanced = (await screen.findByText("Advanced: use your own Google Cloud client"))
      .parentElement as HTMLDetailsElement;
    expect(advanced.open).toBe(false);
  });

  it("without Orbit's client, says so in one line and keeps the own-client form under Advanced", async () => {
    let client = { client_id: "", has_secret: false, builtin: false };
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "mail_accounts") return [];
      if (command === "google_client_settings") return client;
      if (command === "set_google_client") {
        calls.push(args);
        client = { client_id: "id.apps.googleusercontent.com", has_secret: true, builtin: false };
      }
      return null;
    });
    render(() => <MailAccounts />);
    expect(await screen.findByText(/Google sign-in isn't available in this build/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in with Google" })).toBeNull();
    const advanced = (await screen.findByText("Advanced: use your own Google Cloud client"))
      .parentElement as HTMLDetailsElement;
    expect(advanced.open).toBe(false);
    fireEvent.input(screen.getByLabelText("Google client ID"), {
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
    expect(await screen.findByRole("button", { name: "Sign in with Google" })).toBeTruthy();
  });
});
