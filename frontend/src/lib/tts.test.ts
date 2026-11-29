import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chunkForServer, type DeviceSpeech } from "./tts";

/** A device engine with a chosen set of installed voice prefixes. */
function device(prefixes: string[], fail = false): DeviceSpeech & { spoken: string[] } {
  const spoken: string[] = [];
  return {
    spoken,
    supported: () => true,
    hasVoiceFor: (prefix) => prefixes.includes(prefix),
    voicesReady: () => Promise.resolve(),
    speak: async (text) => {
      spoken.push(text);
    },
    speakSentences: async (sentences, _lang, onSentence) => {
      for (let i = 0; i < sentences.length; i += 1) {
        onSentence?.(i);
        if (fail && i === 1) throw new Error("synthesis-failed");
        spoken.push(sentences[i]);
      }
      onSentence?.(-1);
    },
    cancel: () => undefined,
  };
}

/** Fake <audio>: "plays" instantly and records what it was given. */
const played: string[] = [];
class FakeAudio {
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public src: string) {}
  play() {
    played.push(this.src);
    queueMicrotask(() => this.onended?.());
    return Promise.resolve();
  }
  pause() {}
}

function serverWith(languages: string[]) {
  const requests: Array<{ text: string; lang: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/voice/capabilities") {
        return new Response(
          JSON.stringify({ tts: { engine: "espeak-ng", languages }, asr: { engine: null, languages: [] } }),
          { status: 200 },
        );
      }
      if (url === "/api/voice/tts") {
        const body = JSON.parse(String(init?.body)) as { text: string; lang: string };
        requests.push(body);
        return new Response(new Blob(["RIFF"], { type: "audio/wav" }), { status: 200 });
      }
      return new Response("", { status: 404 });
    }),
  );
  return requests;
}

describe("HybridTTS: device voice first, server voice when the device has none", () => {
  beforeEach(async () => {
    played.length = 0;
    vi.resetModules();
    vi.stubGlobal("Audio", FakeAudio);
    let n = 0;
    URL.createObjectURL = vi.fn(() => `blob:${(n += 1)}`);
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => vi.unstubAllGlobals());

  // A fresh module per test: the capability probe is cached module-wide.
  async function fresh() {
    return (await import("./tts")).HybridTTS;
  }

  it("uses an installed device voice and never calls the server", async () => {
    const requests = serverWith(["hi"]);
    const Hybrid = await fresh();
    const engine = device(["hi"]);
    const tts = new Hybrid(engine);
    expect(await tts.routeFor("hi")).toBe("device");
    await tts.speakSentences(["एक।", "दो।"], "hi");
    expect(engine.spoken).toEqual(["एक।", "दो।"]);
    expect(requests).toEqual([]);
  });

  it("falls back to server audio for a language the device cannot speak", async () => {
    const requests = serverWith(["en", "hi", "ta"]);
    const Hybrid = await fresh();
    const tts = new Hybrid(device(["en"]));
    expect(await tts.routeFor("ta")).toBe("server");
    const seen: number[] = [];
    await tts.speakSentences(["ஒன்று.", "இரண்டு."], "ta", (i) => seen.push(i));
    expect(requests).toEqual([
      { text: "ஒன்று.", lang: "ta" },
      { text: "இரண்டு.", lang: "ta" },
    ]);
    expect(played).toHaveLength(2);
    expect(seen).toEqual([0, 1, -1]); // the read-along highlight still follows each sentence
  });

  it("sends Hinglish as its own locale (the server picks a voice that reads Latin script)", async () => {
    const requests = serverWith(["hing"]);
    const Hybrid = await fresh();
    await new Hybrid(device([])).speakSentences(["Aapki range."], "hing");
    expect(requests[0].lang).toBe("hing");
  });

  it("hands the rest of a card to the server when the device voice fails mid-way", async () => {
    const requests = serverWith(["hi"]);
    const Hybrid = await fresh();
    const engine = device(["hi"], true);
    await new Hybrid(engine).speakSentences(["एक।", "दो।", "तीन।"], "hi");
    expect(engine.spoken).toEqual(["एक।"]);
    expect(requests.map((r) => r.text)).toEqual(["दो।", "तीन।"]);
  });

  it("reports no route when neither the device nor the server can speak", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    const Hybrid = await fresh();
    const tts = new Hybrid(device([]));
    expect(await tts.routeFor("kn")).toBeNull();
    await expect(tts.speakSentences(["ಒಂದು."], "kn")).rejects.toThrow(/no voice/);
  });

  it("stops playing after cancel()", async () => {
    const requests = serverWith(["mr"]);
    const Hybrid = await fresh();
    const tts = new Hybrid(device([]));
    const speaking = tts.speakSentences(["एक.", "दोन.", "तीन."], "mr", (i) => {
      if (i === 0) tts.cancel();
    });
    await speaking;
    expect(played.length).toBeLessThanOrEqual(1);
    expect(requests.length).toBeLessThanOrEqual(2); // the current sentence + one prefetch
  });
});

describe("chunkForServer", () => {
  it("keeps short sentences and splits long ones at word boundaries under the limit", () => {
    expect(chunkForServer(["short."])).toEqual(["short."]);
    const long = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
    const parts = chunkForServer([long], 100);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(100);
    expect(parts.join(" ")).toBe(long);
  });
});

describe("HybridTTS export", () => {
  it("is the default adapter", async () => {
    const { getTTS } = await import("./tts");
    expect(getTTS().name).toBe("hybrid");
  });
});
