import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { languageTag } from "../i18n";
import { call } from "../platform/client";

type Options = { sourceLanguage: string; targetLanguage: string };
type Translator = { translate(text: string): Promise<string>; destroy(): void };
type TranslatorAPI = {
  availability(options: Options): Promise<string>;
  create(options: Options): Promise<Translator>;
};

const attributes = ["aria-label", "placeholder", "title", "alt"] as const;
const skip = "script,style,code,pre,kbd,samp,.cs-passport__code,.cs-lang,.cs-brand,[translate=no],[contenteditable=true],[data-page-translation-status]";
type Attribute = (typeof attributes)[number] | "";
type Binding = { node: Node; attribute: Attribute; original: string; written?: string };
type Translate = (texts: string[]) => Promise<string[]>;

const native = new Map<string, Promise<Translator>>();
function browserTranslator(language: string) {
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

async function translator(language: string): Promise<Translate> {
  const pending = browserTranslator(language);
  let timeout = 0;
  const browser = pending ? await Promise.race([
    pending.catch(() => undefined),
    new Promise<undefined>(resolve => { timeout = window.setTimeout(resolve, 15_000); }),
  ]).finally(() => window.clearTimeout(timeout)) : undefined;
  if (browser) return texts => Promise.all(texts.map(text => browser.translate(text)));
  return async texts => (await call<{translations:string[]}>("/translation", "POST", {language,texts})).translations;
}

function read(binding: Binding) {
  return binding.attribute ? (binding.node as Element).getAttribute(binding.attribute) : binding.node.nodeValue;
}
function write(binding: Binding, text: string) {
  if (binding.attribute) (binding.node as Element).setAttribute(binding.attribute,text);
  else binding.node.nodeValue = text;
}
function eligible(text: string) {
  const stripped = text.trim();
  return /[a-z]{2,}/i.test(stripped) && !/^[A-Z0-9_./#:% -]+$/.test(stripped)
    && !/^(https?:|mailto:|\/api\/)/i.test(stripped)
    && !/^[\w.+-]+@[\w.-]+\.[a-z]+$/i.test(stripped)
    && !/^[\w-]{26,}$/.test(stripped);
}

const statusText: Record<string, string[]> = {
  en:["Translating page…","Automatic translation. Verify important details in English.","Full translation is unavailable on this device. Saved translations still apply."],
  hi:["पेज का अनुवाद हो रहा है…","यह स्वचालित अनुवाद है। महत्वपूर्ण जानकारी अंग्रेज़ी में जाँचें।","इस डिवाइस पर पूरा अनुवाद उपलब्ध नहीं है। सहेजे गए अनुवाद लागू हैं।"],
  kn:["ಪುಟದ ಅನುವಾದ ನಡೆಯುತ್ತಿದೆ…","ಇದು ಸ್ವಯಂಚಾಲಿತ ಅನುವಾದ. ಮುಖ್ಯ ವಿವರಗಳನ್ನು ಇಂಗ್ಲಿಷ್‌ನಲ್ಲಿ ಪರಿಶೀಲಿಸಿ.","ಈ ಸಾಧನದಲ್ಲಿ ಪೂರ್ಣ ಅನುವಾದ ಲಭ್ಯವಿಲ್ಲ. ಉಳಿಸಿದ ಅನುವಾದಗಳು ಅನ್ವಯಿಸುತ್ತವೆ."],
  ta:["பக்கம் மொழிபெயர்க்கப்படுகிறது…","இது தானியங்கி மொழிபெயர்ப்பு. முக்கிய விவரங்களை ஆங்கிலத்தில் சரிபார்க்கவும்.","இந்தச் சாதனத்தில் முழு மொழிபெயர்ப்பு கிடைக்கவில்லை. சேமித்த மொழிபெயர்ப்புகள் பொருந்தும்."],
  te:["పేజీ అనువదించబడుతోంది…","ఇది స్వయంచాలక అనువాదం. ముఖ్యమైన వివరాలను ఆంగ్లంలో తనిఖీ చేయండి.","ఈ పరికరంలో పూర్తి అనువాదం అందుబాటులో లేదు. సేవ్ చేసిన అనువాదాలు వర్తిస్తాయి."],
  mr:["पानाचे भाषांतर होत आहे…","हे स्वयंचलित भाषांतर आहे. महत्त्वाचे तपशील इंग्रजीत तपासा.","या उपकरणावर पूर्ण भाषांतर उपलब्ध नाही. जतन केलेली भाषांतरे लागू आहेत."],
  hing:["Page translate ho raha hai…","Yeh automatic translation hai. Zaroori details English mein check karein.","Is device par full translation available nahi hai. Saved translations lagi hui hain."],
};

export function PageTranslation() {
  const { i18n } = useTranslation();
  const language = i18n.language;
  const [status,setStatus] = useState<"waiting"|"ready"|"unavailable">();
  const sessionCache = useRef(new Map<string,Map<string,string>>());

  useEffect(() => {
    setStatus(undefined);
    if (!language || language === "en") return;
    const cache = sessionCache.current.get(language) ?? new Map<string,string>();
    sessionCache.current.set(language,cache);
    const localized = new Set<string>();
    function collect(value:unknown) {
      if (typeof value === "string") localized.add(value.trim());
      else if (value && typeof value === "object") Object.values(value).forEach(collect);
    }
    collect(i18n.getResourceBundle(language,"translation"));
    const bindings = new Map<Node,Map<Attribute,Binding>>();
    let active = true, failed = false, busy = false, scheduled = 0, retry = 0;
    let engine: Promise<Translate> | undefined;

    function inspect(node:Node,attribute:Attribute,queue: Map<string,Binding[]>) {
      const found = bindings.get(node);
      let old = found?.get(attribute);
      const text = attribute ? (node as Element).getAttribute(attribute) : node.nodeValue;
      if (old && old.written === text) return;
      if (old && old.original !== text) { found?.delete(attribute); old = undefined; }
      if (!text || !eligible(text) || localized.has(text.trim())) return;
      const binding = old ?? {node,attribute,original:text};
      if (!found) bindings.set(node,new Map([[attribute,binding]]));
      else found.set(attribute,binding);
      const key = text.trim();
      const translated = cache.get(key);
      if (translated !== undefined) apply(binding,translated);
      else {
        const peers = queue.get(key);
        if (peers) peers.push(binding);
        else queue.set(key,[binding]);
      }
    }
    function apply(binding:Binding,translated:string) {
      if (!binding.node.isConnected || read(binding) !== binding.original) return;
      const text = binding.original.replace(binding.original.trim(),translated);
      if (text === binding.original) return;
      binding.written = text;
      write(binding,text);
    }
    function schedule() {
      if (active && !busy && !failed && !scheduled) scheduled = window.setTimeout(() => void scan(),100);
    }
    async function scan() {
      scheduled = 0;
      if (!active || busy || failed) return;
      const root = document.body;
      const queue = new Map<string,Binding[]>();
      for (const node of bindings.keys()) if (!node.isConnected) bindings.delete(node);
      const walker = document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,{
        acceptNode(node) {
          if (node instanceof Element && (node.matches(skip) || node.matches("[hidden],[aria-hidden=true]") || getComputedStyle(node).display === "none")) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node instanceof Element) {
          for (const name of attributes) if (node.hasAttribute(name)) inspect(node,name,queue);
        } else inspect(node,"",queue);
      }
      if (!queue.size) return;
      busy = true;
      setStatus(value => value ?? "waiting");
      try {
        engine ??= translator(language);
        const translate = await engine;
        const entries = [...queue];
        let batch: typeof entries = [];
        let count = 0;
        async function flush() {
          if (!batch.length || !active) return;
          const results = await translate(batch.map(([text])=>text));
          if (!active) return;
          if (results.length !== batch.length) throw new Error("Incomplete translation");
          batch.forEach(([text, targets],i) => {
            const result = results[i];
            if (typeof result !== "string") return;
            if (cache.size >= 3000 && !cache.has(text)) cache.delete(cache.keys().next().value!);
            cache.set(text,result);
            targets.forEach(binding=>apply(binding,result));
          });
          batch = []; count = 0;
        }
        for (const entry of entries) {
          if (!active) return;
          if (entry[0].length > 1100) {
            await flush();
            const chunks = entry[0].match(/[\s\S]{1,1050}(?:\s|$)|[\s\S]{1,1050}/g) ?? [];
            const parts = [];
            for (const chunk of chunks) {
              if (!active) return;
              parts.push((await translate([chunk.trim()]))[0]);
            }
            if (active) {
              const value = parts.join(" ");
              cache.set(entry[0],value);
              entry[1].forEach(binding=>apply(binding,value));
            }
            continue;
          }
          if (batch.length >= 24 || count + entry[0].length > 4500) await flush();
          batch.push(entry); count += entry[0].length;
        }
        await flush();
        if (active) setStatus("ready");
      } catch {
        failed = true;
        if (active) {
          setStatus("unavailable");
          retry = window.setTimeout(() => {
            failed = false;
            engine = undefined;
            schedule();
          }, 30_000);
        }
      } finally {
        busy = false;
        schedule();
      }
    }
    const observer = new MutationObserver(schedule);
    observer.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:attributes.slice()});
    schedule();
    return () => {
      active = false;
      window.clearTimeout(scheduled);
      window.clearTimeout(retry);
      observer.disconnect();
      for (const fields of bindings.values()) {
        for (const binding of fields.values()) {
          if (binding.written !== undefined && read(binding) === binding.written) write(binding,binding.original);
        }
      }
    };
  },[i18n,language]);

  if (!status || language==="en") return null;
  const messages = statusText[language] ?? statusText.en;
  return <p className="cs-page-translation-status" data-page-translation-status lang={languageTag(language)} role="status">
    {messages[status==="waiting"?0:status==="ready"?1:2]}
  </p>;
}
