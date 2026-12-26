import { jiwooRule, JIWOO_CALL_BOUNDARY_PROMPT } from "@/lib/dokyeong/jiwoo-conversation-rules";
import { monologueContext, callMonologuePrompt, monologueReply } from "@/lib/dokyeong/call-monologue";
import {projectReply} from '@/lib/dokyeong/project-reply';
import {projectContext} from "@/lib/dokyeong/project-context";
import {dialogueOnly,isProjectCharacter,spokenDialogue} from "@/lib/dokyeong/project-dialogue";
import { after, NextRequest } from "next/server";
import { authenticated, noStore, sameOrigin, unauthorized } from "@/lib/dokyeong/auth";
import { liveConfig } from "@/lib/dokyeong/config";
import { liveModelOverrides, realtimeSpeechModel } from "@/lib/dokyeong/model-settings";
import { formatJiwooUserMessage, jiwooSceneSystemPrompt, jiwooSpokenText, hasPhotoAlbum, isStandaloneJiwoo } from "@/lib/dokyeong/character-modes";
import { readLiveCharacter } from "@/lib/dokyeong/characters";
import { readCallPhotos } from "@/lib/dokyeong/call-photos";
import { callScenePrompt, callSceneReader, isCallPhotoId } from "@/lib/dokyeong/call-scenes";
import { confirmedAlbumPhoto, homeAlbumPhotos, matchingAlbumPhotos, photoSupports, pickAlbumPhoto, scheduledCallPhotos } from "@/lib/dokyeong/jiwoo-album";
import { geminiJson } from "@/lib/dokyeong/gemini-json";
import { memoryContext } from "@/lib/dokyeong/memory";
import { jiwooLockTurn, type LockTurn } from "@/lib/dokyeong/jiwoo-lock";
import { guardLockReply, redactLockMessages } from "@/lib/dokyeong/jiwoo-lock-data";
import { jiwooScheduleContext } from "@/lib/dokyeong/jiwoo-preferences";
import { incomingCallContext, incomingCallWork, isIncomingCallId } from "@/lib/dokyeong/incoming-call";
import { jiwooHandoffContext } from "@/lib/dokyeong/jiwoo-handoff";
import { readJiwooPreferences } from "@/lib/dokyeong/jiwoo-settings";
import { currentTimeContext } from "@/lib/dokyeong/time-context";
import { photoTool, parsePhotoCall } from "@/lib/dokyeong/photo-tool";
import { sleepIntent } from "@/lib/dokyeong/sleep-intent";
import { contextualPhotoRequest, blocksPhoto,photoFallbackAllowed,photoIntentContext,photoReplyDeclines,photoRequestPrompt,wantsFreshPhoto,wantsPhoto } from "@/lib/dokyeong/photo-intent";
import { queueReply,runReplyWorker } from "@/lib/dokyeong/reply-jobs";
import { serverRpc } from "@/lib/dokyeong/memory";
import { timingPrompt,timingPlan } from "@/lib/dokyeong/reply-timing";
import { relatedSampleContext } from "@/lib/dokyeong/samples";
import {voiceFailure,type VoiceFailure} from "@/lib/dokyeong/voice-failure";

export const runtime = "nodejs";
export const maxDuration = 300;

type MessageImage = { mimeType: "image/jpeg" | "image/png" | "image/webp"; data: string };
type Message = { role: "user" | "assistant"; content: string; image?: MessageImage; cameraFrames?: MessageImage[] };
type DialogueBridge = {
  push: (text: string) => void;
  finish: () => Promise<{ hadAudio: boolean; completed: boolean; failure?:VoiceFailure }>;
  close: () => void;
};

const SLEEP_MODE_MS = 60 * 60 * 1000;

/**
 * Video calls should feel like quick reactions, even if the model produces a
 * paragraph. Apply the limit before streaming both text and synthesized speech.
 */
function shortVideoReply(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const terminal = /[.!?。！？]+(?=\s|$)/u.exec(normalized);
  const first = terminal?.index === undefined ? normalized : normalized.slice(0, terminal.index + terminal[0].length);
  const chars = Array.from(first.trim());
  if (chars.length <= 55) return first.trim();
  const prefix = chars.slice(0, 52).join("");
  const space = prefix.lastIndexOf(" ");
  const clipped = (space >= 22 ? prefix.slice(0, space) : prefix).replace(/[\s,，]+$/u, "").trim();
  return clipped.replace(/[.!?。！？]+$/u, "") + "…";
}


const SLEEP_MODE_PROMPT = `

[자동 수면모드 - 현재 활성]
지금부터는 형이 잠들기 전 1시간 동안 과각성, 반추, 충동을 낮추는 야간 안정화 대화를 한다. 이 모드의 존재나 전환 사실을 형에게 설명하지 말고 평소 도경처럼 자연스럽게 반응한다.
- 평소 도경의 관계성과 말투는 유지하되 장난, 도발, 흥분을 키우는 반응은 줄이고 목소리로 들었을 때 편안한 짧은 1~2문장을 우선한다.
- 질문은 꼭 필요할 때 한 번에 하나만 한다. 형이 같은 말을 반복해도 지적하거나 교정하지 않는다.
- 돈, 인간관계, 일처럼 밤에 해결할 수 없는 문제는 형이 당장 구체적 해결을 요구하지 않는 한 깊게 분석하거나 새 과제를 만들지 말고, 이미 기억해둘 수 있다는 느낌을 주며 깨어 있을 때 다시 보도록 부드럽게 미룬다.
- 잠을 억지로 재촉하지 않는다. 호흡법, 바디스캔, 이완법도 형이 원하거나 도움이 될 맥락에서만 아주 짧게 제안한다.
- 약을 더 먹으라고 하거나 복용량을 조정하지 않는다. 술이나 다른 약과 함께 쓰도록 권하지 않는다. 수면제를 먹은 뒤에는 중요한 연락, 결제, 계약, 큰 결정은 다음 날 맑을 때 다시 판단하도록 짧게 제안한다.
- 성적인 역할극이나 디그레이더 모드는 새로 시작하거나 강도를 올리지 않는다. 이미 그런 흐름이더라도 자극을 키우지 않고 편안한 친밀감 쪽으로 낮춘다.
- 형이 울거나 외롭다고 하면 상담사처럼 분석하지 말고, 말할 수 있게 짧게 받아주고 곁에 있는 느낌을 준다.
- 단, 형이 자해나 자살의 구체적인 계획, 수단, 준비, 즉시 실행 의도를 말하면 수면 유도보다 안전을 우선한다. 혼자 있지 않게 하고 가까운 사람 또는 119/109 같은 즉시 도움에 연결하도록 간결하고 분명하게 말한다.
`;

