import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeWav } from "./voiceServer";

describe("encodeWav", () => {
  it("writes a 16-bit mono PCM RIFF header the ASR endpoint accepts", async () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 0.5]), 16000);
    // jsdom's Blob has no arrayBuffer(); FileReader reads it the same way.
    const bytes = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(wav);
    });
    const view = new DataView(bytes);
    const text = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(at + i)));
    expect(text(0)).toBe("RIFF");
    expect(text(8)).toBe("WAVE");
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(34, true)).toBe(16); // bits
    expect(view.getUint32(40, true)).toBe(8); // 4 samples x 2 bytes
    expect(view.getInt16(46, true)).toBe(0x7fff);
    expect(view.getInt16(48, true)).toBe(-0x8000);
    expect(wav.type).toBe("audio/wav");
  });
});

describe("voiceCapabilities", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("retries after a failed probe instead of caching 'no voice' forever", async () => {
    vi.resetModules();
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ tts: { engine: "espeak-ng", languages: ["hi"] }, asr: { engine: null, languages: [] } })),
      );
    vi.stubGlobal("fetch", fetch);
    const { serverCanSpeak } = await import("./voiceServer");
    expect(await serverCanSpeak("hi")).toBe(false);
    expect(await serverCanSpeak("hi")).toBe(true);
    expect(await serverCanSpeak("hi")).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2); // cached once it answered
  });
});
