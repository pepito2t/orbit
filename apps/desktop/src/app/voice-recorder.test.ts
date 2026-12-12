import { describe, expect, it } from "vitest";
import { pcmBase64, toPcm16, VOICE_SAMPLE_RATE } from "./voice-recorder";

describe("toPcm16", () => {
  it("joins the chunks and averages them down to 16 kHz, clipping past full scale", () => {
    const rate = VOICE_SAMPLE_RATE * 3;
    const pcm = toPcm16(
      [new Float32Array([1, 1, 1, -0.5]), new Float32Array([-0.5, -0.5, 2])],
      rate,
    );
    expect([...pcm]).toEqual([0x7fff, -0x3fff]);
  });

  it("keeps a 44.1 kHz recording's length", () => {
    const second = new Float32Array(44_100);
    expect(toPcm16([second], 44_100)).toHaveLength(VOICE_SAMPLE_RATE);
  });
});

describe("pcmBase64", () => {
  it("sends the samples' little-endian bytes", () => {
    expect(pcmBase64(new Int16Array([1, -1]))).toBe(btoa("\u0001\u0000ÿÿ"));
  });
});
