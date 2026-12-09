/*
 * The browser's on-device Translator, apart from the page walker (PageTranslation.tsx, loaded
 * on demand): LanguageMenu has to start the download synchronously, while the choosing
 * gesture still grants browser activation.
 */

type Options = { sourceLanguage: string; targetLanguage: string };
type Translator = { translate(text: string): Promise<string>; destroy(): void };
type TranslatorAPI = {
  availability(options: Options): Promise<string>;
  create(options: Options): Promise<Translator>;
};

const native = new Map<string, Promise<Translator>>();
export function browserTranslator(language: string) {
  if (language === "hing") return undefined;
  const api = (window as Window & { Translator?: TranslatorAPI }).Translator;
  if (!api) return undefined;
  const options = { sourceLanguage: "en", targetLanguage: language };
  let pending = native.get(language);
  if (!pending) {
    pending = api.availability(options).then(status => {
      if (status === "unavailable") throw new Error("No browser translation pack");
      return api.create(options);
    });
    native.set(language, pending);
    const request = pending;
    void request.catch(() => { if (native.get(language) === request) native.delete(language); });
  }
  return pending;
}

/** Starts download while the choosing gesture still grants browser activation. */
export function preparePageTranslation(language: string) {
  if (language !== "en") void browserTranslator(language)?.catch(() => {});
}
