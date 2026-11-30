"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import styles from "./live.module.css";
import {useCompanion} from "./useCompanion";
import {MessageSessionSettings} from "./MessageSessionSettings";
import LiveTools from "./LiveTools";
import LiveModelEditor from "./LiveModelEditor";
import {useImageJobs,ImageJobTray} from "./useImageJobs";
import CharacterAvatar from "./CharacterAvatar";
import ProfilePhotoDialog, {type ProfileCharacter} from "./ProfilePhotoDialog";
import GroupChat, {GroupCreator,useGroupRooms} from "./GroupChat";
import groupStyles from "./group-chat.module.css";
import CallStage from "./CallStage";
import { monologueContext } from "@/lib/dokyeong/call-monologue";
import { selectMutedAudioTurn } from "@/lib/dokyeong/audio-monologue";
import { useCallCamera } from "./useCallCamera";
import { selectVisualMonologueTurn } from "@/lib/dokyeong/visual-monologue";
import IncomingCallScreen from "./IncomingCallScreen";
import { resolveIncomingCall, useIncomingCall } from "./useIncomingCall";
import { encodeSpeechWav, speechRms, speechThresholds, SpeechTurnBuffer } from "@/lib/dokyeong/speech-capture";
import { isStandaloneJiwoo, usesImmediateTextReplies, STANDALONE_JIWOO_ID } from "@/lib/dokyeong/character-modes";
import { callPhotoUrl, isCallPhotoId, type CallPhoto } from "@/lib/dokyeong/call-scenes";
import { pickJiwooCallPhoto } from "@/lib/dokyeong/jiwoo-bedtime";
import { useChatScroll } from "./useChatScroll";
import { useBackSwipe } from "./useBackSwipe";

import { useSharedHistory, type Message, type ChatImage } from "./useSharedHistory";

type ChatMode = "text" | "voice";
type AppView = "list" | "chat";
type ChatFilter = "all" | "unread" | "calls";
type ReplyEvent = { type?: string; id?: unknown; scene?: unknown; waitMessage?: string; text?: unknown; data?: unknown; message?: string; endCall?: boolean };
type ChatPreview = { text: string; ts?: number };
type Phase = "off" | "listening" | "thinking" | "speaking" | "paused";
type Status = { configured: boolean; authenticated: boolean; ready: boolean; missing: string[]; providers?: { openai: boolean; gemini: boolean; elevenlabs: boolean } };
type LiveCharacter = { id: string; name: string; voice_id: string; voice_name: string; avatar_url: string | null; is_default: boolean; sort_order: number };
type LiveVoice = { voice_id: string; name: string; category: string; labels?: Record<string,string> };
type WakeLockHandle = { released: boolean; release: () => Promise<void> };
const voiceKey = (characterId: string) => `character-live-voice-v1:${characterId}`;
const callHistoryKey = "character-live-call-history-v1";
const sleepModeKey = (characterId: string) => `character-live-sleep-v1:${characterId}`;

function readVoiceOverride(character: LiveCharacter): string {
  try {
    const saved = JSON.parse(localStorage.getItem(voiceKey(character.id)) ?? "null");
    return saved?.defaultVoiceId === character.voice_id && typeof saved.voiceId === "string" ? saved.voiceId : "";
  } catch { return ""; }
}

function readSleepModeUntil(characterId: string) {
  if (!characterId || typeof window === "undefined") return 0;
  const value = Number(localStorage.getItem(sleepModeKey(characterId)) || 0);
  if (!Number.isFinite(value) || value <= Date.now()) {
    localStorage.removeItem(sleepModeKey(characterId));
    return 0;
  }
  return value;
}

function storeSleepModeUntil(characterId: string, until: number) {
  if (!characterId || typeof window === "undefined") return;
  if (!Number.isFinite(until) || until <= Date.now()) {
    localStorage.removeItem(sleepModeKey(characterId));
    return;
  }
  localStorage.setItem(sleepModeKey(characterId), String(until));
  window.setTimeout(() => {
    const saved = Number(localStorage.getItem(sleepModeKey(characterId)) || 0);
    if (saved && saved <= Date.now()) localStorage.removeItem(sleepModeKey(characterId));
  }, Math.max(0, until - Date.now()) + 250);
}

const jiwooPhotoCountsKey = "character-live-jiwoo-photo-counts-v1";

function loadJiwooPhotoCounts(): Record<string, number> {
  try {
    const value = JSON.parse(localStorage.getItem(jiwooPhotoCountsKey) ?? "{}");
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => {
      const [id, count] = entry;
      return isCallPhotoId(id) && typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
    }));
  } catch {
    return {};
  }
}

const API = "/api/dokyeong";
const labels: Record<Phase, string> = { off: "대기 중", listening: "듣고 있어", thinking: "답장 쓰는 중", speaking: "말하는 중", paused: "잠시 멈춤" };

function ChatGPTPairing() {
  const [pending, setPending] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");

  async function generateCode() {
    setPending(true);
    setError("");
    setCode("");
    try {
      const response = await fetch(API + "/handoff/pairing", { method: "POST", cache: "no-store" });
      const result = await response.json();
      if (!response.ok || typeof result.code !== "string") throw new Error(result.error);
      setCode(result.code);
    } catch {
      setError("연결 코드를 만들지 못했어. 로그인 상태를 확인하고 다시 시도해 줘.");
    } finally {
      setPending(false);
    }
  }

  return <>
    <button type="button" className={styles.newChatButton} disabled={pending} onClick={() => void generateCode()}>
      {pending ? "연결 코드 만드는 중…" : "ChatGPT 연결 코드 만들기"}
    </button>
    {code && <p role="status" className={styles.notificationHint}>
      <strong><code>{code}</code></strong><br />ChatGPT 연결 화면에 입력해 줘. 5분 동안 한 번 쓸 수 있어.
    </p>}
    {error && <p role="alert" className={styles.notificationHint}>{error}</p>}
  </>;
}

