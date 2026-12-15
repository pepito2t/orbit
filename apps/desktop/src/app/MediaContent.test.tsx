import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageMedia } from "../bindings";
import { compactLevels, MediaContent, playTime } from "./MediaContent";
import type { ThreadMessage } from "./messaging";
import { toast } from "./state";

const message = (fields: Partial<ThreadMessage>): ThreadMessage => ({
  id: "m1",
  outgoing: false,
  text: "",
  at: 0,
  ...fields,
});

const picture: MessageMedia = {
  key: "m1.png",
  mime: "image/png",
  url: "data:image/png;base64,AQID",
};

afterEach(clearMocks);

describe("MediaContent", () => {
  it("downloads a photo as soon as it shows, the preview standing in meanwhile", async () => {
    let answer: (media: MessageMedia) => void = () => {};
    const load = vi.fn(() => new Promise<MessageMedia>((resolve) => (answer = resolve)));
    const { container } = render(() => (
      <MediaContent
        message={message({ media: "photo", thumbnail: "AAAA" })}
        load={load}
        fallback={<span>Photo</span>}
      />
    ));
    expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/jpeg;base64,AAAA");
    answer(picture);
    await waitFor(() =>
      expect(container.querySelector("img")?.getAttribute("src")).toBe(picture.url),
    );
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("falls back to the file card when the media can't be loaded", async () => {
    render(() => (
      <MediaContent
        message={message({ media: "photo" })}
        load={() => Promise.reject(new Error("gone"))}
        fallback={<span>Photo</span>}
      />
    ));
    expect(await screen.findByText("Photo")).toBeTruthy();
  });

  it("downloads a voice message only at the first play", async () => {
    const load = vi.fn(async () => ({
      ...picture,
      mime: "audio/ogg",
      url: "data:audio/ogg;base64,AQID",
    }));
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    render(() => (
      <MediaContent message={message({ media: "voice" })} load={load} fallback={<span />} />
    ));
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    expect(load).toHaveBeenCalledTimes(1);
    play.mockRestore();
  });

  it("shows a voice message's waveform and length before it is downloaded", () => {
    const { container } = render(() => (
      <MediaContent
        message={message({ media: "voice", voice: { seconds: 75, waveform: [10, 80, 40] } })}
        load={vi.fn()}
        fallback={<span />}
      />
    ));
    expect(screen.getByText("1:15")).toBeTruthy();
    expect(container.querySelectorAll('span[aria-hidden="true"] > span')).toHaveLength(3);
  });

  it("keeps a long waveform short, each bar its slice's loudest level", () => {
    expect(compactLevels([10, 80, 40, 20, 5, 60], 3)).toEqual([80, 40, 60]);
    expect(compactLevels([10, 80], 3)).toEqual([10, 80]);
  });

  it("writes a player's time as minutes and seconds", () => {
    expect(playTime(0)).toBe("0:00");
    expect(playTime(75.4)).toBe("1:15");
    expect(playTime(Number.NaN)).toBe("0:00");
  });

  it("says why a video can't be loaded instead of breaking the chat", async () => {
    render(() => (
      <MediaContent
        message={message({ media: "video" })}
        load={() => Promise.reject({ kind: "invalid", message: "Telegram unreachable." })}
        fallback={<span />}
      />
    ));
    fireEvent.click(screen.getByRole("button", { name: "Play Video" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Telegram unreachable.");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("confirms a photo saved from the viewer", async () => {
    mockIPC((command) => command === "message_media_save");
    render(() => (
      <MediaContent
        message={message({ media: "photo" })}
        load={async () => picture}
        fallback={<span />}
      />
    ));
    fireEvent.click(screen.getByRole("button", { name: "Open Photo" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast()?.message).toBe("File saved"));
  });

  describe("a document", () => {
    const setup = (name: string | null) => {
      const calls: [string, unknown][] = [];
      mockIPC((command, args) => {
        calls.push([command, args]);
        if (command === "message_media_open") return (args as { confirmed: boolean }).confirmed;
        return command === "message_media_download" ? "Plan (2).pdf" : null;
      });
      render(() => (
        <MediaContent
          message={message({ media: "file", file: { name, size: 2 * 1024 * 1024 } })}
          load={vi.fn()}
          fetch={async () => "whatsapp-1-m1"}
          fallback={<span>File</span>}
        />
      ));
      return calls;
    };

    it("shows its name, size and type, and downloads to the Downloads folder", async () => {
      const calls = setup("Plan.pdf");
      expect(screen.getByText("Plan.pdf")).toBeTruthy();
      expect(screen.getByText("2 MB · PDF")).toBeTruthy();
      expect(calls).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Download Plan.pdf" }));
      await waitFor(() => expect(toast()?.message).toBe("Saved to Downloads: Plan (2).pdf"));
      expect(calls).toEqual([["message_media_download", { key: "whatsapp-1-m1" }]]);
    });

    it("asks before opening a type that can run code, its real extension visible", async () => {
      const calls = setup("invoice\u202efdp.exe");
      fireEvent.click(screen.getByRole("button", { name: "Open invoicefdp.exe" }));
      fireEvent.click(await screen.findByRole("button", { name: "Open anyway" }));
      await waitFor(() => expect(calls).toHaveLength(2));
      expect(calls.map(([, args]) => (args as { confirmed: boolean }).confirmed)).toEqual([
        false,
        true,
      ]);
    });

    it("is called a file when its sender gave no name", () => {
      setup(null);
      expect(screen.getByRole("button", { name: "Download File" })).toBeTruthy();
    });
  });
});
