/* Speech recognition in the Android app. The WebView has no Web Speech recognition, so this is a
 * drop-in stand-in for `new SpeechRecognition()` backed by @capacitor-community/speech-recognition
 * (Android's on-device / Google recogniser). getRecognitionCtor() (VoiceCommands.tsx) returns it in
 * the app, so the voice commands, the Copilot's hold-to-talk and the regulatory mic all use it.
 * RECORD_AUDIO is asked for on first use, not at install. */

interface ResultEvent {
  results: { length: number; [index: number]: { length: number; [index: number]: { transcript: string } } };
}

export class NativeRecognition {
  lang = "en-IN";
  interimResults = false;
  maxAlternatives = 1;
  continuous = false;
  onresult: ((event: ResultEvent) => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;

  private aborted = false;
  private ended = false;

  start(): void {
    this.aborted = false;
    this.ended = false;
    void this.run();
  }

  stop(): void {
    void import("@capacitor-community/speech-recognition")
      .then(({ SpeechRecognition }) => SpeechRecognition.stop())
      .catch(() => undefined);
  }

  abort(): void {
    this.aborted = true;
    this.stop();
    this.end();
  }

  private end() {
    if (this.ended) return;
    this.ended = true;
    this.onend?.();
  }

  private fail(error: string) {
    if (!this.aborted) this.onerror?.({ error });
    this.end();
  }

  private async run() {
    let plugin: typeof import("@capacitor-community/speech-recognition").SpeechRecognition;
    try {
      plugin = (await import("@capacitor-community/speech-recognition")).SpeechRecognition;
      if (!(await plugin.available()).available) return this.fail("service-not-allowed");
      let permission = await plugin.checkPermissions();
      if (permission.speechRecognition !== "granted") permission = await plugin.requestPermissions();
      if (permission.speechRecognition !== "granted") return this.fail("not-allowed");
    } catch {
      return this.fail("service-not-allowed");
    }
    if (this.aborted) return this.end();
    try {
      const { matches } = await plugin.start({
        language: this.lang,
        maxResults: Math.max(1, Math.min(5, this.maxAlternatives)),
        partialResults: false,
        popup: false,
      });
      const best = matches?.find((text) => text.trim()) ?? "";
      if (!this.aborted && best) {
        this.onresult?.({ results: { length: 1, 0: { length: 1, 0: { transcript: best } } } });
      } else if (!this.aborted && !best) {
        this.onerror?.({ error: "no-speech" });
      }
      this.end();
    } catch (cause) {
      // "No match" / "Didn't understand" come back as rejections: treat them as silence.
      const message = String((cause as Error)?.message ?? cause ?? "");
      this.fail(/match|understand|speech|timeout/i.test(message) ? "no-speech" : "network");
    }
  }
}
