import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MailLoadOlder } from "./MailLoadOlder";

afterEach(() => clearMocks());

describe("Load older mail", () => {
  it("shows more stored conversations first", () => {
    const asked: string[] = [];
    mockIPC((command) => {
      asked.push(command);
      return 0;
    });
    const showMore = vi.fn();
    render(() => (
      <MailLoadOlder
        place={{ account: null, mailbox: "inbox" }}
        shown={500}
        limit={500}
        onShowMore={showMore}
      />
    ));
    fireEvent.click(screen.getByRole("button", { name: "Load older mail" }));
    expect(showMore).toHaveBeenCalledOnce();
    expect(asked).toEqual([]);
  });

  it("then asks the server, and hides once it has nothing older", async () => {
    const asked: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "load_older_mail") asked.push(args);
      return 0;
    });
    render(() => (
      <MailLoadOlder
        place={{ account: "acc", mailbox: "folder", folder: "Projects" }}
        shown={12}
        limit={500}
        onShowMore={() => {}}
      />
    ));
    fireEvent.click(screen.getByRole("button", { name: "Load older mail" }));
    await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
    expect(asked).toEqual([{ mailbox: "folder", account: "acc", folder: "Projects" }]);
  });
});
