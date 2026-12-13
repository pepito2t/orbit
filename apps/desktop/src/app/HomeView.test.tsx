import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import type { Block_Serialize } from "../bindings";
import { expectResizable } from "../ui/expect-resizable";
import { HomeView } from "./HomeView";

afterEach(() => clearMocks());

const block = (id: string, kind: Block_Serialize["kind"], title: string): Block_Serialize => ({
  id,
  kind,
  title,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  archived_at: null,
  done_at: null,
});

describe("HomeView", () => {
  it("archives from a row's right-click menu", async () => {
    const archived: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "home_feed") {
        return [
          {
            summary: {
              block: block("d1", "doc", "Notes"),
              status: null,
              priority: null,
              due: null,
              remind_at: null,
              tags: [],
              assignees: [],
              favorite: false,
              in_vault: false,
            },
            unread: false,
          },
        ];
      }
      if (command === "set_archived") archived.push(args);
      return null;
    });
    render(() => <HomeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Home" });
    await waitFor(() => expect(list.textContent).toContain("Notes"));
    const user = userEvent.setup();
    await user.pointer({ keys: "[MouseRight]", target: screen.getByText("Notes") });
    await user.click(await screen.findByRole("menuitem", { name: /Archive/ }));
    await waitFor(() => expect(archived).toEqual([{ id: "d1", archived: true }]));
  });

  it("opens a preview pane with a resizable edge", async () => {
    mockIPC((command) =>
      command === "home_feed"
        ? [
            {
              summary: {
                block: block("d1", "doc", "Notes"),
                status: null,
                priority: null,
                due: null,
                remind_at: null,
                tags: [],
                assignees: [],
                favorite: false,
                in_vault: false,
              },
              unread: true,
            },
          ]
        : null,
    );
    render(() => <HomeView paneIndex={0} focused={false} />);
    const list = await screen.findByRole("listbox", { name: "Home" });
    await waitFor(() => expect(list.textContent).toContain("Notes"));
    fireEvent.keyDown(list, { key: "Enter" });
    expectResizable(await screen.findByRole("complementary", { name: "Preview" }));
  });

  it("filters by read state from All activity", async () => {
    const reads: unknown[] = [];
    mockIPC((command, args) => {
      if (command === "home_feed") reads.push((args as { read: string }).read);
      return command === "home_feed" ? [] : null;
    });
    render(() => <HomeView paneIndex={0} focused={false} />);
    await waitFor(() => expect(reads).toEqual(["all"]));
    expect(screen.queryByRole("button", { name: "Unread" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "All activity" }));
    fireEvent.click(screen.getByRole("button", { name: "Unread" }));
    await waitFor(() => expect(reads).toEqual(["all", "unread"]));
    // Closing the filters shows every activity again.
    fireEvent.click(screen.getByRole("button", { name: "All activity" }));
    await waitFor(() => expect(reads).toEqual(["all", "unread", "all"]));
  });
});