function formatMessageTime(ts?: number) {
  if (!ts) return "";
  const date = new Date(ts);
  const hour = date.getHours();
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${hour < 12 ? "오전" : "오후"} ${hour % 12 || 12}:${minute}`;
}

function formatListTime(ts?: number) {
  if (!ts) return "";
  const date = new Date(ts);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startThatDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startToday - startThatDay) / 86400000);
  if (diffDays === 0) return formatMessageTime(ts);
  if (diffDays === 1) return "어제";
  return `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

function hasMeaningfulTranscript(value: unknown) {
  const text = String(value || "").trim();
  if (!text) return false;
  if (/^[\[\(【]?(음악|잡음|소음|박수|노래|기침|숨소리|music|noise|applause|laughter)[\]\)】]?[.!?…\s]*$/iu.test(text)) return false;
  return /[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9]/u.test(text);
}

function base64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function amplifySpeech(context: AudioContext, source: AudioNode) {
  const gain = context.createGain(); gain.gain.value = 3.5;
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20;
  limiter.attack.value = 0.003; limiter.release.value = 0.15;
  source.connect(gain); gain.connect(limiter); limiter.connect(context.destination);
  return () => { source.disconnect(); gain.disconnect(); limiter.disconnect(); };
}

async function prepareChatImage(file: File): Promise<ChatImage> {
  if (!file.type.startsWith("image/")) throw new Error("이미지 파일만 보낼 수 있어.");
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("사진을 읽지 못했어."));
      el.src = objectUrl;
    });
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    const scale = Math.min(1, 1280 / Math.max(1, longest));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("사진을 처리하지 못했어.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    let quality = 0.82;
    let dataUrl = canvas.toDataURL("image/jpeg", quality);
    while (dataUrl.length > 1_650_000 && quality > 0.5) {
      quality -= 0.08;
      dataUrl = canvas.toDataURL("image/jpeg", quality);
    }
    if (dataUrl.length > 1_850_000) throw new Error("사진이 너무 커. 다른 사진으로 보내줘.");
    return { dataUrl, mimeType: "image/jpeg", name: file.name };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export default function DokyeongLive() {
  const [status, setStatus] = useState<Status | null>(null);
  const [code, setCode] = useState("");
  const [phase, setPhase] = useState<Phase>("off");
  const [chatMode, setChatMode] = useState<ChatMode>("text");
  const [view, setView] = useState<AppView>("list");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [profileCharacter,setProfileCharacter]=useState<ProfileCharacter|null>(null);
  const [groupRoomId,setGroupRoomId]=useState<string|null>(null);
  const [groupCreateOpen,setGroupCreateOpen]=useState(false);
  const groupRooms=useGroupRooms(!!status?.authenticated);
  const [listSearchOpen, setListSearchOpen] = useState(false);
  const [listQuery, setListQuery] = useState("");
  const [chatFilter, setChatFilter] = useState<ChatFilter>("all");
  const [callHistory, setCallHistory] = useState<string[]>([]);
  const [chatPreviews, setChatPreviews] = useState<Record<string, ChatPreview>>({});
  const [messages, setMessages] = useState<Message[]>([]);
  const [handoffNotice, setHandoffNotice] = useState("");
  const handoffPending = useRef(false);
  const [photoPreview, setPhotoPreview] = useState<{ image: ChatImage; alt: string; filename: string } | null>(null);
  const photoViewerRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState("");
  const [draftPhoto, setDraftPhoto] = useState<{ characterId: string; image: ChatImage } | null>(null);
  const [partial, setPartial] = useState("");
  const [generatingPhoto, setGeneratingPhoto] = useState(false);
  const [voice, setVoice] = useState(true);
  const [error, setError] = useState("");
  const [latency, setLatency] = useState<number | null>(null);
  const [callEndedBy, setCallEndedBy] = useState<string | null>(null);
  const [videoOn, setVideoOn] = useState(false);
  const videoOnRef = useRef(false);
  const [micMuted, setMicMuted] = useState(false);
  const micMutedRef = useRef(false);
  const camera = useCallCamera();
  const lastVisualReactedMotionAt = useRef(0);
  const lastVisualObservedMotionAt = useRef(0);
  const lastVisualRequestAt = useRef(0);
  const lastUserSpeechAt = useRef(0);
  const visualMonologueStarted = useRef(false);
  const lastAudioMonologueRequestAt = useRef(0);
  const audioMonologueStarted = useRef(false);
  const audioMonologueActive = useRef(false);
  const [callPhoto, setCallPhoto] = useState<string | null>(null);
  const [startingCall, setStartingCall] = useState(false);
  const startingCallRef = useRef(false);
  const [acceptedCall, setAcceptedCall] = useState<{ id: string; context: AudioContext | null } | null>(null);
  const incomingCall = useIncomingCall(!!status?.authenticated);
  const callPhotoRef = useRef<string | null>(null);
  const jiwooRecentPhotos = useRef<string[]>([]);
  const jiwooPhotoCounts = useRef<Record<string, number> | null>(null);
  const callAttempt = useRef(0);
  const [characters, setCharacters] = useState<LiveCharacter[]>([]);
  const [characterId, setCharacterId] = useState("");
  const attachedImage = draftPhoto?.characterId === characterId ? draftPhoto.image : undefined;
  const standaloneJiwoo = isStandaloneJiwoo(characterId);
  const [resetting, setResetting] = useState(false);
  const companion=useCompanion(!!status?.authenticated,characterId,groupRoomId?"list":view,phase!=="off"||startingCall||!!acceptedCall,()=>{void sharedHistory.synchronize().catch(()=>{});},messages.at(-1)?.ts||0);
  const hasMessageSession=Object.values(companion.state.characters).some(c=>c.session?.status==='active');
  const lastChatMessage = messages.at(-1);
  const waitingForJiwoo = standaloneJiwoo && view === "chat" && chatMode === "text" &&
    lastChatMessage?.role === "user" && Date.now() - (lastChatMessage.ts ?? 0) < 90_000;
  const sharedHistory = useSharedHistory(characters, !!status?.authenticated,hasMessageSession?1000:waitingForJiwoo?1250:5000);
  const imageJobs=useImageJobs(characterId,!!status?.authenticated && view === "chat" && !groupRoomId,()=>{void sharedHistory.synchronize().catch(()=>{});},(sharedHistory.histories[characterId]||[]).reduce((latest,message)=>message.role==='user'?Math.max(latest,message.ts||0):latest,0));
  const [pendingConversation, setPendingConversation] = useState<string | null>(null);
  const [notificationVisible, setNotificationVisible] = useState(true);
  const latestNotificationTap = useRef({ id: "", time: 0 });
  const swipeSurface=useRef<HTMLElement|null>(null);
  useBackSwipe(swipeSurface,goBack,view==='chat'&&!groupRoomId);
  const historyReady = sharedHistory.ready && !!sharedHistory.histories[characterId];
  const [availableVoices, setAvailableVoices] = useState<LiveVoice[]>([]);
  const [voiceId, setVoiceId] = useState("");
  const messageRef = useRef<Message[]>([]);
  const characterIdRef = useRef("");
  const voiceIdRef = useRef("");
  const defaultVoiceIdRef = useRef("");
  const loadCharacterVoice = useCallback((character: LiveCharacter) => {
    defaultVoiceIdRef.current = character.voice_id;
    voiceIdRef.current = readVoiceOverride(character);
    setVoiceId(voiceIdRef.current);
  }, []);
  const chatModeRef = useRef<ChatMode>("text");
  const phaseRef = useRef<Phase>("off");
  const running = useRef(false);
  const generation = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<number | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const audioAbortRef = useRef<Set<AbortController>>(new Set());
  const playingRef = useRef<HTMLAudioElement | null>(null);
  const activeSoundRef = useRef<AudioBufferSourceNode | null>(null);
  const pcmSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const queuedRef = useRef<Promise<void>>(Promise.resolve());
  const micWorkletRef = useRef<AudioWorkletNode | null>(null);
  const speechBufferRef = useRef<SpeechTurnBuffer | null>(null);
  const transcriptionRef = useRef<AbortController | null>(null);
  const speechQueueRef = useRef<Blob[]>([]);
  const recognizedRef = useRef<string[]>([]);
  const lastSpeechEndRef = useRef(0);
  const recordingRef = useRef(false);
  const pendingEndRef = useRef(false);
  const voicedAtRef = useRef(0);
  const startedAtRef = useRef(0);
  const loudRef = useRef(0);
  const lastInputAtRef = useRef(0);
  const wakeLockRef = useRef<WakeLockHandle | null>(null);
  const chatScroll = useChatScroll(view === "chat" && !groupRoomId, characterId, historyReady, messages, partial);
  const imagePickerRef = useRef<HTMLInputElement | null>(null);
  const editImageRef=useRef<string|undefined>(undefined);
  const draftInputRef = useRef<HTMLInputElement | null>(null);

  const setMode = (next: Phase) => { phaseRef.current = next; setPhase(next); };
  const setHistory = (next: Message[], replyTo?: string) => {
    const previous = new Set(messageRef.current.map(m => m.id));
    const added = next.filter(m => m.id && !previous.has(m.id));
    const kept = next.slice(-1000);
    messageRef.current = kept;
    setMessages(kept);
    sharedHistory.append(characterIdRef.current, added, replyTo);
  };
  useEffect(() => {
    const previews: Record<string, ChatPreview> = {};
    for (const [id, history] of Object.entries(sharedHistory.histories)) {
      const last = history.at(-1);
      if (last) previews[id] = {text:last.content || "사진", ts:last.ts};
    }
    setChatPreviews(previews);
    const saved = sharedHistory.histories[characterId];
    if (saved && phase !== "thinking" && phase !== "speaking") {
      messageRef.current = saved;
      setMessages(saved);
    }
  }, [sharedHistory.histories, characterId, phase]);

  useEffect(() => {
    fetch(`${API}/status`, { cache: "no-store" }).then((r) => r.json()).then(setStatus).catch(() => setError("서버에 연결하지 못했어."));
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/dokyeong-sw.js", { scope: "/dokyeong-live" }).catch(() => {});
  }, []);

  useEffect(() => {
    const restore = () => {
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(callHistoryKey) ?? "[]");
        if (Array.isArray(stored)) setCallHistory(stored.filter((id): id is string => typeof id === "string"));
      } catch {}
    };
    const frame = window.requestAnimationFrame(restore);
    const onStorage = (event: StorageEvent) => { if (event.key === callHistoryKey) restore(); };
    window.addEventListener("storage", onStorage);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const loadingCharacters = useRef(false);
  const loadCharacters = useCallback(async () => {
    if(loadingCharacters.current)return;
    loadingCharacters.current=true;
    try {
      const response = await fetch(`${API}/characters`, { cache: "no-store",signal:AbortSignal.timeout(60000) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "캐릭터를 불러오지 못했어.");
      const list: LiveCharacter[] = Array.isArray(data.characters) ? data.characters : [];
      setCharacters(list);
      const selected = list.find((item) => item.id === characterIdRef.current) || list.find((item) => item.is_default) || list[0];
      if (!selected) return;
      characterIdRef.current = selected.id;
      setCharacterId(selected.id);
      loadCharacterVoice(selected);

    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "캐릭터를 불러오지 못했어.");
    } finally {loadingCharacters.current=false;}
  }, [loadCharacterVoice]);
  useEffect(() => { if (status?.authenticated) void loadCharacters(); }, [status?.authenticated, loadCharacters]);

  useEffect(() => {
    if (!status?.authenticated) return;
    const refresh = () => { if (!document.hidden) void loadCharacters(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 30000);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
    };
  }, [status?.authenticated, loadCharacters]);

  const loadVoices = useCallback(async () => {
    try {
      const response = await fetch(`${API}/voices`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "목소리를 불러오지 못했어.");
      setAvailableVoices(Array.isArray(data.voices) ? data.voices : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "목소리를 불러오지 못했어.");
    }
  }, []);
  useEffect(() => { if (status?.authenticated) void loadVoices(); }, [status?.authenticated, loadVoices]);

  const keepAwake = useCallback(async () => {
    if (document.hidden || (wakeLockRef.current && !wakeLockRef.current.released)) return;
    const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockHandle> } };
    try {
      const lock = await nav.wakeLock?.request("screen");
      if (lock) wakeLockRef.current = lock;
    } catch {}
  }, []);

  const releaseWakeLock = useCallback(() => {
    const lock = wakeLockRef.current;
    wakeLockRef.current = null;
    if (lock && !lock.released) void lock.release().catch(() => {});
  }, []);

  const stopAudio = useCallback(() => {
    audioAbortRef.current.forEach((controller) => controller.abort()); audioAbortRef.current.clear();
    playingRef.current?.pause(); playingRef.current = null;
    try { activeSoundRef.current?.stop(); } catch {} activeSoundRef.current = null;
    pcmSourcesRef.current.forEach((source) => { try { source.stop(); } catch {} });
    pcmSourcesRef.current.clear();
    queuedRef.current = Promise.resolve();
  }, []);
  const interrupt = useCallback(() => {
    generation.current++; requestRef.current?.abort(); requestRef.current = null;
    stopAudio(); setPartial(""); setGeneratingPhoto(false);
    if (running.current) setMode("listening");
  }, [stopAudio]);

  function changeMicrophoneMuted(muted: boolean) {
    if (micMutedRef.current === muted) return;
    // Stop a currently generated autonomous voice turn as soon as the
    // caller unmutes so their next real spoken turn has priority.
    if (!muted && audioMonologueActive.current) interrupt();
    micMutedRef.current = muted;
    setMicMuted(muted);
    lastAudioMonologueRequestAt.current = 0;
    audioMonologueStarted.current = false;
    audioMonologueActive.current = false;
    streamRef.current?.getAudioTracks().forEach(track => { track.enabled = !muted; });
    const wasTranscribing = !!transcriptionRef.current;
    transcriptionRef.current?.abort();
    transcriptionRef.current = null;
    speechQueueRef.current = [];
    recognizedRef.current = [];
    speechBufferRef.current?.reset();
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder?.state === "recording") recorder.stop();
    recordingRef.current = false;
    pendingEndRef.current = false;
    loudRef.current = 0;
    lastInputAtRef.current = performance.now();
    if (wasTranscribing) setMode("listening");
    if (muted) {
      lastUserSpeechAt.current = 0;
      lastVisualReactedMotionAt.current = 0;
      lastVisualObservedMotionAt.current = 0;
      lastVisualRequestAt.current = 0;
      visualMonologueStarted.current = false;
    } else {
      lastUserSpeechAt.current = Date.now();
      lastVisualRequestAt.current = Date.now();
      visualMonologueStarted.current = false;
    }
  }

  const closeMic = useCallback(() => {
    if (timerRef.current) cancelAnimationFrame(timerRef.current); timerRef.current = null;
    const worklet = micWorkletRef.current; micWorkletRef.current = null;
    speechBufferRef.current?.reset();
    speechBufferRef.current = null;
    if (worklet) { worklet.port.onmessage = null; worklet.port.close(); worklet.disconnect(); }
    transcriptionRef.current?.abort(); transcriptionRef.current = null;
    speechQueueRef.current = []; recognizedRef.current = [];
    const recorder = recorderRef.current; recorderRef.current = null;
    if (recorder?.state !== "inactive") recorder?.stop();
    streamRef.current?.getTracks().forEach((track) => track.stop()); streamRef.current = null;
    contextRef.current?.close().catch(() => {}); contextRef.current = null;
    recordingRef.current = false; pendingEndRef.current = false;
  }, []);
  const endCall = useCallback(() => {
    callAttempt.current++;
    startingCallRef.current = false;
    videoOnRef.current = false; setVideoOn(false);
    micMutedRef.current = false; setMicMuted(false);
    lastAudioMonologueRequestAt.current = 0;
    audioMonologueStarted.current = false;
    audioMonologueActive.current = false;
    camera.stop();
    lastVisualReactedMotionAt.current = 0;
    lastVisualObservedMotionAt.current = 0;
    lastVisualRequestAt.current = 0;
    lastUserSpeechAt.current = 0;
    visualMonologueStarted.current = false;
    running.current = false; interrupt(); closeMic(); releaseWakeLock();
    callPhotoRef.current = null; setCallPhoto(null); setStartingCall(false);
    chatModeRef.current = "text"; setChatMode("text");
    setMode("off");
  }, [interrupt, closeMic, releaseWakeLock, camera.stop]);
  const changeJiwooPhoto = useCallback((id: string | null) => {
    if (!running.current || !isStandaloneJiwoo(characterIdRef.current)) return;
    if (id && callPhotoRef.current === id) return;
    if (id) {
      const counts = jiwooPhotoCounts.current ??= loadJiwooPhotoCounts();
      counts[id] = (counts[id] ?? 0) + 1;
      try { localStorage.setItem(jiwooPhotoCountsKey, JSON.stringify(counts)); } catch {}
      jiwooRecentPhotos.current = [id, ...jiwooRecentPhotos.current].slice(0, 4);
    }
    callPhotoRef.current = id;
    setCallPhoto(id);
  }, []);
  const showScheduledJiwooPhoto = useCallback(async () => {
    const id = characterIdRef.current;
    if (!running.current || !isStandaloneJiwoo(id)) return;
    const attempt = callAttempt.current;
    try {
      const response = await fetch(`${API}/call-photos/${id}`, { cache: "no-store", signal: AbortSignal.timeout(4000) });
      if (!response.ok) return;
      const photos: Pick<CallPhoto, "id">[] = await response.json();
      if (!running.current || id !== characterIdRef.current || attempt !== callAttempt.current ||
          callPhotoRef.current) return;
      const counts = jiwooPhotoCounts.current ??= loadJiwooPhotoCounts();
      changeJiwooPhoto(pickJiwooCallPhoto(photos.map(photo => photo.id), jiwooRecentPhotos.current, counts));
    } catch {}
  }, [changeJiwooPhoto]);
  useEffect(() => () => {
    callAttempt.current++;
    videoOnRef.current = false; setVideoOn(false);
    running.current = false;
    requestRef.current?.abort();
    audioAbortRef.current.forEach((c) => c.abort());
    closeMic();
    releaseWakeLock();
  }, [closeMic, releaseWakeLock]);

  async function login(event: FormEvent) {
    event.preventDefault(); setError("");
    const response = await fetch(`${API}/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
    const result = await response.json();
    if (!response.ok) { setError(result.error || "접속할 수 없어."); return; }
    setCode(""); const fresh = await fetch(`${API}/status`, { cache: "no-store" }); setStatus(await fresh.json());
  }

  async function playSpeech(response: Promise<Response>, signal: AbortSignal, turn: number, onStart?: () => void) {
    const upstream = await response;
    if (!upstream.ok || !upstream.body) {
      const failure=await upstream.json().catch(()=>({}));
      throw Error(failure.error||"목소리 생성에 실패했어.");
    }
    if (signal.aborted || turn !== generation.current) { upstream.body.cancel().catch(() => {}); return; }
    // MP3 MediaSource starts as soon as the first bytes arrive. Older iOS builds use the decoded-blob fallback.
    if (typeof MediaSource !== "undefined" && MediaSource.isTypeSupported("audio/mpeg")) {
      const media = new MediaSource(); const url = URL.createObjectURL(media);
      const audio = new Audio(); audio.setAttribute("playsinline", ""); audio.src = url; playingRef.current = audio;
      const outputContext = contextRef.current;
      const disconnectOutput = outputContext?.state === "running"
        ? amplifySpeech(outputContext, outputContext.createMediaElementSource(audio)) : null;
      try {
        await new Promise<void>((resolve, reject) => { media.addEventListener("sourceopen", () => resolve(), { once: true }); signal.addEventListener("abort", () => reject(Error("interrupted")), { once: true }); });
        const buffer = media.addSourceBuffer("audio/mpeg");
        const reader = upstream.body.getReader(); let started = false;
        while (true) {
          if (signal.aborted || turn !== generation.current) throw Error("interrupted");
          const { value, done } = await reader.read(); if (done) break;
          if (value?.byteLength) {
            await new Promise<void>((resolve, reject) => {
              buffer.addEventListener("updateend", () => resolve(), { once: true });
              try { buffer.appendBuffer(value); } catch (e) { reject(e); }
            });
            if (!started) { started = true; await audio.play().catch(() => { throw Error("음성 재생이 차단됐어. 통화를 다시 연결해 줘."); }); onStart?.(); }
          }
        }
        if (media.readyState === "open" && !buffer.updating) media.endOfStream();
        if (started && !audio.ended) await new Promise<void>((resolve, reject) => {
          audio.addEventListener("ended", () => resolve(), { once: true });
          audio.addEventListener("error", () => reject(Error("재생이 끊겼어.")), { once: true });
          signal.addEventListener("abort", () => reject(Error("interrupted")), { once: true });
        });
      } finally { audio.pause(); disconnectOutput?.(); audio.src = ""; URL.revokeObjectURL(url); if (playingRef.current === audio) playingRef.current = null; }
      return;
    }
    const chunks: Uint8Array[] = []; const reader = upstream.body.getReader();
    while (true) { const { value, done } = await reader.read(); if (done) break; if (value) chunks.push(value); if (signal.aborted) return; }
    if (!chunks.length || signal.aborted || turn !== generation.current) return;
    const context = contextRef.current || new AudioContext();
    if (!contextRef.current) contextRef.current = context;
    await context.resume();
    const decoded = await context.decodeAudioData(await new Blob(chunks.map((chunk) => new Uint8Array(chunk)), { type: "audio/mpeg" }).arrayBuffer());
    await new Promise<void>((resolve, reject) => {
      const source = context.createBufferSource(); activeSoundRef.current = source; source.buffer = decoded;
      const disconnectOutput = amplifySpeech(context, source);
      source.onended = () => { disconnectOutput(); if (activeSoundRef.current === source) activeSoundRef.current = null; resolve(); };
      signal.addEventListener("abort", () => { try { source.stop(); } catch {} reject(Error("interrupted")); }, { once: true });
      source.start();
      onStart?.();
    });
  }

  function queueSpeech(text: string, turn: number, onStart?: () => void) {
    if (chatModeRef.current !== "voice" || !voice || turn !== generation.current) return;
    // Keep chat reactions in the history, but do not ask TTS to pronounce them.
    const spokenText = text.replace(/[ㅋㅎㅠㅜ]+/g, "").replace(/^[\s,;:.!?]+/, "").replace(/\s{2,}/g, " ").trim();
    if (!/[\p{L}\p{N}]/u.test(spokenText)) return;
    const controller = new AbortController(); audioAbortRef.current.add(controller);
    // Send one complete reply per TTS request so ElevenLabs keeps one voice, breath, and prosody curve.
    const response = fetch(`${API}/tts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: spokenText, characterId: characterIdRef.current || null, voiceId: voiceIdRef.current || null, defaultVoiceId: defaultVoiceIdRef.current }), signal: controller.signal });
    queuedRef.current = queuedRef.current.catch(() => {}).then(async () => {
      if (controller.signal.aborted || turn !== generation.current) return;
      setMode("speaking");
      try { await playSpeech(response, controller.signal, turn, onStart); }
      catch (err) { if (!controller.signal.aborted && turn === generation.current) setError(err instanceof Error ? err.message : "음성 재생이 끊겼어."); }
      finally { audioAbortRef.current.delete(controller); }
    });
  }

  async function reply(userText: string, image?: ChatImage, openingCallId?: string, speechEndedAt?: number, visualOnly = false, visualFollowUp = false, audioOnlyMonologue = false) {
    const requestCharacterId = characterIdRef.current;
    const realtime = chatModeRef.current === "voice";
    const immediateText = usesImmediateTextReplies(requestCharacterId) && !realtime;
    const text = userText.trim().slice(0, 1500);
    if (!text && !image && !openingCallId && !visualOnly && !audioOnlyMonologue) { if (running.current) setMode("listening"); return; }
    if (!historyReady || resetting) { setError("대화 기록을 불러온 뒤 다시 보내줘."); return; }
    const editSource=editImageRef.current;editImageRef.current=undefined;
    interrupt(); const turn = generation.current;
    const start = speechEndedAt ?? performance.now(); setLatency(null); setError("");
    const recordAudioStart = (bufferDelayMs = 0) => {
      if (turn === generation.current) setLatency(Math.round(performance.now() - start + bufferDelayMs));
    };
    const incoming = { id: crypto.randomUUID(), role: "user" as const, content: text, ts: Date.now(), image };
    const autonomous = visualOnly || audioOnlyMonologue;
    const conversation = openingCallId || autonomous ? [...messageRef.current] : [...messageRef.current, incoming];
    if (!openingCallId && !autonomous) setHistory(conversation, immediateText ? incoming.id : undefined);
    setMode("thinking");
    const controller = new AbortController(); requestRef.current = controller;

    let photoPlan: {scene:string;waitMessage:string}|null=null;
    let full = "";
    let complete = false;
    let textCommitted = false;
    let gotStreamingAudio = false;
    let streamingAudioComplete = false;
    let jiwooWillHangUp = false;
    let firstAudio = true;
    let pcmNextAt = 0;
    let lastPcmEnd: Promise<void> = Promise.resolve();

    const commitText = (value?: string) => {
      const completed = (value || full).trim();
      if (!completed || textCommitted || turn !== generation.current) return;
      full = completed;
      textCommitted = true;
      complete = true;
      setHistory([...conversation, { id: crypto.randomUUID(), role: "assistant", content: completed, ts: Date.now() }]);
      setPartial("");
    };

    const playPcmChunk = (encoded: string) => {
      if (!voice || controller.signal.aborted || turn !== generation.current) return false;
      const context = contextRef.current;
      if (!context || context.state !== "running") return false;

      const bytes = base64ToBytes(encoded);
      const sampleCount = Math.floor(bytes.byteLength / 2);
      if (!sampleCount) return false;

      const audioBuffer = context.createBuffer(1, sampleCount, 24000);
      const channel = audioBuffer.getChannelData(0);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i < sampleCount; i++) channel[i] = view.getInt16(i * 2, true) / 32768;

      const source = context.createBufferSource();
      source.buffer = audioBuffer;
      pcmSourcesRef.current.add(source);
      const disconnectOutput = amplifySpeech(context, source);

      const now = context.currentTime;
      const startAt = pcmNextAt > now ? pcmNextAt : now + (firstAudio ? 0.12 : 0.035);
      pcmNextAt = startAt + audioBuffer.duration;

      lastPcmEnd = new Promise<void>((resolve) => {
        source.onended = () => {
          disconnectOutput();
          pcmSourcesRef.current.delete(source);
          resolve();
        };
      });
      source.start(startAt);

      if (firstAudio) {
        firstAudio = false;
        recordAudioStart((startAt - now) * 1000);
        setMode("speaking");
      }
      return true;
    };

    try {
      if (!openingCallId && !autonomous) await sharedHistory.synchronize();
      if (immediateText || controller.signal.aborted) return;
      const cameraFrames = realtime && isStandaloneJiwoo(requestCharacterId) && camera.stream ? camera.getFrames() : [];
      if (visualOnly && !cameraFrames.length) return;
      const activeSleepModeUntil = readSleepModeUntil(requestCharacterId);
      // Retain the caller's latest real topic after many autonomous camera-only
      // turns have pushed that message outside the model's rolling history.
      const earlierUserCue = autonomous
        ? [...messageRef.current].reverse().find(m =>
            m.role === "user" && m.content.trim() &&
            typeof m.ts === "number" && Date.now() - m.ts <= 30 * 60 * 1000)?.content.trim().slice(0, 180)
        : undefined;
      const autonomousContext = autonomous ? monologueContext(conversation) : undefined;
      const response = await fetch(`${API}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: (autonomousContext?.messages ?? conversation.slice(-24)).map((m, index, arr) => {
            return {
              role: m.role,
              content: m.content || (m.image ? "[사진을 보냈어]" : ""),
              image: index === arr.length - 1 && m.image
                ? { mimeType: m.image.mimeType, data: m.image.dataUrl.split(",")[1] || "" }
                : undefined,
            };
          }),
          voice: realtime && voice,
          realtime,
          speechTranscript: speechEndedAt !== undefined,
          videoCall: realtime && (videoOnRef.current || !!camera.stream),
          ...(cameraFrames.length ? { cameraFrames } : {}),
          visualOnly,
          visualFollowUp: visualOnly && visualFollowUp,
          audioOnlyMonologue,
          monologueTurn: autonomousContext?.monologueTurn,
          recentUserCue: autonomous ? earlierUserCue : undefined,
          microphoneMuted: realtime && micMutedRef.current,
          callPhoto: running.current && realtime ? callPhotoRef.current : undefined,
          requestId: openingCallId ? undefined : conversation.at(-1)?.id,
          openingCallId,
          sourceMessageId:editSource,
          characterId: requestCharacterId || null,
          voiceId: voiceIdRef.current || null,
          defaultVoiceId: defaultVoiceIdRef.current,
          sleepModeUntil: activeSleepModeUntil,
        }),
        signal: controller.signal,
      });

      const sleepModeHeader = response.headers.get("X-Dokyeong-Sleep-Until");
      if (sleepModeHeader !== null) {
        storeSleepModeUntil(requestCharacterId, Number(sleepModeHeader));
      }

      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({}));
        throw Error(body.error || "응답을 받지 못했어.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });

        let end: number;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          if (!line) continue;

          let event: ReplyEvent;
          try { event = JSON.parse(line); } catch { continue; }
          if (!event || typeof event !== "object") continue;
          if (turn !== generation.current) return;

          if (event.type === "call_photo" && running.current && requestCharacterId === characterIdRef.current &&
            (event.id === null || isCallPhotoId(event.id))) {
            callPhotoRef.current = event.id;
            setCallPhoto(event.id);
          }
          if (event.type === "jiwoo_photo" && standaloneJiwoo && running.current &&
              requestCharacterId === characterIdRef.current && isCallPhotoId(event.id)) changeJiwooPhoto(event.id);
          if(event.type==="queued"){setPartial("");return;}
          if(event.type==="photo" && typeof event.scene==="string") {photoPlan={scene:event.scene,waitMessage:event.waitMessage||"잠깐만, 사진 찍어서 보내줄게."};setPartial("");}
          if (event.type === "delta" && typeof event.text === "string") {
            full += event.text;
            if (!textCommitted) setPartial(full);
          }

          if (event.type === "text_done") {
            if (typeof event.text === "string" && event.text.trim()) full = event.text;
            commitText(full);
          }

          if (event.type === "audio" && typeof event.data === "string") {
            gotStreamingAudio = playPcmChunk(event.data) || gotStreamingAudio;
          }

          if (event.type === "audio_done") streamingAudioComplete = true;

          if (event.type === "error") {
            if (full.trim()) {
              commitText(full);
              complete = true;
            } else {
              throw Error(event.message || "응답을 받지 못했어.");
            }
          }

          if (event.type === "done") {
            if (typeof event.text === "string" && event.text.trim()) full = event.text;
            commitText(full);
            complete = !!full.trim();
            jiwooWillHangUp = realtime && isStandaloneJiwoo(requestCharacterId) && event.endCall === true;
          }
        }
      }

      if(photoPlan){
        setGeneratingPhoto(true);setPartial("");
        const waiting:Message={id:crypto.randomUUID(),role:"assistant",content:photoPlan.waitMessage,ts:Date.now()};
        setHistory([...conversation,waiting]);
        if(chatModeRef.current==="voice" && voice){queueSpeech(waiting.content,turn);}
        await sharedHistory.synchronize();
        const response=await fetch(`${API}/images`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({characterId:requestCharacterId,requestId:crypto.randomUUID(),text:text||"이 사진의 문맥대로 사진을 보내줘.",scene:photoPlan.scene,sourceMessageId:editSource||(/(이|그|방금|아까).{0,6}(사진|이미지)|옷만|배경만|수정|바꿔/.test(text)?[...conversation].reverse().find(m=>m.role==="assistant"&&m.image)?.id:undefined),context:conversation.slice(-8).map(m=>`${m.role}: ${m.content}`).join("\n").slice(-6000)}),signal:controller.signal});
        const result=await response.json();if(!response.ok)throw Error(result.error||"사진을 만들지 못했어.");
        if(turn!==generation.current)return;
        if(result.message)setHistory([...messageRef.current,result.message]);
        await sharedHistory.synchronize();
        if(chatModeRef.current==="voice" && voice)await queuedRef.current;
        return;
      }
      // If the transport ended after deltas but before a final marker, keep the answer instead of erasing it.
      if (!textCommitted && full.trim()) commitText(full);
      if (!complete || !full.trim()) throw Error("답장을 끝까지 받지 못했어.");

      if (chatModeRef.current === "voice" && voice) {
        if (gotStreamingAudio) {
          await lastPcmEnd;
          // A missing final marker should not delete text or surface a fatal UI error.
          if (!streamingAudioComplete) setMode("listening");
        } else {
          queueSpeech(full.trim(), turn, recordAudioStart);
          await queuedRef.current;
        }
      }
      if (jiwooWillHangUp) {
        await new Promise(resolve => setTimeout(resolve, 400));
        if (turn === generation.current && !controller.signal.aborted && running.current &&
            !recordingRef.current && !pendingEndRef.current && !transcriptionRef.current) {
          endCall();
          setCallEndedBy(requestCharacterId);
        }
      }
    } catch (err) {
      if (!controller.signal.aborted && turn === generation.current) {
        if (visualOnly) visualMonologueStarted.current = false;
        if (audioOnlyMonologue) audioMonologueStarted.current = false;
        if (full.trim()) {
          commitText(full);
        } else {
          setError(err instanceof Error ? err.message : "연결이 끊겼어.");
          setPartial("");
        }
      }
    } finally {
      if (audioOnlyMonologue) audioMonologueActive.current = false;
      if (turn === generation.current) {
        setGeneratingPhoto(false);
        requestRef.current = null;
        if (running.current) {
          loudRef.current = 0;
          lastInputAtRef.current = performance.now();
          setMode("listening");
        } else setMode("off");
      }
    }
  }

  // Keep chatting while the caller is quiet and moving, without interrupting
  // their speech or stacking overlapping model/TTS requests.
  useEffect(() => {
    if (!camera.stream || !standaloneJiwoo) {
      lastVisualReactedMotionAt.current = 0;
      lastVisualObservedMotionAt.current = 0;
      lastVisualRequestAt.current = 0;
      visualMonologueStarted.current = false;
      return;
    }
    const timer = window.setInterval(() => {
      const motion = camera.getMotion();
      if (motion && motion.at > lastUserSpeechAt.current && motion.at > lastVisualObservedMotionAt.current) {
        lastVisualObservedMotionAt.current = motion.at;
      }
      if (!running.current || !voice || document.hidden || !historyReady || phaseRef.current !== "listening" ||
          (!micMutedRef.current && (recordingRef.current || pendingEndRef.current || transcriptionRef.current))) return;
      if (camera.getFrames().length < 2) return;
      const now = Date.now();
      const turn = selectVisualMonologueTurn({
        now,
        lastMotionAt: lastVisualObservedMotionAt.current,
        reactedMotionAt: lastVisualReactedMotionAt.current,
        lastRequestAt: lastVisualRequestAt.current,
        lastSpeechAt: lastUserSpeechAt.current,
        hasStarted: visualMonologueStarted.current,
        microphoneMuted: micMutedRef.current,
      });
      if (!turn) return;
      lastVisualReactedMotionAt.current = lastVisualObservedMotionAt.current;
      lastVisualRequestAt.current = now;
      visualMonologueStarted.current = true;
      void reply("", undefined, undefined, undefined, true, turn === "followup");
    }, 1200);
    return () => window.clearInterval(timer);
  }, [camera.stream, camera.getMotion, camera.getFrames, standaloneJiwoo, historyReady, voice]);

  // Audio-only mute mode doesn't require a camera. Continue one short roleplay
  // turn after each completed model + TTS response; never overlap audio turns.
  useEffect(() => {
    if (!standaloneJiwoo || !micMuted || camera.stream) return;
    const timer = window.setInterval(() => {
      if (!running.current || !voice || !historyReady || phaseRef.current !== "listening" ||
          requestRef.current || transcriptionRef.current || recordingRef.current || pendingEndRef.current) return;
      const turn = selectMutedAudioTurn({
        now: Date.now(),
        lastRequestAt: lastAudioMonologueRequestAt.current,
        hasStarted: audioMonologueStarted.current,
        microphoneMuted: micMutedRef.current,
        videoOn: videoOnRef.current,
        cameraOn: !!camera.stream,
      });
      if (!turn) return;
      lastAudioMonologueRequestAt.current = Date.now();
      audioMonologueStarted.current = true;
      audioMonologueActive.current = true;
      void reply("", undefined, undefined, undefined, false, false, true);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [standaloneJiwoo, micMuted, camera.stream, voice, historyReady]);

  async function onSpeech(blob: Blob) {
    if (!running.current || micMutedRef.current || blob.size < 1000) return;
    lastUserSpeechAt.current = Date.now();
    lastVisualObservedMotionAt.current = 0;
    lastVisualReactedMotionAt.current = 0;
    visualMonologueStarted.current = false;
    audioMonologueStarted.current = false;
    lastAudioMonologueRequestAt.current = 0;
    lastSpeechEndRef.current = performance.now();
    speechQueueRef.current.push(blob);
    if (transcriptionRef.current) return;
    interrupt();
    setMode("thinking"); setError("");
    const controller = new AbortController();
    transcriptionRef.current = controller;
    try {
      while (speechQueueRef.current.length && !controller.signal.aborted) {
        const audio = speechQueueRef.current.shift()!;
        const extension = audio.type.includes("wav") ? "wav" : audio.type.includes("mp4") ? "mp4" : "webm";
        const form = new FormData();
        form.append("audio", audio, `speech.${extension}`);
        try {
          const response = await fetch(`${API}/transcribe`, { method: "POST", body: form, signal: controller.signal });
          const result = await response.json();
          if (controller.signal.aborted || !running.current || micMutedRef.current) return;
          if (!response.ok) { setError(result.error || "못 들었어."); continue; }
          if (hasMeaningfulTranscript(result.text)) {
            lastInputAtRef.current = performance.now();
            recognizedRef.current.push(String(result.text));
          }
        } catch {
          if (controller.signal.aborted || !running.current || micMutedRef.current) return;
          setError("음성을 받아쓰는 중에 연결이 끊겼어.");
        }
      }
    } finally {
      if (transcriptionRef.current === controller) transcriptionRef.current = null;
    }
    if (controller.signal.aborted || !running.current || micMutedRef.current || recordingRef.current || pendingEndRef.current) return;
    const text = recognizedRef.current.join(" ");
    recognizedRef.current = [];
    if (text) {
      await reply(text, undefined, undefined, lastSpeechEndRef.current);
    }
    else {
      setError(previous => previous || "말을 잘 못 들었어. 한 번만 다시 말해줘.");
      setMode("listening");
    }
  }

  async function startCall(preparedContext?: AudioContext | null, openingCallId?: string) {
    if (startingCallRef.current || running.current) {
      if (preparedContext) void preparedContext.close().catch(() => {});
      return;
    }
    setError(""); setCallEndedBy(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      if (preparedContext) void preparedContext.close().catch(() => {});
      setError("이 브라우저는 마이크 녹음을 지원하지 않아.");
      return;
    }
    const attempt = ++callAttempt.current;
    startingCallRef.current = true;
    setStartingCall(true);
    try {
      const context = preparedContext ?? new AudioContext();
      contextRef.current = context;
      const audioReady = context.resume().then(() => true, () => false);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (attempt !== callAttempt.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      stream.getAudioTracks().forEach(track => { track.enabled = !micMutedRef.current; });
      streamRef.current = stream;
      if (!await audioReady) throw Error("Audio context unavailable");
      if (attempt !== callAttempt.current) return;
      const source = context.createMediaStreamSource(stream);
      const micInput = context.createBiquadFilter();
      micInput.type = "highpass"; micInput.frequency.value = 70;
      source.connect(micInput);
      const onSpeechStart = () => {
        if (micMutedRef.current) return;
        lastUserSpeechAt.current = Date.now();
        lastVisualObservedMotionAt.current = 0;
        lastVisualReactedMotionAt.current = 0;
        visualMonologueStarted.current = false;
        if (phaseRef.current === "speaking" || (phaseRef.current === "thinking" && !transcriptionRef.current)) interrupt();
        lastInputAtRef.current = performance.now();
        setMode("listening");
      };
      const idle = () => {
        if (micMutedRef.current) return false;
        if (phaseRef.current !== "listening" || recordingRef.current || pendingEndRef.current || transcriptionRef.current ||
            performance.now() - lastInputAtRef.current < 60_000) return false;
        endCall();
        setError("1분 동안 말이 없어서 마이크를 껐어.");
        return true;
      };
      stream.getAudioTracks()[0].onended = () => {
        if (attempt === callAttempt.current && running.current) { endCall(); setError("마이크가 끊겼어. 다시 연결해 줘."); }
      };

      let worklet: AudioWorkletNode | null = null;
      if (context.audioWorklet && typeof AudioWorkletNode !== "undefined") {
        try {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              context.audioWorklet.addModule("/live-mic-capture-v1.js"),
              new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Mic worklet timeout")), 2500); }),
            ]);
          } finally { clearTimeout(timer); }
          if (attempt !== callAttempt.current) return;
          worklet = new AudioWorkletNode(context, "live-mic-capture", {
            channelCount: 1, channelCountMode: "explicit", outputChannelCount: [1],
          });
        } catch { /* Older browsers fall back to MediaRecorder below. */ }
      }
      if (attempt !== callAttempt.current) return;
      if (!worklet && typeof MediaRecorder === "undefined") {
        endCall(); setError("이 브라우저는 마이크 녹음을 지원하지 않아."); return;
      }
      running.current = true;
      chatModeRef.current = "voice"; setChatMode("voice");
      lastInputAtRef.current = performance.now(); setMode("listening"); void keepAwake();
      const calledId = characterIdRef.current;
      if (calledId && !callHistory.includes(calledId)) {
        const next = [...callHistory, calledId];
        setCallHistory(next);
        try { localStorage.setItem(callHistoryKey, JSON.stringify(next)); } catch {}
      }
      if (!callPhotoRef.current) void showScheduledJiwooPhoto();
      // Give the caller the first turn before microphone input can interrupt playback.
      let greetingPending = Boolean(openingCallId);
      if (openingCallId) {
        void reply("", undefined, openingCallId).finally(() => { greetingPending = false; });
      }

      if (worklet) {
        micWorkletRef.current = worklet;
        const capture = new SpeechTurnBuffer(context.sampleRate);
        speechBufferRef.current = capture;
        worklet.port.onmessage = ({data}: MessageEvent<Float32Array>) => {
          if (!running.current || attempt !== callAttempt.current || greetingPending || micMutedRef.current || idle()) return;
          const event = capture.push(data, phaseRef.current === "speaking");
          recordingRef.current = capture.recording;
          if (event.started) onSpeechStart();
          if (event.completed) void onSpeech(encodeSpeechWav(event.completed, context.sampleRate));
        };
        worklet.onprocessorerror = () => {
          if (attempt === callAttempt.current && running.current) { endCall(); setError("마이크 녹음이 멈췄어. 다시 연결해 줘."); }
        };
        // The processor emits silence; the destination keeps the capture graph running.
        micInput.connect(worklet).connect(context.destination);
        return true;
      }

      const analyser = context.createAnalyser(); analyser.fftSize = 2048; micInput.connect(analyser);
      const mime = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find(type => MediaRecorder.isTypeSupported(type));

      const beginUtterance = (time: number) => {
        if (!running.current || micMutedRef.current || recordingRef.current || pendingEndRef.current) return;
        const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        const chunks: Blob[] = [];
        recorderRef.current = recorder;
        recordingRef.current = true;
        pendingEndRef.current = false;
        startedAtRef.current = time;
        voicedAtRef.current = time;
        loudRef.current = 0;

        recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
        recorder.onstop = () => {
          if (recorderRef.current !== recorder || attempt !== callAttempt.current) return;
          recorderRef.current = null;
          recordingRef.current = false;
          pendingEndRef.current = false;
          if (!running.current || !chunks.length) return;
          const utterance = new Blob(chunks, { type: recorder.mimeType || mime || "audio/webm" });
          if (utterance.size >= 1000) void onSpeech(utterance);
        };
        recorder.start();
      };

      const finishUtterance = () => {
        if (!recordingRef.current || pendingEndRef.current) return;
        pendingEndRef.current = true;
        const recorder = recorderRef.current;
        recordingRef.current = false;
        if (recorder?.state === "recording") recorder.stop();
        else pendingEndRef.current = false;
      };

      const data = new Float32Array(analyser.fftSize); let lastFrame = 0; let noise = 0.0025;
      const loop = (time: number) => {
        if (!running.current || attempt !== callAttempt.current) return;
        timerRef.current = requestAnimationFrame(loop);
        if (greetingPending || micMutedRef.current || idle()) return;
        if (time - lastFrame < 40) return; lastFrame = time;
        analyser.getFloatTimeDomainData(data);
        const rms = speechRms(data);
        const speaking = phaseRef.current === "speaking";
        const threshold = speechThresholds(noise, speaking);
        if (!recordingRef.current && !speaking && rms < threshold.start) noise = noise * 0.985 + rms * 0.015;
        loudRef.current = rms >= threshold.start ? loudRef.current + 1 : 0;

        if (!recordingRef.current && !pendingEndRef.current && loudRef.current >= (speaking ? 3 : 1)) {
          beginUtterance(time);
          onSpeechStart();
        }

        if (recordingRef.current) {
          if (rms >= threshold.hold) voicedAtRef.current = time;
          if (time - voicedAtRef.current >= 1100 || time - startedAtRef.current >= 25_000) finishUtterance();
        }
      };
      timerRef.current = requestAnimationFrame(loop);
      return true;
    } catch {
      if (attempt === callAttempt.current) { endCall(); setError("마이크 권한을 확인하고 다시 눌러줘."); }
    } finally {
      if (attempt === callAttempt.current) {
        startingCallRef.current = false;
        setStartingCall(false);
      }
    }
  }

  useEffect(() => {
    const recover = () => {
      if (document.hidden && running.current) {
        releaseWakeLock(); interrupt(); closeMic(); setMode("paused");
      } else if (!document.hidden && running.current && phaseRef.current !== "paused") {
        void keepAwake();
      }
    };
    document.addEventListener("visibilitychange", recover);
    return () => document.removeEventListener("visibilitychange", recover);
  }, [interrupt, closeMic, keepAwake, releaseWakeLock]);

  async function restart(keepMemory=true) {
    if (resetting || !historyReady) return;
    endCall(); setResetting(true); setDraftPhoto(null);
    const id = characterIdRef.current;
    try {
      await sharedHistory.reset(id,keepMemory);
      if (characterIdRef.current === id) {
        messageRef.current = []; setMessages([]); setPartial(""); setError(""); setLatency(null);
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "새 대화를 시작하지 못했어."); }
    finally { setResetting(false); }
  }
  function switchChatMode(next: ChatMode) {
    if (next === chatModeRef.current) return;
    if (chatModeRef.current === "voice" || running.current || phaseRef.current === "speaking" || phaseRef.current === "thinking") endCall();
    else stopAudio();
    chatModeRef.current = next;
    setChatMode(next);
    setError("");
  }
  function switchCharacter(nextId: string) {
    const next = characters.find((item) => item.id === nextId);
    if (!next || next.id === characterIdRef.current) return;
    endCall();
    characterIdRef.current = next.id;
    setCharacterId(next.id);
    if(window.history.state?.characterLive==="chat")window.history.replaceState({characterLive:"chat",characterId:next.id},"",`/dokyeong-live?character=${next.id}`);
    loadCharacterVoice(next);
    const saved = sharedHistory.histories[next.id] || [];
    messageRef.current = saved; setMessages(saved); setPartial(""); setError(""); setLatency(null);
  }
  function changeVoice(nextVoiceId: string) {
    if (nextVoiceId === voiceIdRef.current) return;
    voiceIdRef.current = nextVoiceId;
    setVoiceId(nextVoiceId);
    try {
      const key = voiceKey(characterIdRef.current);
      if (nextVoiceId) localStorage.setItem(key, JSON.stringify({ voiceId: nextVoiceId, defaultVoiceId: defaultVoiceIdRef.current }));
      else localStorage.removeItem(key);
    } catch {}
    if (phaseRef.current === "speaking" || phaseRef.current === "thinking") interrupt();
    else stopAudio();
  }
  function openConversation(nextId: string) {
    setGroupRoomId(null);
    if (!characters.some(item => item.id === nextId)) return;
    switchCharacter(nextId);setSettingsOpen(false);
    const url=`/dokyeong-live?character=${encodeURIComponent(nextId)}`;
    if(window.history.state?.characterLive==="chat")window.history.replaceState({characterLive:"chat",characterId:nextId},"",url);
    else window.history.pushState({characterLive:"chat",characterId:nextId},"",url);
    setView("chat");
  }
  function openGroupConversation(id:string) {
    endCall();switchChatMode("text");setSettingsOpen(false);setGroupCreateOpen(false);setGroupRoomId(id);setView("chat");
    window.history.pushState({characterLive:"group",roomId:id},"",`/dokyeong-live?room=${id}`);
  }
  function answerIncomingCall(id: string, context: AudioContext | null) {
    incomingCall.dismiss(id);
    if (running.current || startingCallRef.current || document.hidden) {
      if (context) void context.close().catch(() => {});
      void resolveIncomingCall(id, "failed").catch(() => {});
      return;
    }
    openConversation(STANDALONE_JIWOO_ID);
    switchChatMode("voice");
    setAcceptedCall({ id, context });
  }
  const acceptedCallAttempt = useRef("");
  useEffect(() => {
    if (!acceptedCall || acceptedCallAttempt.current === acceptedCall.id) return;
    acceptedCallAttempt.current = acceptedCall.id;
    setAcceptedCall(null);
    if (view === "chat" && standaloneJiwoo && chatMode === "voice" && historyReady && !resetting) {
      void startCall(acceptedCall.context, acceptedCall.id).then(started => {
        if (!started) void resolveIncomingCall(acceptedCall.id, "failed").catch(() => {});
      });
    } else {
      if (acceptedCall.context) void acceptedCall.context.close().catch(() => {});
      void resolveIncomingCall(acceptedCall.id, "failed").catch(() => {});
    }
  }, [acceptedCall, view, standaloneJiwoo, chatMode, historyReady, resetting]);

  function goBack(){
    if(profileCharacter){setProfileCharacter(null);return false;}
    if(groupCreateOpen){setGroupCreateOpen(false);return false;}
    const viewer = photoViewerRef.current;
    if (viewer?.open) { viewer.close(); return false; }
    if(settingsOpen){setSettingsOpen(false);return false;}
    endCall();setSettingsOpen(false);
    if(["chat","group"].includes(window.history.state?.characterLive)){setGroupRoomId(null);window.history.back();return true;}
    setGroupRoomId(null);setView("list");return false;
  }
  useEffect(() => {
    let active = true;
    const queueConversation = (id: unknown, tap?: unknown) => {
      if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) return;
      if (typeof tap === "string" && tap) {
        const time = Number(tap.split("-")[0]);
        if (!Number.isFinite(time) || Date.now() - time > 120_000 ||
            tap === latestNotificationTap.current.id || time < latestNotificationTap.current.time) return;
        latestNotificationTap.current = { id: tap, time };
      }
      setPendingConversation(id);
    };
    const recoverNotification = async () => {
      if (!active || document.hidden || !window.caches) return;
      try {
        const cache = await window.caches.open("live-notification-navigation-v1");
        const keys = await cache.keys();
        const notices = await Promise.all(keys.map(async key => {
          const response = await cache.match(key);
          return response?.json().catch(() => null);
        }));
        if (!active || document.hidden) return;
        const newest = notices.filter(item => item?.type === "OPEN_CHARACTER" && typeof item.tap === "string")
          .sort((a, b) => Number(b.tap.split("-")[0]) - Number(a.tap.split("-")[0]))[0];
        if (newest) queueConversation(newest.characterId, newest.tap);
        await Promise.all(keys.map(key => cache.delete(key)));
      } catch {
        // The launch URL and service-worker messages can also carry the target.
      }
    };

    const params = new URLSearchParams(window.location.search);
    if (params.get("notification") === "1") queueConversation(params.get("character"), params.get("tap"));
    // Consume notification intent once. Previous chat URLs/history are not launch intent.
    const groupLaunch=params.get("room");
    if(groupLaunch&&/^[a-f0-9-]{36}$/i.test(groupLaunch)){setGroupRoomId(groupLaunch);setView("chat");window.history.replaceState({characterLive:"group",roomId:groupLaunch},"",`/dokyeong-live?room=${groupLaunch}`);}
    else window.history.replaceState({characterLive:"list"},"","/dokyeong-live");
    const open = (event: MessageEvent) => {
      if (event.data?.type === "OPEN_CHARACTER") queueConversation(event.data.characterId, event.data.tap);
    };
    const visibility = () => {
      setNotificationVisible(!document.hidden);
      if (!document.hidden) {
        void recoverNotification();
      } else if (!running.current) {
        setView("list"); setGroupRoomId(null); setProfileCharacter(null); setSettingsOpen(false); setPhotoPreview(null);
        window.history.replaceState({characterLive:"list"},"","/dokyeong-live");
      }
    };
    const foreground = () => {
      setNotificationVisible(!document.hidden);
      void recoverNotification();
    };
    navigator.serviceWorker?.addEventListener("message", open);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", foreground);
    window.addEventListener("pageshow", foreground);
    foreground();
    return () => {
      active = false;
      navigator.serviceWorker?.removeEventListener("message", open);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", foreground);
      window.removeEventListener("pageshow", foreground);
    };
  }, []);
  useEffect(() => {
    if (!pendingConversation || !status?.authenticated || !characters.length || !notificationVisible || document.hidden) return;
    if (characters.some(item => item.id === pendingConversation)) {
      if (characterIdRef.current !== pendingConversation || !running.current) switchChatMode("text");
      openConversation(pendingConversation);
    }
    setPendingConversation(null);
  }, [status?.authenticated, pendingConversation, characters, notificationVisible]);
  useEffect(()=>{
    const pop=(event:PopStateEvent)=>{
      photoViewerRef.current?.close();
      endCall();setSettingsOpen(false);
      if(event.state?.characterLive==="group"){setGroupRoomId(event.state.roomId);setView("chat");return;}
      setGroupRoomId(null);setProfileCharacter(null);
      if(event.state?.characterLive==="chat"){
        const id=event.state.characterId;const next=characters.find(c=>c.id===id);
        if(next){characterIdRef.current=id;setCharacterId(id);messageRef.current=sharedHistory.histories[id]||[];setMessages(messageRef.current);loadCharacterVoice(next);}
        setView(next ? "chat" : "list");
      }else setView("list");
    };
    window.addEventListener("popstate",pop);
    return()=>{window.removeEventListener("popstate",pop);};
  },[characters,sharedHistory.histories,endCall,loadCharacterVoice]);

  async function attachPickedImage(file?: File) {
    if (!file) return;
    const owner = characterIdRef.current;
    if (imagePickerRef.current) imagePickerRef.current.value = "";
    try {
      setError("");
      const image = await prepareChatImage(file);
      if (owner === characterIdRef.current) setDraftPhoto({ characterId: owner, image });
    } catch (cause) {
      if (owner === characterIdRef.current) setError(cause instanceof Error ? cause.message : "사진을 첨부하지 못했어.");
    }
  }
  function submitText(event: FormEvent) {
    event.preventDefault();
    if (!historyReady || resetting) return;
    // Read the DOM value so the final Korean IME syllable is included.
    const value = draftInputRef.current?.value ?? draft;
    if (!value.trim() && !attachedImage) return;
    if (standaloneJiwoo && handoffPending.current) return;
    if (running.current) lastInputAtRef.current = performance.now();
    // Clear synchronously: a later synthetic click cannot send this turn twice.
    if (draftInputRef.current) draftInputRef.current.value = "";
    setDraft("");
    setDraftPhoto(null);
    if (standaloneJiwoo && !attachedImage && value.trim() === "이어가기") {
      void continueJiwoo();
      return;
    }
    setHandoffNotice("");
    void reply(value, attachedImage);
  }

  async function continueJiwoo() {
    if (handoffPending.current) return;
    handoffPending.current = true;
    setHandoffNotice("이어갈 내용을 확인하고 있어.");
    try {
      await sharedHistory.synchronize();
      const response = await fetch(API + "/handoff", { method: "POST", cache: "no-store" });
      const { status, error } = await response.json();
      if (!response.ok) throw new Error(error || "이어가기 연결을 확인해 줘.");
      const notices: Record<string, string> = {
        received: "한지우 프로젝트의 대화를 이어왔어. 여기서 계속 말하면 돼.",
        sent: "이어갈 내용을 넘겼어. 한지우 프로젝트에서 ‘이어가기’라고 보내.",
        ready: "이미 불러왔어. 여기서 계속 말하면 돼.",
        empty: "아직 이어갈 대화가 없어.",
        retry: "방금 이어갈 내용이 바뀌었어. ‘이어가기’를 한 번 더 보내 줘.",
      };
      setHandoffNotice(notices[status] || "이어가기 상태를 확인하지 못했어.");
    } catch (cause) {
      setHandoffNotice(cause instanceof Error ? cause.message : "이어가기를 다시 시도해 줘.");
    } finally {
      handoffPending.current = false;
    }
  }

  const activeCharacter = characters.find((item) => item.id === characterId) || characters.find((item) => item.is_default) || characters[0] || null;
  const activeName = activeCharacter?.name || "카카오톡";
  const activeAvatar = activeCharacter?.avatar_url;

  useEffect(()=>{
    const nav=navigator as Navigator & {setAppBadge?:(count:number)=>Promise<void>;clearAppBadge?:()=>Promise<void>};
    const unread=Object.entries(sharedHistory.histories).reduce((count,[id,history])=>count+history.filter(m=>m.role==='assistant'&&(m.ts||0)>(companion.state.characters[id]?.seenAt||0)&&!(view==='chat'&&!groupRoomId&&id===characterId&&!document.hidden)).length,0);
    if(unread)void nav.setAppBadge?.(unread).catch(()=>{});else void nav.clearAppBadge?.().catch(()=>{});
  },[sharedHistory.histories,companion.state.characters,view,characterId]);

  const activeVoiceName = availableVoices.find((item) => item.voice_id === voiceId)?.name || activeCharacter?.voice_name || "목소리";
  const callOpen = chatMode === "voice" && (running.current || phase === "paused");
  const canStartCall = !!status?.ready && historyReady && !resetting && !startingCall && !callOpen;
  function startOutgoingCall() {
    if (!canStartCall || startingCallRef.current) return;
    interrupt();
    setMode("off");
    void startCall();
  }
  const showMessages = !callOpen;
  const avatarFor = (item: LiveCharacter) => item.avatar_url;
  const ringing = incomingCall.ringing;
  const ringingId = ringing?.id;
  useEffect(() => {
    photoViewerRef.current?.close();
  }, [characterId, ringingId, callOpen]);

  function photoThumbnail(image: ChatImage, alt: string, label: string) {
    return <button type="button" className={styles.photoThumbnail} aria-label={alt + " 크게 보기"} aria-haspopup="dialog"
      onClick={() => {
        const viewer = photoViewerRef.current;
        if (!viewer || viewer.open) return;
        const extension = image.mimeType === "image/png" ? "png" : image.mimeType === "image/webp" ? "webp" : "jpg";
        setPhotoPreview({ image, alt, filename: image.name || label + "." + extension });
        viewer.showModal();
      }}>
      <img loading="lazy" src={image.dataUrl} alt={alt} />
    </button>;
  }

  const caller = ringing && characters.find(item => item.id === ringing.characterId);
  const incomingOverlay = ringing && caller && !running.current && !startingCall && !acceptedCall
    ? <IncomingCallScreen key={ringing.id} call={ringing} name={caller.name} avatar={avatarFor(caller)}
        canAnswer={!!status?.ready && !!sharedHistory.histories[caller.id] && !resetting}
        onAccept={answerIncomingCall} onDismiss={incomingCall.dismiss}/>
    : incomingCall.notice && !running.current
      ? <p className={styles.incomingCallNotice} role="status">{incomingCall.notice}</p>
      : null;

  if(groupRoomId&&view==="chat"&&status?.authenticated)return <GroupChat key={groupRoomId} roomId={groupRoomId} characters={characters} onBack={goBack} onChanged={()=>void groupRooms.refresh()}/>;

  if ((view === "list" || !activeCharacter) && status?.authenticated !== false) {
    const unreadCount = (id: string) => {
      const seenAt = companion.state.characters[id]?.seenAt ?? 0;
      return (sharedHistory.histories[id] ?? []).filter(m => m.role === "assistant" && (m.ts ?? 0) > seenAt).length;
    };
    const query = listQuery.trim().toLowerCase();
    const listItems = [...characters]
      .filter(item => item.name.toLowerCase().includes(query))
      .map(item => ({ item, unread: unreadCount(item.id) }))
      .filter(({ item, unread }) => chatFilter === "all" || (chatFilter === "unread" ? unread > 0 : callHistory.includes(item.id)))
      .sort(({item: a}, {item: b}) => (chatPreviews[b.id]?.ts || 0) - (chatPreviews[a.id]?.ts || 0) || a.sort_order - b.sort_order);

    return <main lang="ko" translate="no" className={`${styles.shell} notranslate`}>
      {incomingOverlay}
      <div className={styles.phone}>
        <header className={styles.listHeader}>
          <div className={styles.listTitleRow}>
            <strong className={styles.liveBrand}><img src="/live-chat-icon-192.png" alt=""/>카카오톡</strong>
            <div className={styles.listHeaderActions}>
              <button onClick={() => { setListSearchOpen((open) => !open); if (listSearchOpen) setListQuery(""); }} aria-label="채팅 검색">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg>
              </button>
              <button onClick={() => setGroupCreateOpen(true)} aria-label="단체 대화 만들기">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-6l-4.5 3v-3H5a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z"/><path d="M15.5 3v5M13 5.5h5"/></svg>
              </button>
              <button onClick={() => { const current = activeCharacter || characters[0]; if (current) { openConversation(current.id); setSettingsOpen(true); } }} aria-label="설정">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.5 1a7 7 0 0 0-1.7-1L14.4 3h-4.8l-.4 3.1a7 7 0 0 0-1.7 1L5 6.1 3 9.5 5 11a7 7 0 0 0 0 2l-2 1.5 2 3.4 2.5-1a7 7 0 0 0 1.7 1l.4 3.1h4.8l.4-3.1a7 7 0 0 0 1.7-1l2.5 1 2-3.4-2-1.5a7 7 0 0 0 .1-1Z"/></svg>
              </button>
            </div>
          </div>

          {listSearchOpen && <div className={styles.listSearch}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg>
            <input autoFocus value={listQuery} onChange={(event) => setListQuery(event.target.value)} placeholder="채팅방 검색" />
            {listQuery && <button onClick={() => setListQuery("")} aria-label="검색어 지우기">×</button>}
          </div>}

          <div className={styles.listFilters} role="group" aria-label="채팅 필터">
            {([["all", "전체"], ["unread", "안 읽음"], ["calls", "이 기기 통화"]] as const).map(([filter, label]) =>
              <button key={filter} type="button" aria-pressed={chatFilter === filter} className={chatFilter === filter ? styles.filterActive : undefined} onClick={() => setChatFilter(filter)}>{label}</button>
            )}
          </div>
        </header>

        <section className={styles.chatList}>
          {chatFilter==="all"&&<>
            <div className={groupStyles.listTools}><strong>단체 대화</strong><button type="button" onClick={()=>setGroupCreateOpen(true)}>새 단체방</button></div>
            {groupRooms.rooms.filter(room=>room.name.toLowerCase().includes(query)).map(room=><button key={room.id} className={styles.chatListRow} onClick={()=>openGroupConversation(room.id)}>
              <span className={groupStyles.groupAvatar} aria-hidden="true">♧</span><span className={styles.listCopy}><strong>{room.name} <small>· 캐릭터 {room.participantIds.length}명</small></strong><small>{room.lastMessage||"초대한 캐릭터들과 대화를 시작해."}</small></span>
              <span className={styles.listMeta}><time>{formatListTime(room.lastTs||undefined)}</time></span>
            </button>)}
            {groupRooms.error&&<p className={groupStyles.hint} style={{padding:'0 18px'}}>{groupRooms.error}</p>}
          </>}
          {listItems.map(({item, unread}) => {
            const preview = chatPreviews[item.id];
            const avatar = avatarFor(item);
            return <button key={item.id} className={styles.chatListRow} onClick={() => openConversation(item.id)}>
              <span className={styles.listAvatar}><CharacterAvatar name={item.name} src={avatar}/></span>
              <span className={styles.listCopy}>
                <strong>{item.name}</strong>
                <small>{preview?.text || "대화를 시작해."}</small>
              </span>
              <span className={styles.listMeta}><time>{formatListTime(preview?.ts)}</time>{unread > 0 && <span className={styles.unreadBadge} aria-label={`안 읽은 메시지 ${unread}개`}>{unread > 99 ? "99+" : unread}</span>}</span>
            </button>;
          })}
          {!listItems.length && <div className={styles.listEmpty}>{error || (!characters.length ? "대화목록을 불러오고 있어." : query ? "검색 결과가 없어." : chatFilter === "unread" ? "안 읽은 대화가 없어." : chatFilter === "calls" ? "이 기기에서 연결한 통화가 없어." : "대화 목록이 비어 있어.")}</div>}
        </section>
      </div>
      {groupCreateOpen&&<GroupCreator characters={characters} onClose={()=>setGroupCreateOpen(false)} onCreated={room=>{void groupRooms.refresh();openGroupConversation(room.id);}}/>}
    </main>;
  }

  return <main ref={swipeSurface} lang="ko" translate="no" className={`${styles.shell} notranslate`}>
    {incomingOverlay}
    <div className={styles.phone}>
      <header className={styles.chatHeader}>
        <button className={styles.backButton} onClick={goBack} aria-label="채팅 목록">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 4.5 8 12l7.5 7.5" /></svg>
        </button>
        <button type="button" className={groupStyles.headerAvatar} aria-label={`${activeName} 프로필 크게 보기`} onClick={()=>setProfileCharacter(activeCharacter)}><CharacterAvatar name={activeName} src={activeAvatar}/></button>
        <button className={styles.headerTitle} onClick={() => setSettingsOpen(!settingsOpen)} aria-expanded={settingsOpen}>
          <strong>{activeName}</strong>
        </button>
        <div className={styles.headerCapsule}>
          <button className={styles.headerTool} onClick={()=>setSettingsOpen(true)} aria-label="대화 검색">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4 4"/></svg>
          </button>
          <button className={styles.headerTool} onClick={startOutgoingCall} disabled={!canStartCall} aria-label="음성 통화 시작">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.1 3.8 4.8 6.1c-.8.8-.8 2 0 2.8l2.2 2.2a15.4 15.4 0 0 0 5.9 5.9l2.2 2.2c.8.8 2 .8 2.8 0l2.3-2.3-4-4-2 2c-2.1-1-4.1-3-5.1-5.1l2-2-4-4Z"/></svg>
          </button>
          <button className={styles.headerTool} onClick={() => setSettingsOpen(!settingsOpen)} aria-label="대화 설정">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
          </button>
        </div>
      </header>

      {settingsOpen && <div className={styles.panelBackdrop} onClick={() => setSettingsOpen(false)}>
        <section className={styles.settingsPanel} onClick={(event) => event.stopPropagation()}>
        <button className={styles.panelClose} onClick={() => setSettingsOpen(false)} aria-label="설정 닫기">×</button>
          <button type="button" className={styles.newChatButton} onClick={()=>{setSettingsOpen(false);setGroupCreateOpen(true);}}>캐릭터 초대해 단체 대화 만들기</button>
        <div className={styles.settingRow}>
          <label htmlFor="character-live-select">캐릭터</label>
          <select id="character-live-select" value={characterId} onChange={(e)=>switchCharacter(e.target.value)}>
            {characters.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </div>
        <div className={styles.settingRow}>
          <label htmlFor="voice-live-select">목소리</label>
          <select id="voice-live-select" value={voiceId} onChange={(e)=>changeVoice(e.target.value)} disabled={!availableVoices.length && !voiceId}>
            <option value="">설정실 기본값{activeCharacter?.voice_name ? ` · ${activeCharacter.voice_name}` : ""}</option>
            {voiceId && !availableVoices.some((item)=>item.voice_id===voiceId) && <option value={voiceId}>{activeCharacter?.voice_name || "현재 목소리"}</option>}
            {availableVoices.map((item)=><option key={item.voice_id} value={item.voice_id}>{item.name}</option>)}
          </select>
        </div>
        <div className={styles.settingSummary}><span>현재 목소리</span><strong>{activeVoiceName}</strong></div>
        <div className={styles.tools}><LiveModelEditor/></div>
        {!standaloneJiwoo && <>
        <div className={styles.settingRow}><span>이 캐릭터 선톡</span><button type="button" className={styles.notificationButton} aria-pressed={companion.state.characters[characterId]?.enabled!==false} onClick={()=>void companion.toggle()}>{companion.state.characters[characterId]?.enabled===false?"꺼짐":"켜짐"}</button></div>
        <MessageSessionSettings key={characterId} name={activeName} session={companion.state.characters[characterId]?.session} onStart={companion.startSession} onStop={companion.stopSession}/>
        <button type="button" className={styles.newChatButton} disabled={companion.registering} onClick={()=>void (companion.state.subscribed?companion.stopNotifications():companion.notifications())}>{companion.registering?"알림 등록 중…":companion.state.subscribed?"이 기기 알림 끄기":"앱을 닫아도 선톡 알림 받기"}</button>
        <p className={styles.notificationHint}>아이폰은 Safari에서 홈 화면에 추가한 뒤 알림을 허용해 줘. 선톡은 대화 흐름과 한국 시간에 맞춰 와.</p>
        {companion.error&&<p role="alert" className={styles.notificationHint}>{companion.error}</p>}
        </>}
        {standaloneJiwoo && <>
          <ChatGPTPairing />
          <button type="button" className={styles.newChatButton} disabled={companion.registering}
            onClick={() => void (companion.state.subscribed ? companion.stopNotifications() : companion.notifications())}>
            {companion.registering ? "알림 등록 중…" : companion.state.subscribed ? "이 기기 앱 알림 끄기" : "앱을 닫아도 선톡·통화 알림 받기"}
          </button>
          <p className={styles.notificationHint}>아이폰은 Safari에서 홈 화면에 추가한 뒤 앱을 열고 알림을 허용해 줘.</p>
          {companion.error && <p role="alert" className={styles.notificationHint}>{companion.error}</p>}
        </>}
        <LiveTools standaloneJiwoo={standaloneJiwoo} key={characterId} characterId={characterId} name={activeName} onOlder={older=>sharedHistory.addOlder(characterId,older)} onReset={keep=>{void restart(keep);setSettingsOpen(false);}} onTestNotification={companion.testNotification}/>
        </section>
      </div>}

      {standaloneJiwoo && handoffNotice && <div className={styles.systemBubble} role="status">{handoffNotice}</div>}
      <div className={styles.chatViewport}>
      <section className={styles.chatArea} ref={chatScroll.scrollRef} onScroll={chatScroll.onScroll} aria-live="polite">
        <div ref={chatScroll.contentRef} className={styles.chatContent}>
        <div className={styles.dateChip}>{new Date(messages.at(-1)?.ts||Date.now()).toLocaleDateString("ko-KR",{timeZone:"Asia/Seoul"})}</div>

        {status?.configured && !status.authenticated && <div className={styles.loginCard}>
          <div className={styles.loginAvatar}><CharacterAvatar name={activeName} src={activeAvatar}/></div>
          <strong>카카오톡</strong>
          <p>접속 코드를 입력하면 대화방이 열려.</p>
          <form onSubmit={login} className={styles.login}>
            <input type="password" autoComplete="current-password" aria-label="접속 코드" placeholder="접속 코드" value={code} onChange={(e) => setCode(e.target.value)} />
            <button type="submit">입장</button>
          </form>
        </div>}

        {status && !status.configured && <div className={styles.systemBubble}>서버 접속 코드 설정이 필요해.</div>}
        {status?.authenticated && !status.ready && <div className={styles.systemBubble}>서버 환경변수 설정 필요: {status.missing.join(", ")}</div>}

        {status?.authenticated && showMessages && messages.slice(-1000).map((message, index) => message.role === "assistant"
          ? <div id={"message-"+message.id} key={message.id || index} className={styles.assistantRow}>
              <button type="button" className={`${styles.messageAvatar} ${groupStyles.avatarButton}`} aria-label={`${activeName} 프로필 크게 보기`} onClick={()=>setProfileCharacter(activeCharacter)}><CharacterAvatar name={activeName} src={activeAvatar}/></button>
              <div className={styles.messageColumn}>
                <span className={styles.senderName}>{activeName}</span>
                <div className={styles.bubbleLine}>
                  <div className={styles.userStack}>
                    {message.image && <div className={styles.imageBubble}>
                      {photoThumbnail(message.image, activeName + "이 보낸 사진", activeName + "-사진")}
                      <span className={styles.imageLabel}>{message.albumPhotoId ? "지우의 앨범" : "AI 생성 사진"}</span>
                      {!standaloneJiwoo && <button className={styles.imageEdit} onClick={()=>{editImageRef.current=message.id;setDraft("이 사진에서 ");draftInputRef.current?.focus();}}>이 사진 이어서 수정</button>}
                    </div>}
                    {message.content && <div className={[styles.bubble, styles.assistantBubble].join(" ")}>{message.content}</div>}
                  </div>
                  {message.ts && <time>{formatMessageTime(message.ts)}</time>}
                </div>
              </div>
            </div>
          : <div id={"message-"+message.id} key={message.id || index} className={styles.userRow}>
              <div className={styles.bubbleLine}>
                {message.ts && <time>{formatMessageTime(message.ts)}</time>}
                <div className={styles.userStack}>
                  {message.image && <div className={styles.imageBubble}>
                    {photoThumbnail(message.image, "내가 보낸 사진", "보낸-사진")}
                  </div>}
                  {message.content && <div className={[styles.bubble, styles.userBubble].join(" ")}>{message.content}</div>}
                </div>
              </div>
            </div>)}

        {status?.authenticated && showMessages && partial && <div className={styles.assistantRow}>
          <button type="button" className={`${styles.messageAvatar} ${groupStyles.avatarButton}`} aria-label={`${activeName} 프로필 크게 보기`} onClick={()=>setProfileCharacter(activeCharacter)}><CharacterAvatar name={activeName} src={activeAvatar}/></button>
          <div className={styles.messageColumn}>
            <span className={styles.senderName}>{activeName}</span>
            <div className={styles.bubbleLine}><div className={[styles.bubble, styles.assistantBubble].join(" ")}>{partial}<span className={styles.cursor}>▋</span></div></div>
          </div>
        </div>}

        {status?.authenticated && !partial && phase === "thinking" && <div className={styles.assistantRow}>
          <button type="button" className={`${styles.messageAvatar} ${groupStyles.avatarButton}`} aria-label={`${activeName} 프로필 크게 보기`} onClick={()=>setProfileCharacter(activeCharacter)}><CharacterAvatar name={activeName} src={activeAvatar}/></button>
          <div className={styles.messageColumn}>
            <span className={styles.senderName}>{activeName}</span>
            <div className={[styles.bubble, styles.assistantBubble, styles.typingBubble].join(" ")}>{generatingPhoto ? <span role="status">사진을 만들고 있어…</span> : <><i></i><i></i><i></i></>}</div>
          </div>
        </div>}

        {status?.authenticated && historyReady && showMessages && !messages.length && !partial && phase !== "thinking" && <div className={styles.emptyChat}>
          <div className={styles.emptyAvatar}><CharacterAvatar name={activeName} src={activeAvatar}/></div>
          <strong>{activeName}</strong>
          <span>메시지를 보내서 대화를 시작해.</span>
        </div>}

        {status?.authenticated && !historyReady && <div className={styles.systemBubble}>대화 기록을 동기화하고 있어.</div>}
        <ImageJobTray state={imageJobs} hideFailures={standaloneJiwoo}/>
        {sharedHistory.error && <div className={styles.errorBubble} role="alert">{sharedHistory.error}</div>}
        {error && <div className={styles.errorBubble} role="alert">{error}</div>}
        {startingCall && !callOpen && <div className={styles.systemBubble} role="status">마이크를 연결하는 중…</div>}
        {!callOpen && callEndedBy === characterId && <div className={styles.systemBubble} role="status">지우가 통화를 종료했어.</div>}
        <div className={styles.chatSpacer} />
        </div>
      </section>
      {chatScroll.showLatest && <button type="button" className={styles.latestButton} onClick={chatScroll.goLatest} onPointerDown={event=>event.preventDefault()} aria-label="최신 메시지로 이동">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>}
      </div>

      {status?.authenticated && chatMode === "text" && <form onSubmit={submitText} className={styles.composer}>
        {attachedImage && <div className={styles.attachmentPreview}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={attachedImage.dataUrl} alt="첨부할 사진" />
          <button type="button" onClick={() => setDraftPhoto(null)} aria-label="첨부 사진 제거">×</button>
        </div>}
        <div className={styles.composerPill}>
          <input ref={imagePickerRef} className={styles.hiddenFile} type="file" accept="image/*" onChange={(event) => void attachPickedImage(event.target.files?.[0])} />
          <button type="button" className={styles.plusButton} disabled={!historyReady || resetting} onClick={() => imagePickerRef.current?.click()} aria-label="사진 첨부">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
          </button>
          <input ref={draftInputRef} aria-label="메시지" placeholder="메시지 입력" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={1500} autoComplete="off" />
          {!draft.trim() && !attachedImage && <>
            <button type="button" className={styles.composerIcon} aria-label="이모티콘">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="9" cy="10" r="1"/><circle cx="15" cy="10" r="1"/><path d="M8.5 14c1 1.2 2.2 1.8 3.5 1.8s2.5-.6 3.5-1.8"/></svg>
            </button>
            <button type="button" className={styles.composerHash} aria-label="샵">#</button>
            <button type="button" className={styles.composerVoice} onClick={startOutgoingCall} disabled={!canStartCall} aria-label="음성 통화 시작">
              <span/><span/><span/><span/><span/>
            </button>
          </>}
          {(draft.trim() || attachedImage) && <button type="submit" className={styles.sendButton} disabled={!historyReady || resetting} aria-label="전송"
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0) return;
              // Submit before iOS can blur the input and move the keyboard/layout.
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 14-7-4 14-3-5-7-2Z"/></svg>
          </button>}
        </div>
      </form>}

      {status?.authenticated && callOpen && <CallStage key={characterId}
        name={activeName} avatar={activeAvatar} scene={callPhoto ? callPhotoUrl(characterId, callPhoto) : null}
        videoSource={standaloneJiwoo ? `${API}/call-video` : undefined}
        alternateVideoSource={standaloneJiwoo ? `${API}/call-video?scene=intimate` : undefined}
        completedVideoSource={standaloneJiwoo ? `${API}/call-video?scene=complete` : undefined}
        videoOn={videoOn} onVideoChange={on => { videoOnRef.current = on; setVideoOn(on); }}
        micMuted={micMuted} onToggleMic={standaloneJiwoo ? () => changeMicrophoneMuted(!micMutedRef.current) : undefined}
        cameraStream={standaloneJiwoo ? camera.stream : null}
        cameraPreviewRef={camera.previewRef} cameraFacing={camera.facing}
        cameraBusy={camera.busy} cameraError={camera.error}
        onCameraToggle={standaloneJiwoo ? camera.toggle : undefined}
        onCameraFlip={standaloneJiwoo ? camera.flip : undefined}
        status={micMuted && phase === "listening" ? (camera.stream ? "카메라 보고 있어" : "내 마이크 꺼짐") : phase === "thinking" ? "생각 중" : labels[phase]} error={error} paused={phase === "paused"} reconnecting={startingCall}
        responseDelayMs={latency}
        voice={voice}
        onEnd={() => { endCall(); setError(""); }} onResume={() => { if (startingCallRef.current) return; closeMic(); running.current = false; void startCall(); }}
        onToggleVoice={() => { setVoice(!voice); if (voice) stopAudio(); }}
      />}

    </div>
    <ProfilePhotoDialog character={profileCharacter} onClose={()=>setProfileCharacter(null)}/>
    {groupCreateOpen&&<GroupCreator characters={characters} initialIds={[characterId]} onClose={()=>setGroupCreateOpen(false)} onCreated={room=>{void groupRooms.refresh();openGroupConversation(room.id);}}/>}
    <dialog ref={photoViewerRef} className={styles.photoViewer} aria-label="채팅 사진"
      onClose={(event) => { if (!event.currentTarget.open) setPhotoPreview(null); }}>
      <header className={styles.photoViewerToolbar}>
        <button type="button" className={styles.photoViewerAction} aria-label="사진 닫기" onClick={() => photoViewerRef.current?.close()}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
        {photoPreview && <a className={styles.photoViewerAction} href={photoPreview.image.dataUrl} download={photoPreview.filename} aria-label="사진 저장">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M5 17v4h14v-4"/></svg>
        </a>}
      </header>
      <div className={styles.photoViewerStage} onClick={(event) => {
        if (event.target === event.currentTarget) photoViewerRef.current?.close();
      }}>
        {photoPreview && <img src={photoPreview.image.dataUrl} alt={photoPreview.alt} />}
      </div>
    </dialog>
  </main>;
}