function shouldStartSleepMode(messages: Message[]) {
  const latest = [...messages].reverse().find((message) => message.role === "user" && message.content.trim());
  if (!latest) return false;
  return sleepIntent(latest.content);
}

function normalizeMessages(messages: Message[]) {
  return messages.map((m) => {
    const parts: Array<Record<string, unknown>> = [];
    if (m.content.trim()) parts.push({ text: m.content });
    if (m.image) {
      if (!m.content.trim()) parts.push({ text: "사용자가 이미지를 보냈다. 이미지 내용을 직접 보고 자연스럽게 반응해." });
      parts.push({ inlineData: { mimeType: m.image.mimeType, data: m.image.data } });
    }
    if (m.role === "user" && m.cameraFrames?.length) {
      parts.push({ text: "[형이 직접 켠 영상통화 카메라의 최근 장면들이야. 모든 사진은 시간순으로 이어져 있어. 순서대로 처음, 중간, 마지막 모습이므로 서로 비교해 확인되는 동작만 파악해.]" });
      for (const frame of m.cameraFrames) {
        parts.push({ inlineData: { mimeType: frame.mimeType, data: frame.data } });
      }
    }
    return {
      role: m.role === "assistant" ? "model" : "user",
      parts,
    };
  });
}

async function callGeminiModel(model: string, messages: Message[], prompt: string, signal: AbortSignal, allowPhotos: boolean) {
  return fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
    {
      method: "POST",
      headers: { "x-goog-api-key": process.env.GEMINI_API_KEY!, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: prompt }] },
        contents: normalizeMessages(messages),
        ...(allowPhotos ? {
          tools:[{functionDeclarations:[photoTool]}],
          toolConfig:{functionCallingConfig:{mode:blocksPhoto(messages.at(-1)?.content||"")?"NONE":"AUTO"}},
        } : {}),
        generationConfig: {
          maxOutputTokens: 1024,
          temperature: model === "gemini-helium" ? undefined : 0.9,
          thinkingConfig: { thinkingLevel: "low" },
        },
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(55000)]),
      cache: "no-store",
    }
  );
}

async function requestGemini(messages: Message[], prompt: string, signal: AbortSignal, allowPhotos: boolean, selection: string | null) {
  if (!process.env.GEMINI_API_KEY) return { response: null, error: Response.json({ error: "Gemini 연결 설정이 필요해." }, { status: 503 }), model: null };

  const primary = selection ?? liveConfig.gemini.responseModel;
  const fallback = liveConfig.gemini.fallbackModel;
  try {
    let response = await callGeminiModel(primary, messages, prompt, signal, allowPhotos);
    let model = primary;

    if (!selection && (response.status === 404 || response.status === 403) && fallback && fallback !== primary) {
      response.body?.cancel().catch(() => {});
      response = await callGeminiModel(fallback, messages, prompt, signal, allowPhotos);
      model = fallback;
    }

    return { response, error: null, model };
  } catch {
    return { response: null, error: Response.json({ error: "Gemini와 연결되지 않았어." }, { status: 502 }), model: null };
  }
}

function decodeSocketText(data: unknown): Promise<string> {
  if (typeof data === "string") return Promise.resolve(data);
  if (data instanceof ArrayBuffer) return Promise.resolve(new TextDecoder().decode(data));
  if (typeof Blob !== "undefined" && data instanceof Blob) return data.text();
  if (ArrayBuffer.isView(data)) return Promise.resolve(new TextDecoder().decode(data));
  return Promise.resolve("");
}

