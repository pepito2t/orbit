import { render, screen } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { BlockView } from "./BlockView";

afterEach(() => clearMocks());

describe("BlockView", () => {
  it("says that a removed kind of block, an old agent chat, is gone", async () => {
    mockIPC((command) => (command === "block_summaries" ? [] : null));
    render(() => <BlockView id="c1" paneIndex={0} focused={false} />);
    expect(await screen.findByText("This block no longer exists.")).toBeTruthy();
  });
});
