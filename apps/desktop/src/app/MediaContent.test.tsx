import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import type { MessageMedia } from "../bindings";
import { compactLevels, MediaContent, playTime } from "./MediaContent";
import type { ThreadMessage } from "./messaging";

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
});
