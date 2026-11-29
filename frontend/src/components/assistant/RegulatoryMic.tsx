import { useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getRecognitionCtor } from "../applicant/VoiceCommands";
import { LANGUAGES, SPEECH_LANG, type LangCode } from "../../i18n";
import { serverCanTranscribe, toWav16k, transcribe } from "../../lib/voiceServer";

export function RegulatoryMic({onTranscript, disabled=false, active=true}:{
  onTranscript:(text:string)=>void; disabled?:boolean; active?:boolean;
}) {
  const {t,i18n}=useTranslation();
  const locale=(LANGUAGES.find(language=>language.code===i18n.language)?.code ?? "en") as LangCode;
  const [status,setStatus]=useState<"idle"|"starting"|"recording">("idle");
  const [message,setMessage]=useState("");
  const capture=useRef<{stop:()=>void;abort:()=>void}>();
  const attempt=useRef(0);

  useEffect(()=>{
    setStatus("idle");
    setMessage("");
    return ()=>{
      attempt.current++;
      capture.current?.abort();
      capture.current=undefined;
    };
  },[active,locale]);

  async function toggle() {
    if(status==="recording"){capture.current?.stop();return;}
    const id=++attempt.current;
    const current=()=>attempt.current===id;
    setStatus("starting");setMessage("");
    const receive=(text:string)=>{if(current()&&text.trim())onTranscript(text.trim().slice(0,500));};
    const finish=(note?:string)=>{if(current()){setStatus("idle");if(note)setMessage(note);}};
    const Ctor=getRecognitionCtor();
    if(Ctor){
      try{
        const recognizer=new Ctor();
        recognizer.lang=SPEECH_LANG[locale];
        recognizer.interimResults=false;
        recognizer.continuous=false;
        recognizer.onresult=event=>receive(event.results?.[0]?.[0]?.transcript ?? "");
        recognizer.onerror=()=>finish(t("voice.micFailed"));
        recognizer.onend=()=>finish();
        capture.current={stop:()=>recognizer.stop(),abort:()=>recognizer.abort()};
        recognizer.start();setStatus("recording");return;
      }catch{capture.current=undefined;}
    }
    try {
      if(!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder==="undefined" || !await serverCanTranscribe(locale)){
        finish(t("voice.micUnavailable"));return;
      }
      if(!current())return;
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      const release=()=>stream.getTracks().forEach(track=>track.stop());
      if(!current()){release();return;}
      let recorder:MediaRecorder;
      try {recorder=new MediaRecorder(stream);} catch(error){release();throw error;}
      const chunks:Blob[]=[];
      let timer=0;
      recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
      const stop=()=>{if(recorder.state!=="inactive")recorder.stop();};
      recorder.onstop=()=>{
        clearTimeout(timer);release();
        if(!current())return;
        if(!chunks.length){finish();return;}
        setStatus("starting");
        void toWav16k(new Blob(chunks,{type:recorder.mimeType})).then(wav=>current()?transcribe(wav,locale):"")
          .then(text=>{receive(text);finish();}).catch(()=>finish(t("voice.micFailed")));
      };
      capture.current={stop,abort:()=>{clearTimeout(timer);stop();release();}};
      try{recorder.start();}catch(error){release();throw error;}
      timer=window.setTimeout(stop,7000);
      setStatus("recording");
    } catch{finish(t("voice.micBlocked"));}
  }
  return <div className="reg-voice">
    <button type="button" disabled={disabled||!active||status==="starting"} aria-pressed={status==="recording"}
      onClick={()=>void toggle()}>
      {status==="recording"?<Square size={16} aria-hidden="true"/>:<Mic size={17} aria-hidden="true"/>}
      {status==="recording"?t("voice.stop"):"Dictate question"}
    </button>
    {message&&<p role="status" className="reg-meta">{message}</p>}
  </div>;
}
