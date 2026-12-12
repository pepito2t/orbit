/** What the backend encodes: 16 kHz mono, 16-bit. */
export const VOICE_SAMPLE_RATE = 16_000;
/** The backend refuses longer voice messages; the recorder stops here. */
export const MAX_VOICE_SECONDS = 10 * 60;

/** Joins the recorded chunks and brings them to 16 kHz, each output sample the mean of its span. */
export function toPcm16(chunks: readonly Float32Array[], rate: number): Int16Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const input = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    input.set(chunk, offset);
    offset += chunk.length;
  }
  const step = rate / VOICE_SAMPLE_RATE;
  const output = new Int16Array(Math.floor(length / step));
  for (let index = 0; index < output.length; index++) {
    const start = Math.floor(index * step);
    const end = Math.max(start + 1, Math.floor((index + 1) * step));
    let sum = 0;
    for (let at = start; at < end; at++) sum += input[at] ?? 0;
    const sample = Math.max(-1, Math.min(1, sum / (end - start)));
    output[index] = Math.round(sample * 0x7fff);
  }
  return output;
}

/** The samples' bytes as base64, the way the IPC carries them. */
export function pcmBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

export interface Recording {
  /** Stops and returns what was recorded, as 16 kHz PCM. */
  stop: () => Int16Array;
  /** Stops and drops the recording. */
  cancel: () => void;
}

/**
 * Records the microphone. `onLevel` gets each chunk's loudness (0 to 1) for a live waveform.
 * Throws when the microphone is refused or missing.
 */
export async function startRecording(onLevel: (level: number) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  // A ScriptProcessor rather than an AudioWorklet: a worklet's module would need its own file
  // under the app's script policy, for the same raw samples.
  const processor = context.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  processor.onaudioprocess = (event) => {
    const samples = new Float32Array(event.inputBuffer.getChannelData(0));
    chunks.push(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4));
  };
  source.connect(processor);
  processor.connect(context.destination);
  const close = () => {
    processor.disconnect();
    source.disconnect();
    for (const track of stream.getTracks()) track.stop();
    void context.close();
  };
  return {
    stop: () => {
      close();
      return toPcm16(chunks, context.sampleRate);
    },
    cancel: close,
  };
}