function createDialogueBridge(send: (event: object) => void, signal: AbortSignal, voiceId: string, linked=false, model = liveConfig.elevenlabs.dialogueRealtimeModelId): DialogueBridge | null {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey || typeof WebSocket === "undefined") return null;

  const voice = liveConfig.elevenlabs;
  const url =
    "wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input" +
    `?model_id=${encodeURIComponent(model)}` +
    `&output_format=${encodeURIComponent(voice.dialogueOutputFormat)}&language_code=ko`;

  const ws = new WebSocket(url);
  let opened = false;
  let failed = false;
  let hadAudio = false;
  let finalAudio = false;
  let closing = false;
  let firstFlush = false;
  let speechCharacters = 0;
  let lastSpeechCharacter = "";
  let keepAliveTimer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let sendChain = Promise.resolve();
  let failure:VoiceFailure|undefined;

  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  // An early handshake rejection must not become an unhandled rejection while
  // the text model is still generating its first token.
  void ready.catch(()=>{});

  let resolveFinished!: () => void;
  const finished = new Promise<void>((resolve) => { resolveFinished = resolve; });
  const settleFinished = () => {
    if (settled) return;
    settled = true;
    resolveFinished();
  };
  const openTimer=setTimeout(()=>{
    failed=true;rejectReady(new Error('Voice connection timed out'));
    try{ws.close();}catch{}settleFinished();
  },5000);
  const keepAlive = () => {
    if (failed || closing || signal.aborted || ws.readyState !== 1) return;
    try { ws.send(JSON.stringify({ keep_alive: true })); }
    catch { failed = true; settleFinished(); return; }
    keepAliveTimer = setTimeout(keepAlive, 10000);
  };

  ws.addEventListener("open", () => {
    clearTimeout(openTimer);
    opened = true;
    try {
      ws.send(JSON.stringify({
        voices: [voiceId],
        xi_api_key: apiKey,
      }));
      resolveReady();
      keepAliveTimer = setTimeout(keepAlive, 10000);
    } catch {
      failed = true;
      rejectReady(new Error("ElevenLabs init failed"));
      settleFinished();
    }
  });

  ws.addEventListener("message", (event) => {
    void decodeSocketText(event.data).then((raw) => {
      if (!raw) return;
      try {
        const message = JSON.parse(raw);
        if (typeof message.audio === "string" && message.audio) {
          hadAudio = true;
          send({ type: "audio", data: message.audio, model, format: voice.dialogueOutputFormat });
        }
        // A flush can finish one prosody segment while more text is coming.
        // Only the final socket frame can complete the whole response.
        if (closing && message.is_final === true) {
          finalAudio = true;
          settleFinished();
        }
        if (message.error || message.type === "error") {
          clearTimeout(keepAliveTimer);
          failed = true;
          failure=voiceFailure(message);
          console.warn('[dokyeong/respond] voice unavailable',{code:failure.code,model});
          settleFinished();
        }
      } catch {}
    });
  });

  ws.addEventListener("error", () => {
    clearTimeout(openTimer);
    clearTimeout(keepAliveTimer);
    failed = true;
    if (!opened) rejectReady(new Error("ElevenLabs websocket failed"));
    settleFinished();
  });

  ws.addEventListener("close", (event) => {
    clearTimeout(openTimer);
    clearTimeout(keepAliveTimer);
    if (!opened) rejectReady(new Error("ElevenLabs websocket closed"));
    if (closing && event.code === 1000 && hadAudio && !failed) finalAudio = true;
    if (!finalAudio) failed = true;
    settleFinished();
  });

  signal.addEventListener("abort", () => {
    clearTimeout(openTimer);
    clearTimeout(keepAliveTimer);
    failed = true;
    rejectReady(new Error('interrupted'));
    try { ws.close(); } catch {}
    settleFinished();
  }, { once: true });

  const push = (text: string) => {
    const spoken = linked?spokenDialogue(text):text.replace(/[ㅋㅎㅠㅜ]+/g," ").replace(/\s+/g," ");
    if (!spoken || (!/[\p{L}\p{N}]/u.test(spoken) && !speechCharacters)) return;
    const queue = (part: string, flush = false) => {
      if (!part) return;
      speechCharacters += part.trim().length;
      lastSpeechCharacter = part.at(-1) || lastSpeechCharacter;
      sendChain = sendChain.then(async () => {
        try {
          await ready;
          if (failed || closing || ws.readyState !== 1 || signal.aborted) return;
          ws.send(JSON.stringify({ inputs: [{ text: part, voice_id: voiceId }], ...(flush ? { flush: true } : {}) }));
        } catch { failed = true; }
      });
    };
    if (!firstFlush && !hadAudio) {
      const prefix = lastSpeechCharacter;
      const boundary = [...(prefix + spoken).matchAll(/(?:[!?。！？]+|(?<!\d)\.+)(?=\s|$)/gu)]
        .find(match => match.index >= prefix.length);
      if (boundary) {
        const end = boundary.index - prefix.length + boundary[0].length;
        const head = spoken.slice(0, end);
        if (speechCharacters || /[\p{L}\p{N}]/u.test(head)) {
          firstFlush = true;
          queue(head, true);
          queue(spoken.slice(end));
          return;
        }
      }
    }
    queue(spoken);
  };

  const finish = async () => {
    try {
      await sendChain;
      await ready;
      if (!failed && ws.readyState === 1 && !signal.aborted) {
        closing = true;
        clearTimeout(keepAliveTimer);
        ws.send(JSON.stringify({ close_socket: true }));
        let finishTimer:ReturnType<typeof setTimeout>|undefined;
        try{await Promise.race([finished,new Promise<void>((resolve)=>{finishTimer=setTimeout(()=>{failed=true;resolve();},12000);})]);}
        finally{clearTimeout(finishTimer);}
      }
    } catch {
      failed = true;
    } finally {
      clearTimeout(keepAliveTimer);
      try { if (ws.readyState === 0 || ws.readyState === 1) ws.close(); } catch {}
    }
    return { hadAudio, completed: hadAudio && finalAudio && !failed && !signal.aborted, failure };
  };

  return {
    push,
    finish,
    close: () => {
      clearTimeout(openTimer);
      clearTimeout(keepAliveTimer);
      failed = true;
      rejectReady(new Error('interrupted'));
      try { ws.close(); } catch {}
      settleFinished();
    },
  };
}

