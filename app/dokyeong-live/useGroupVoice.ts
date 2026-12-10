"use client";
import {useCallback,useEffect,useRef,useState} from 'react';
import {SpeechTurnBuffer,encodeSpeechWav} from '@/lib/dokyeong/speech-capture';
import {GroupVoiceQueue} from '@/lib/dokyeong/group-voice-queue';
import type {GroupMessage,GroupPage} from '@/lib/dokyeong/group-chat';
type Options={roomId:string;messages:GroupMessage[];conversationId?:string;onSend:(text:string)=>Promise<void>;onMode:(mode:'text'|'voice')=>Promise<GroupPage>;onError:(text:string)=>void};
export function useGroupVoice(options:Options) {
 const latest=useRef(options);latest.current=options;
 const [active,setActive]=useState(false),[connecting,setConnecting]=useState(false),[muted,setMuted]=useState(false),[speaker,setSpeaker]=useState(''),[listening,setListening]=useState(false),[transcribing,setTranscribing]=useState(false);
 const [captionIds,setCaptionIds]=useState<Set<string>>(()=>new Set());
 const state=useRef({active:false,muted:false,playing:false,recording:false,transcribing:false,attempt:0});
 const context=useRef<AudioContext|null>(null),stream=useRef<MediaStream|null>(null),mic=useRef<AudioNode|null>(null),processor=useRef<AudioWorkletNode|ScriptProcessorNode|null>(null);
 const request=useRef<AbortController|null>(null),queue=useRef<GroupVoiceQueue|null>(null),lastConversation=useRef(options.conversationId),cooldown=useRef(0);
 const stop=useCallback((notify=true)=>{
  const hadCall=state.current.active||!!context.current;
  state.current.attempt++;state.current.active=false;state.current.playing=false;state.current.recording=false;state.current.transcribing=false;
  queue.current?.cancel();request.current?.abort();request.current=null;
  processor.current?.disconnect();processor.current=null;mic.current?.disconnect();mic.current=null;
  stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;void context.current?.close().catch(()=>{});context.current=null;
  setCaptionIds(new Set());setActive(false);setConnecting(false);setSpeaker('');setListening(false);setTranscribing(false);
  if(notify&&hadCall)void latest.current.onMode('text').catch(()=>{});
 },[]);
 if(!queue.current)queue.current=new GroupVoiceQueue(async(message,signal)=>{
  // Finish the user's current utterance before beginning any character's voice.
  while(state.current.recording||state.current.transcribing) {
   if(signal.aborted)throw new DOMException('Aborted','AbortError');
   await new Promise(resolve=>setTimeout(resolve,50));
  }
  if(signal.aborted||!state.current.active)return;
  const audio=context.current;if(!audio)return;
  state.current.playing=true;setSpeaker(message.speakerName);
  try {
   const response=await fetch('/api/dokyeong/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({characterId:message.speakerId,text:message.content.slice(0,1400)}),signal});
   if(!response.ok){const error=await response.json().catch(()=>({}));throw Error(error.error||'목소리를 재생하지 못했어.');}
   const buffer=await audio.decodeAudioData(await response.arrayBuffer());
   if(signal.aborted||!state.current.active)return;
   await new Promise<void>((resolve,reject)=>{
    const source=audio.createBufferSource();source.buffer=buffer;source.connect(audio.destination);
    const abort=()=>{source.onended=null;try{source.stop();}catch{}source.disconnect();reject(new DOMException('Aborted','AbortError'));};
    source.onended=()=>{signal.removeEventListener('abort',abort);source.disconnect();resolve();};
    signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted){abort();return;}source.start();
   });
  }finally{state.current.playing=false;cooldown.current=state.current.recording?0:performance.now()+300;setSpeaker('');}
 },message=>setCaptionIds(previous=>new Set([...previous,message.id])));
 useEffect(()=>{if(state.current.active)queue.current?.enqueue(options.messages);},[options.messages]);
 useEffect(()=>{
  if(lastConversation.current&&lastConversation.current!==options.conversationId)queue.current?.begin(options.messages);
  lastConversation.current=options.conversationId;
 },[options.conversationId,options.messages]);
 useEffect(()=>{const onMode=latest.current.onMode;return()=>{const wasActive=state.current.active||!!context.current;stop(false);if(wasActive)void onMode('text').catch(()=>{});};},[stop,options.roomId]);
 useEffect(()=>{const hidden=()=>{if(document.hidden&&(state.current.active||context.current))stop();};document.addEventListener('visibilitychange',hidden);return()=>document.removeEventListener('visibilitychange',hidden);},[stop]);
 async function start() {
  if(state.current.active||connecting)return;
  const attempt=++state.current.attempt;setConnecting(true);
  try {
   const audio=new AudioContext();context.current=audio;await audio.resume();
   const media=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
   if(attempt!==state.current.attempt){media.getTracks().forEach(t=>t.stop());return;}
   stream.current=media;media.getAudioTracks()[0].onended=()=>stop();
   const page=await latest.current.onMode('voice');
   if(attempt!==state.current.attempt)return;
   queue.current?.begin(page.messages);lastConversation.current=page.room.conversationId;
   const capture=new SpeechTurnBuffer(audio.sampleRate),source=audio.createMediaStreamSource(media);mic.current=source;
   const frame=(data:Float32Array)=>{
    if(!state.current.active||state.current.muted||state.current.transcribing||(!state.current.recording&&performance.now()<cooldown.current)){capture.reset();state.current.recording=false;return;}
    const event=capture.push(data,state.current.playing);state.current.recording=capture.recording;
    if(event.started){queue.current?.cancel();cooldown.current=0;setListening(true);}
    if(event.completed){setListening(false);void transcribe(encodeSpeechWav(event.completed,audio.sampleRate),attempt);}
   };
   let worklet:AudioWorkletNode|null=null;
   if(audio.audioWorklet&&typeof AudioWorkletNode!=='undefined') {
    try{await audio.audioWorklet.addModule('/live-mic-capture-v1.js');worklet=new AudioWorkletNode(audio,'live-mic-capture',{channelCount:1,outputChannelCount:[1]});worklet.port.onmessage=({data}:MessageEvent<Float32Array>)=>frame(data);}catch{}
   }
   if(attempt!==state.current.attempt){worklet?.disconnect();return;}
   if(worklet){processor.current=worklet;source.connect(worklet).connect(audio.destination);}
   else {const legacy=audio.createScriptProcessor(2048,1,1);legacy.onaudioprocess=e=>{e.outputBuffer.getChannelData(0).fill(0);frame(new Float32Array(e.inputBuffer.getChannelData(0)));};processor.current=legacy;source.connect(legacy).connect(audio.destination);}
   state.current.active=true;state.current.muted=false;setMuted(false);setActive(true);
  }catch(error){if(attempt===state.current.attempt){stop();latest.current.onError(error instanceof Error&&error.name==='NotAllowedError'?'단체 음성 통화를 하려면 마이크 권한을 허용해 줘.':'음성 통화를 연결하지 못했어. 다시 시도해 줘.');}}
  finally{if(attempt===state.current.attempt)setConnecting(false);}
 }
 async function transcribe(blob:Blob,attempt:number) {
  const controller=new AbortController();request.current=controller;state.current.transcribing=true;setTranscribing(true);
  try {
   const form=new FormData();form.append('audio',blob,'speech.wav');
   const response=await fetch('/api/dokyeong/transcribe',{method:'POST',body:form,signal:controller.signal});const result=await response.json();
   if(!response.ok)throw Error(result.error||'말을 듣지 못했어.');
   if(attempt===state.current.attempt&&result.text?.trim()){queue.current?.cancel();await latest.current.onSend(result.text);}
  }catch(error){if(!controller.signal.aborted&&attempt===state.current.attempt)latest.current.onError((error as Error).message);}
  finally{if(attempt===state.current.attempt){state.current.transcribing=false;setTranscribing(false);}}
 }
 function toggleMute(){state.current.muted=!state.current.muted;setMuted(state.current.muted);if(state.current.muted)setListening(false);}
 return {active,connecting,captionIds,muted,speaker,listening,transcribing,start,stop,toggleMute,interrupt:()=>queue.current?.cancel()};
}