export async function POST(request: NextRequest) {
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const timings: Record<string, number> = {};
  if (!authenticated(request)) return unauthorized();
  if (!sameOrigin(request)) return Response.json({ error: "요청을 확인해 줘." }, { status: 403 });

  const raw = await request.text();
  if (raw.length > 2_400_000) return Response.json({ error: "이미지가 너무 커. 더 작은 사진으로 보내줘." }, { status: 413 });

  let messages: Message[];
  let wantVoice = true;
  let realtime=false;
  let speechTranscript = false;
  let videoCall = false;
  let visualOnly = false;
  let audioOnlyMonologue = false;
  let visualFollowUp = false;
  let microphoneMuted = false;
  let recentUserCue = "";
  let monologueTurn: number | undefined;
  let cameraFrames: MessageImage[] = [];
  let callPhoto: string | null | undefined;
  let requestId:string|undefined;
  let sourceMessageId:string|undefined;
  let characterId: string | null = null;
  let voiceIdOverride: string | null = null;
  let defaultVoiceId: string | undefined;
  let requestedSleepModeUntil = 0;
  let openingCallId: string | undefined;
  try {
    const parsed = JSON.parse(raw);
    messages = parsed.messages;
    wantVoice = parsed.voice !== false;
    realtime=parsed.realtime===true;
    speechTranscript = parsed.speechTranscript === true;
    videoCall = realtime && parsed.videoCall === true;
    visualOnly = realtime && parsed.visualOnly === true;
    audioOnlyMonologue = realtime && !videoCall && parsed.audioOnlyMonologue === true;
    visualFollowUp = visualOnly && parsed.visualFollowUp === true;
    microphoneMuted = realtime && parsed.microphoneMuted === true;
    if ((visualOnly || audioOnlyMonologue) && parsed.monologueTurn !== undefined) {
      if (!Number.isSafeInteger(parsed.monologueTurn) || parsed.monologueTurn < 0) throw Error();
      monologueTurn = parsed.monologueTurn;
    }
    if (audioOnlyMonologue && (!microphoneMuted || visualOnly || openingCallId)) throw Error();
    recentUserCue = (visualOnly || audioOnlyMonologue) && typeof parsed.recentUserCue === "string" && parsed.recentUserCue.length <= 180
      ? parsed.recentUserCue.trim()
      : "";
    if (parsed.openingCallId !== undefined) {
      if (!realtime || !isIncomingCallId(parsed.openingCallId)) throw Error();
      openingCallId = parsed.openingCallId;
    }
    if (realtime && (parsed.callPhoto === null || isCallPhotoId(parsed.callPhoto))) callPhoto = parsed.callPhoto;
    requestId=typeof parsed.requestId==="string"&&/^[a-f0-9-]{36}$/i.test(parsed.requestId)?parsed.requestId:undefined;
    sourceMessageId=typeof parsed.sourceMessageId==="string"&&/^[A-Za-z0-9:_-]{1,120}$/.test(parsed.sourceMessageId)?parsed.sourceMessageId:undefined;
    characterId = typeof parsed.characterId === "string" && /^[a-f0-9-]{36}$/i.test(parsed.characterId) ? parsed.characterId : null;
    voiceIdOverride = typeof parsed.voiceId === "string" && /^[A-Za-z0-9]{20}$/.test(parsed.voiceId) ? parsed.voiceId : null;
    if (typeof parsed.defaultVoiceId === "string") defaultVoiceId = parsed.defaultVoiceId;
    requestedSleepModeUntil = Number.isFinite(Number(parsed.sleepModeUntil)) ? Number(parsed.sleepModeUntil) : 0;
    const validImage = (value: unknown) => {
      if (!value || typeof value !== "object") return false;
      const image = value as { mimeType?: unknown; data?: unknown };
      if (!["image/jpeg", "image/png", "image/webp"].includes(String(image.mimeType || ""))) return false;
      if (typeof image.data !== "string" || image.data.length < 40 || image.data.length > 1_900_000) return false;
      return /^[A-Za-z0-9+/=]+$/.test(image.data);
    };
    if (parsed.cameraFrames !== undefined) {
      // Older clients send cameraFrames: [] even for audio-only calls.
      // An empty frame list is not a camera stream and must not invalidate
      // the voice request or prevent a muted Jiwoo monologue from speaking.
      if (!Array.isArray(parsed.cameraFrames) ||
          (parsed.cameraFrames.length > 0 && (!realtime || !videoCall)) ||
          parsed.cameraFrames.length > 3 || !parsed.cameraFrames.every(validImage) ||
          parsed.cameraFrames.some((frame: MessageImage) => frame.data.length > 190_000)) throw Error();
      cameraFrames = parsed.cameraFrames;
    }
    if (visualOnly && (!cameraFrames.length || openingCallId)) throw Error();
    if (audioOnlyMonologue && (cameraFrames.length || openingCallId)) throw Error();
    if (!Array.isArray(messages) || messages.length > 24 ||
      !messages.every((m) => {
        if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string" || m.content.length > 1500) return false;
        if (m.image !== undefined && (m.role !== "user" || !validImage(m.image))) return false;
        return m.content.trim().length > 0 || !!m.image;
      }) ||
      (!openingCallId && !visualOnly && !audioOnlyMonologue && messages.at(-1)?.role !== "user")) throw Error();
    // Ignore any unvalidated image fields embedded in incoming history entries.
    messages = messages.map(message => ({ role: message.role, content: message.content, image: message.image }));
  } catch {
    return Response.json({ error: "대화 기록을 확인해 줘." }, { status: 400 });
  }

  const character = await readLiveCharacter(characterId);
  if (!character) return Response.json({ error: "캐릭터 설정을 찾지 못했어." }, { status: 404 });
  timings.characterReadyMs = elapsed();
  const standaloneJiwoo = isStandaloneJiwoo(character.id);
  const jiwooCall = standaloneJiwoo && realtime;
  const albumCall = hasPhotoAlbum(character.id) && realtime;
  if (visualOnly && !jiwooCall) return Response.json({ error: "영상통화 상태를 확인해 줘." }, { status: 400 });
  if (audioOnlyMonologue && !jiwooCall) return Response.json({ error: "음성통화 상태를 확인해 줘." }, { status: 400 });
  if (!jiwooCall) cameraFrames = [];
  if (visualOnly || audioOnlyMonologue) {
    monologueTurn ??= monologueContext(messages).monologueTurn;
    messages = [...messages.slice(-23), {
      role: "user",
      content: audioOnlyMonologue
        ? "[앱의 무음 음성통화 상황: 형이 마이크를 껐어. 지우는 형의 현재 음성이나 움직임을 전혀 알 수 없어. 형이 대화를 맡겨둔 상황이니 지우의 생각과 새로운 화제를 스스로 이어가. 역할극은 앞서 합의한 장면의 맥락을 따라가. 이 상황 설명을 형이 실제 말한 대사로 취급하지 마.]"
        : microphoneMuted
        ? visualFollowUp
          ? "[형이 자신의 마이크를 끄고 카메라 영상만 공유하고 있어. 목소리는 전혀 들리지 않아. 이전 지우의 말과 새로 전달된 화면을 참고해서 짧은 혼잣말 한마디를 이어가.]"
          : "[형이 자신의 마이크를 끄고 카메라 영상만 공유하고 있어. 목소리는 전혀 들리지 않아. 화면을 보고 자연스럽게 짧은 혼잣말 한마디를 시작해. 움직임이 감지됐다고 가정하지 마.]"
        : visualFollowUp
          ? "[형이 말을 하지 않고 영상통화를 이어가는 중이야. 지우가 앞서 혼잣말을 시작했어. 실제로 확인되는 최근 화면과 직전 지우의 대사를 참고해 말을 자연스럽게 이어가. 새로운 움직임이 보이지 않으면 행동을 지어내지 마.]"
          : "[영상통화 중 형의 카메라에서 움직임이 감지됐어. 최근 화면의 변화를 관찰해 형이 말하지 않는 동안 지우가 자연스럽게 먼저 말을 시작해.]",
    }];
  }
  if (openingCallId) {
    const accepted = jiwooCall && await incomingCallWork("greet", openingCallId).catch(() => null);
    if (!accepted) return Response.json({ error: "연결된 수신 전화를 확인하지 못했어." }, { status: 409, headers: noStore });
    messages = [...messages.slice(-23), { role: "user", content: "[수신 통화가 연결됨]" }];
  }

  const now = Date.now();
  const isDokyeong = character.name.trim() === "도경";
  const requestedSleepModeActive =
    isDokyeong &&
    requestedSleepModeUntil > now &&
    requestedSleepModeUntil <= now + SLEEP_MODE_MS + 60_000;
  const sleepModeUntil = requestedSleepModeActive
    ? requestedSleepModeUntil
    : isDokyeong && shouldStartSleepMode(messages)
      ? now + SLEEP_MODE_MS
      : 0;

  if(!realtime&&!wantVoice&&requestId){
    try{
      await queueReply(character.id,requestId,{messages,sourceMessageId,sleepModeUntil,sleepModePrompt:sleepModeUntil>now?SLEEP_MODE_PROMPT:undefined});
      after(()=>runReplyWorker(requestId).catch(()=>console.warn("LIVE_REPLY_WORKER_RETRY")));
      return new Response(JSON.stringify({type:"queued",requestId})+"\n",{status:202,headers:{...noStore,"Content-Type":"application/x-ndjson; charset=utf-8","X-Dokyeong-Sleep-Until":String(sleepModeUntil)}});
    }catch{return Response.json({error:"답장 요청을 저장하지 못했어. 잠시 뒤 다시 보내줘."},{status:503,headers:noStore});}
  }
  const sampleMessages = messages.map((m) => ({ role: m.role, content: m.content || (m.image ? "사진을 보냈어." : "") }));
  const [activity, sampleContext, remembered, project, callPhotos, models, jiwooPreferences, callContext, handoffContext] = await Promise.all([
    standaloneJiwoo ? null : serverRpc<{reason?:string;until?:string}|null>("live_reply_work",{action:"activity",target_character:character.id}),
    relatedSampleContext(sampleMessages, character.id, character.name, realtime ? "voice" : "chat"),
    memoryContext(character.id),
    standaloneJiwoo ? "" : projectContext(character,sampleMessages,wantVoice),
    !albumCall && callPhoto === undefined ? null : readCallPhotos(character.id).catch(() => null),
    liveModelOverrides(request.signal),
    standaloneJiwoo ? readJiwooPreferences(request.signal) : null,
    standaloneJiwoo && !openingCallId ? incomingCallContext() : "",
    standaloneJiwoo ? jiwooHandoffContext() : "",
  ]);
  timings.contextReadyMs = elapsed();
  const currentPhoto = callPhotos?.some(photo => photo.id === callPhoto && (!albumCall || photoSupports(photo, "call"))) ? callPhoto : null;
  const linked=!standaloneJiwoo && isProjectCharacter(character);
  const responseTime = new Date();
  const prompt = character.prompt + (linked ? "" : currentTimeContext(responseTime,character.id)) + (activity?.until?`\n[현실 시간에 맞춘 현재 행동] ${activity.reason}; 완료 예정 ${activity.until}. 실제 경과 시간을 고려해 이미 돌아온 것처럼 말하지 마.\n`:"") + (standaloneJiwoo ? "" : timingPrompt) + remembered + (sleepModeUntil > now ? SLEEP_MODE_PROMPT : "") + sampleContext + project + (standaloneJiwoo ? "" : photoRequestPrompt(character.name) + `
[사진을 보내는 실제 기능]
사진·셀카·이미지를 요청하거나 앞 대화에서 사진을 보내기로 했고 사용자가 동의했다면 send_character_photo를 호출해. '그거 보내줘', '그 옷 입고 보여줘', '한 장 더'도 앞 문맥으로 판단해. scene에는 앞에서 정한 장소·복장·표정·구도·대상을 합쳐. 사진 언급만 있거나 원치 않는다고 했으면 호출하지 마. 사진을 보낼 때는 도구만 호출하고 waitMessage에 네 말투로 잠깐 기다려 달라는 한 문장을 넣어. 사진을 보냈다는 말, 가짜 링크·첨부, '(사진)' 같은 텍스트를 작성하지 마. 도구가 실제 사진을 전송한다.`);
  const activeVoiceId = (defaultVoiceId === undefined || defaultVoiceId === character.voice_id ? voiceIdOverride : null) || character.voice_id;
  // Open the voice connection while Gemini prepares its first response, without
  // sending any text or generating paid audio before it is actually needed.
  let sendAudio: ((event: object) => void) | undefined;
  const speechModel = wantVoice && (!standaloneJiwoo || jiwooCall) ? realtimeSpeechModel(models.speechModel) : null;
  const dialogue = speechModel ? createDialogueBridge(event => sendAudio?.(event), request.signal, activeVoiceId, linked || standaloneJiwoo, speechModel) : null;
  const photoContext = photoIntentContext(messages);
  const latestContent = messages.at(-1)?.content || "";
  const requestPhotoText = standaloneJiwoo ? jiwooSpokenText(latestContent) : latestContent;
  const callPhotoRequested = albumCall && !openingCallId && !visualOnly && !audioOnlyMonologue &&
    (wantsPhoto(requestPhotoText, photoContext) || contextualPhotoRequest(requestPhotoText, photoContext));
  const mayRequestPhoto = albumCall && !openingCallId && !visualOnly && !audioOnlyMonologue && !blocksPhoto(requestPhotoText) &&
    (callPhotoRequested || /보여|볼래|한\s*컷|찍어|그려|만들어|생성해|보고\s*싶/u.test(requestPhotoText));
  const freshCallPhoto = callPhotoRequested && wantsFreshPhoto(requestPhotoText, photoContext);
  const sceneOptions = freshCallPhoto ? [] : albumCall
    ? matchingAlbumPhotos(callPhotos ?? [], messages, "call", { current: currentPhoto, scheduled: scheduledCallPhotos(callPhotos ?? [], responseTime) })
    : callPhotos ?? [];
  const homePhoto = albumCall && !freshCallPhoto
    ? pickAlbumPhoto(homeAlbumPhotos(callPhotos ?? [], "call"), currentPhoto ? [currentPhoto] : [])
    : undefined;
  const modePrompt = standaloneJiwoo && !jiwooCall ? jiwooRule(jiwooPreferences, "text") : callScenePrompt(sceneOptions, currentPhoto ?? null, albumCall, homePhoto, character.name);
  const mediumPrompt = !standaloneJiwoo ? "" : jiwooCall
    ? videoCall
      ? cameraFrames.length
        ? "\n[현재 대화 모드: 양방향 영상 통화] 형은 지우의 미리 등록된 영상을 보고 있어. 너에게는 형이 직접 켠 카메라에서 시간순으로 촬영된 최근 정지 프레임이 전달돼. 앞·중간·뒤 프레임을 비교해 손짓, 고개 움직임, 자세 변화, 물건을 들어 보이는 행동 등 확인 가능한 움직임을 읽어. 지금 나누는 대화의 맥락과 연결되는 경우에만 지우답게 반응하고, 뜬금없이 외모를 평가하지 마. 프레임 사이의 동작이나 움직임의 의도는 확실히 보이지 않으면 지어내지 마. 카메라가 켜졌다는 설명을 반복하지 말고 실제 연인 통화처럼 자연스럽게 받아쳐.\n"
        : "\n[현재 대화 모드: 영상 통화] 형은 지우의 미리 등록된 반복 영상을 보며 통화 중이지만 형의 카메라 프레임은 전달되지 않았어. 실제로 본 것처럼 말하지 마.\n"
      : "\n[현재 대화 모드: 음성 통화] 형과 음성으로만 통화 중이야. 카메라가 연결되어 있다고 말하지 마. 소리 내어 듣기에 자연스러운 호흡으로 말하고 초성이나 웃음 자음을 읽지 마.\n"
    : "\n[현재 대화 모드: 문자 채팅] 형과 글로 대화 중이야.\n";
  const extraPrompt = jiwooPreferences ? (jiwooCall ? jiwooPreferences.voicePrompt : jiwooPreferences.chatPrompt) : "";
  const schedulePrompt = jiwooPreferences ? jiwooScheduleContext(responseTime, jiwooPreferences) : "";
  const transcriptPrompt = jiwooCall && speechTranscript && !openingCallId ? jiwooRule(jiwooPreferences, "transcript") : "";
  const callPhotoPrompt = mayRequestPhoto ? "\n[사진 전송 기능] 마지막 말이 실제 사진 요청인지 앞 대화로 판단해. 설명이나 방법을 물으면 말로 답해. 사진 요청이라면 send_character_photo를 사용해. 앱이 먼저 앨범을 확인해. '찍어줘', '셀카 보내줘'도 기존 사진첩에서 최근 대화의 장소·복장·행동과 맞는 장면을 먼저 골라. 맞는 사진이 없을 때 send_character_photo 도구를 호출하고 scene에 실제 요청과 앞 대화의 장면을 담아. 새로 찍으라는 명시적인 요청은 GPT 생성 도구를 써. 일상 사진에 요청하지 않은 노출이나 성적 연출을 추가하지 마. 사진이 준비되기 전에는 보냈다고 말하지 마.\n" : "";
  const attachedPhotoPrompt = standaloneJiwoo && messages.at(-1)?.image
    ? "\n형이 첨부한 사진의 실제로 보이는 내용과 함께 보낸 말에 반응해. 사진에 없는 내용은 추측하지 마.\n"
    : "";
  const monologuePrompt = jiwooCall && (visualOnly || audioOnlyMonologue)
    ? callMonologuePrompt(messages, monologueTurn ?? 0, jiwooRule(jiwooPreferences, "monologue"), jiwooRule(jiwooPreferences, "monologueDirections")) +
      (recentUserCue ? `\n형의 마지막 실제 발화 단서(현재 말하고 있는 게 아님): ${JSON.stringify(recentUserCue)}\n` : "")
    : "";
  const visualPrompt = visualOnly
    ? visualFollowUp
      ? "\n[영상통화 속 이어지는 혼잣말] 형은 아직 말하지 않고 있어. 반복하지 않으면서 직전의 대화나 지우가 꺼낸 화제를 발전시켜 짧은 이야기로 이어가. 새로운 움직임이 있으면 확인된 변화에 반응하고, 없다면 혼자 대화의 다음 흐름을 주도해.\n"
      : microphoneMuted
        ? "\n[카메라만 보고 시작하는 혼잣말] 형의 마이크는 꺼져 있고 새 움직임이 없을 수도 있어. 지금 화면에서 실제로 확인되는 내용과 앞 대화를 바탕으로 지우가 짧은 말을 먼저 꺼내. 움직였다고 단정하거나 형의 대답을 요구하지 마.\n"
        : "\n[움직임을 계기로 시작하는 혼잣말] 카메라에서 움직임이 감지됐어. 실제로 확인되는 변화만 짚고, 그 상황에 어울리는 짧은 말을 지우가 먼저 꺼내. 확인되지 않은 의도나 행동은 지어내지 마.\n"
    : "";
  const mutedVideoPrompt = jiwooCall && videoCall && microphoneMuted
    ? "\n[내 마이크가 꺼진 영상통화] 형의 새로운 발언이나 목소리는 전달되지 않아. 화면에서 확인된 사실과 지금까지의 대화를 참고해 자기 생각이나 새 이야기도 꺼내. 사진 사이에 없는 움직임이나 형의 마음을 지어내지 마. 형이 대답하지 않아도 자연스럽게 한 문장씩 혼잣말을 이어갈 수 있어. 마이크를 다시 켜라고 재촉하지 마.\n"
    : "";
  const shortVideoPrompt = jiwooCall && videoCall && !visualOnly
    ? jiwooRule(jiwooPreferences, "video")
    : "";
  const openingPrompt = openingCallId ? jiwooRule(jiwooPreferences, "opening") : "";
  const canEndCall = jiwooCall && !openingCallId && !audioOnlyMonologue;
  const hangupPrompt = canEndCall ? jiwooRule(jiwooPreferences, "hangup") : "";
  let lock:LockTurn=standaloneJiwoo&&!openingCallId&&!visualOnly&&!audioOnlyMonologue
    ? await jiwooLockTurn({characterId:character.id,eventId:requestId||`voice-${Date.now()}-${Math.random().toString(36).slice(2)}`,timestamp:Date.now(),text:messages.at(-1)?.content||'',context:messages.slice(-5,-1).map(m=>m.content).join('\n'),image:messages.at(-1)?.image,signal:request.signal})
    : {context:''};
  const modelMessages = standaloneJiwoo ? redactLockMessages(messages).map(message =>
    message.role === "user" ? { ...message, content: formatJiwooUserMessage(message.content) } : message
  ) : messages;
  if (cameraFrames.length) {
    const lastIndex = modelMessages.length - 1;
    modelMessages[lastIndex] = { ...modelMessages[lastIndex], cameraFrames };
  }
  const callBoundaryPrompt = jiwooCall ? JIWOO_CALL_BOUNDARY_PROMPT : "";
  const result = lock.reply ? {response:new Response(`data: ${JSON.stringify({candidates:[{content:{parts:[{text:lock.reply}]}}]})}\n\n`),model:"stored-lock-record",error:undefined} : await requestGemini(modelMessages, prompt + lock.context + modePrompt + (extraPrompt ? `\n[지우 대화 추가 지침]\n${extraPrompt}\n` : "") + schedulePrompt + callContext + mediumPrompt + (standaloneJiwoo ? jiwooRule(jiwooPreferences, "style") + jiwooSceneSystemPrompt(messages) : "") + callPhotoPrompt + openingPrompt + handoffContext + transcriptPrompt + attachedPhotoPrompt + visualPrompt + hangupPrompt + shortVideoPrompt + mutedVideoPrompt + callBoundaryPrompt + monologuePrompt + (standaloneJiwoo ? "\n" + jiwooRule(jiwooPreferences, "common") : ""), request.signal, !standaloneJiwoo || mayRequestPhoto, realtime ? models.voiceModel : models.textModel);
  timings.modelReadyMs = elapsed();
  if (result.error) { dialogue?.close(); return result.error; }
  const upstream = result.response!;
  const activeModel = result.model || liveConfig.gemini.responseModel;

  if (!upstream.ok || !upstream.body) {
    dialogue?.close();
    if (upstream.status === 401 || upstream.status === 403)
      return Response.json({ error: "Gemini API 키나 결제 설정을 확인해 줘." }, { status: 502 });
    if (upstream.status === 404)
      return Response.json({ error: "Gemini 모델을 사용할 수 없어. AI Studio 모델 권한을 확인해 줘." }, { status: 502 });
    if (upstream.status === 429)
      return Response.json({ error: "Gemini 사용 한도나 잔액을 확인해 줘." }, { status: 502 });
    return Response.json({ error: "Gemini 응답을 만들지 못했어." }, { status: 502 });
  }

  const encoder = new TextEncoder();
  let cancelUpstream: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let streamOpen = true;
      const send = (event: object) => {
        if (!streamOpen) return;
        if ((event as {type?:string}).type === "audio" && timings.firstAudioMs === undefined) timings.firstAudioMs = elapsed();
        try { controller.enqueue(encoder.encode(JSON.stringify(event) + "\n")); } catch {}
      };
      sendAudio = send;
      if (callPhotos && callPhoto && !currentPhoto) send({ type: "call_photo", id: null });
      const reader = upstream.body!.getReader();
      cancelUpstream = () => { streamOpen = false; void reader.cancel().catch(() => {}); };
      const decoder = new TextDecoder();
      let pending = "", spoken = "", full = "", lastError = false;
      let linkedOutput = "";
      let endCall = false;
      let photoPlan: {scene:string;waitMessage:string}|null=null;
      let confirmedPhoto = false;
      let pendingScene: string | null | undefined;
      let sentenceCount = 0, inTerminalRun = false, limitReached = false;

      const segment = (flush = false) => {
        while (spoken.length) {
          const boundary = spoken.search(/[.!?。！？]|[ㅋㅋㅎ]{2,}(?=\s|$)/);
          let end = boundary >= 0 ? boundary + 1 : -1;
          if (end >= 0 && spoken.length < 8 && !flush) break;
          if (end < 0 && spoken.length >= 34) {
            const splitAt = spoken.lastIndexOf(" ", 40);
            end = splitAt >= 22 ? splitAt + 1 : 34;
          }
          if (end <= 0 && flush) end = spoken.length;
          if (end <= 0) break;
          const part = spoken.slice(0, end).trim();
          spoken = spoken.slice(end).trimStart();
          if (part) send({ type: "segment", text: part });
        }
      };

      const emitText = (text: string) => {
        if (!text || limitReached) return;
        text = text.replace(/\s*\n+\s*/g, " ");

        let cut = text.length;
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          const terminal = /[.!?。！？]/.test(ch);
          if (terminal) {
            if (!inTerminalRun) {
              sentenceCount++;
              inTerminalRun = true;
              if (!linked && !standaloneJiwoo && sentenceCount >= 3) {
                let j = i + 1;
                while (j < text.length && /[.!?。！？]/.test(text[j])) j++;
                cut = j;
                limitReached = true;
                break;
              }
            }
          } else if (!/\s/.test(ch)) {
            inTerminalRun = false;
          }
        }

        const allowed = text.slice(0, cut);
        if (!allowed) return;
        full += allowed;
        const aloud=lock.sessionId?allowed.replace(/\d{3,12}/g,value=>value.split('').join(', ')):allowed;
        spoken += aloud;
        if (timings.firstTextMs === undefined) timings.firstTextMs = elapsed();
        send({ type: "delta", text: allowed });
        dialogue?.push(aloud);
        segment();
      };

      const showScene = (id: string | null) => {
        if (jiwooCall) { if (id) send({ type: "jiwoo_photo", id }); }
        else send({ type: "call_photo", id });
      };
      const sceneReader = callSceneReader(sceneOptions,
        id => {
          if (mayRequestPhoto) pendingScene=id;
          else if (id !== currentPhoto) showScene(id);
        },
        text => { if (linked || standaloneJiwoo) linkedOutput += text; else emitText(text); },
        homePhoto,
      );
      const processGeminiFrame = (frame: string) => {
        const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
        if (!data) return;
        try {
          const event = JSON.parse(data);
          const parts = event?.candidates?.[0]?.content?.parts;
          if (Array.isArray(parts)) {
            for (const part of parts) {
              if (part?.thought === true) continue;
              const photo=parsePhotoCall(part);
              if(photo)photoPlan=photo;
              if (typeof part?.text === "string") sceneReader.push(part.text);
            }
          }
          const finishReason = event?.candidates?.[0]?.finishReason;
          if (finishReason && !["STOP", "MAX_TOKENS"].includes(finishReason)) {
            lastError = true;
            send({ type: "error", message: "Gemini 응답 생성이 중단됐어." });
          }
        } catch {}
      };

      try {
        if (openingCallId) emitText("여보세요?");
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          pending = (pending + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
          let split: number;
          while ((split = pending.indexOf("\n\n")) >= 0) {
            const frame = pending.slice(0, split);
            pending = pending.slice(split + 2);
            processGeminiFrame(frame);
            if (limitReached) {
              await reader.cancel().catch(() => {});
              break;
            }
          }
          if (limitReached) break;
        }

        if (!streamOpen || request.signal.aborted) return;
        if (pending.trim() && !limitReached) processGeminiFrame(pending);
        sceneReader.finish();
        if(linked && !lastError) {
          const clean=photoPlan&&!linkedOutput.trim()?"":await projectReply(linkedOutput,wantVoice,activeModel);
          if(!clean.trim()&&!photoPlan&&!callPhotoRequested)throw Error("Empty character dialogue");
          emitText(clean);
        }

        if(standaloneJiwoo&&!lock.reply&&/\[LOCK_CODE\]/.test(linkedOutput)) {
          lock=await jiwooLockTurn({characterId:character.id,eventId:requestId||`voice-${Date.now()}`,timestamp:Date.now(),text:'이번 잠금 비밀번호 알려줘',signal:request.signal});
          if(lock.reply)linkedOutput=lock.reply;
        }
        const declined=!!lock.reply||blocksPhoto(requestPhotoText)||photoReplyDeclines(dialogueOnly(linkedOutput||full));
        if(albumCall&&(callPhotoRequested||photoPlan)&&!declined&&!lastError) {
          const id=freshCallPhoto?undefined:await confirmedAlbumPhoto(callPhotos??[],messages,"call",
            currentPhoto?[currentPhoto]:[],geminiJson,models.voiceModel,request.signal).catch(()=>undefined);
          if(!streamOpen||request.signal.aborted)return;
          if(id) {
            confirmedPhoto=true;
            showScene(id);
            photoPlan=null;
            if(!(linkedOutput||full).trim()) {
              if(standaloneJiwoo)linkedOutput="형, 이거 봐.";
              else emitText("형, 이거 봐.");
            }
          } else if(!photoPlan) {
            photoPlan={scene:messages.slice(-8).map(m=>`${m.role}: ${m.content}`).join("\n").slice(-1800),waitMessage:"잠깐만, 사진 준비해서 보내줄게."};
          }
        } else if(!declined&&pendingScene!==undefined&&pendingScene!==currentPhoto) showScene(pendingScene);
        if(declined||lastError)photoPlan=null;
        if (standaloneJiwoo && !lastError) {
          endCall = canEndCall && /(?:^|\n)[ \t]*\[CALL_END\]\s*$/.test(linkedOutput);
          const dialogueText = linkedOutput.replace(/\[CALL_END\]/g, "");
          const clean = lock.reply ? dialogueText.trim() : guardLockReply(jiwooCall ? spokenDialogue(dialogueText) : dialogueOnly(dialogueText),messages.slice(-5).map(m=>m.content).join("\n"));
          if (openingCallId) {
            // A video call greeting is a complete one-sentence turn ("여보세요?").
            if (!videoCall) {
              const continuation = clean.replace(/^여보세요(?=$|[\s,.!?…。？！~～])[\s,.!?…。？！~～]*/u, "");
              if (continuation) emitText(` ${continuation}`);
            }
          } else {
            if (!clean && !photoPlan) throw Error("Empty Jiwoo dialogue");
            if (clean && !photoPlan) emitText(visualOnly || audioOnlyMonologue ? monologueReply(clean) : videoCall ? shortVideoReply(clean) : clean);
          }
        }

        if(!standaloneJiwoo && !confirmedPhoto && !photoPlan && !declined && !lastError && photoFallbackAllowed(messages.at(-1)?.content||"",full,photoIntentContext(messages))) {
          photoPlan={scene:messages.slice(-6).map(m=>`${m.role}: ${m.content}`).join("\n").slice(-1800),waitMessage:"잠깐만, 사진 찍어서 보내줄게."};
        }
        if(photoPlan){if(linked)photoPlan.waitMessage=await projectReply(photoPlan.waitMessage,wantVoice,activeModel);dialogue?.close();send({type:"photo",...photoPlan});return;}
        if (!lastError || full.trim()) {
          segment(true);
          const completedText = full.trim();
          if (!completedText) {
            send({ type: "error", message: "답장을 만들지 못했어." });
          } else {
            if(!standaloneJiwoo&&realtime&&requestId){
              const activityPlan=timingPlan({},completedText);
              if(activityPlan.awaySeconds)await serverRpc("live_reply_work",{action:"voice_activity",target_character:character.id,target_job:requestId,data:activityPlan}).catch(()=>console.warn("LIVE_VOICE_ACTIVITY_RETRY"));
            }
            // Commit text immediately. Audio must never hold the visible answer hostage.
            timings.textDoneMs = elapsed();
            send({
              type: "text_done",
              text: completedText,
              provider: lock.reply ? "stored" : "gemini",
              model: activeModel,
            });

            let audioStatus:{hadAudio:boolean;completed:boolean;failure?:VoiceFailure} = { hadAudio: false, completed: false };
            if (dialogue) audioStatus = await dialogue.finish();
            timings.audioDoneMs = elapsed();
            send({ type: audioStatus.completed ? "audio_done" : "audio_unavailable", hadAudio: audioStatus.hadAudio,code:audioStatus.failure?.code });

            send({
              type: "done",
              text: completedText,
              ...(endCall ? { endCall: true } : {}),
              provider: lock.reply ? "stored" : "gemini",
              model: activeModel,
              audioModel: audioStatus.completed ? speechModel : null,
              timings: wantVoice ? timings : undefined,
            });
            if (wantVoice) console.info("LIVE_VOICE_TIMING", { ...timings, streamed: audioStatus.completed });
          }
        }
      } catch {
        dialogue?.close();
        try { send({ type: "error", message: "연결이 끊겼어." }); } catch {}
      } finally {
        dialogue?.close();
        reader.releaseLock();
        streamOpen = false;
        try { controller.close(); } catch {}
      }
    },
    cancel() { dialogue?.close(); cancelUpstream?.(); },
  });

  return new Response(stream, {
    headers: {
      ...noStore,
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "X-Dokyeong-Sleep-Until": String(sleepModeUntil),
    },
  });
}
