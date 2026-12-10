"use client";
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {defaultGroupSettings,validGroupSettings,groupMediaUrl,type GroupImage,type GroupSettings,type GroupRoom,type GroupMessage,type GroupPage} from '@/lib/dokyeong/group-chat';
import {prepareChatImage} from './prepareChatImage';
import {useGroupVoice} from './useGroupVoice';
import {callPhotoUrl} from '@/lib/dokyeong/call-scenes';
import CharacterAvatar from './CharacterAvatar';
import ProfilePhotoDialog,{type ProfileCharacter} from './ProfilePhotoDialog';
import {useChatScroll} from './useChatScroll';
import {useBackSwipe} from './useBackSwipe';
import styles from './live.module.css';
import group from './group-chat.module.css';
export type GroupCharacter=ProfileCharacter & {id:string};
async function groupCall<T>(action:string,roomId?:string,data?:object):Promise<T> {
  const response=await fetch('/api/dokyeong/groups',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,roomId,data}),cache:'no-store'});
  const result=await response.json();if(!response.ok)throw Error(result.error||'처리하지 못했어.');return result;
}
export function useGroupRooms(enabled:boolean) {
  const [rooms,setRooms]=useState<GroupRoom[]>([]),[error,setError]=useState('');
  const refresh=useCallback(async()=>{
    if(!enabled)return;
    try {const response=await fetch('/api/dokyeong/groups',{cache:'no-store'});const value=await response.json();if(!response.ok)throw Error(value.error);setRooms(value);setError('');}
    catch {setError('단체 대화방을 불러오지 못했어.');}
  },[enabled]);
  useEffect(()=>{if(!enabled)return;void refresh();const timer=window.setInterval(()=>{if(!document.hidden)void refresh();},6000);return()=>clearInterval(timer);},[enabled,refresh]);
  return {rooms,error,refresh};
}
function GroupFields({value,onChange,characters,disabled}:{value:GroupSettings;onChange:(v:GroupSettings)=>void;characters:GroupCharacter[];disabled:boolean}) {
  return <div className={group.fields}>
    <label>방 이름<input type="text" value={value.name} maxLength={80} required disabled={disabled} onChange={e=>onChange({...value,name:e.target.value})}/></label>
    <fieldset disabled={disabled}><legend>초대할 캐릭터 · {value.participantIds.length}명 선택</legend>
      <div className={group.members}>{characters.map(c=><label key={c.id} className={group.member}>
        <input type="checkbox" checked={value.participantIds.includes(c.id)} onChange={e=>onChange({...value,participantIds:e.target.checked?[...value.participantIds,c.id]:value.participantIds.filter(id=>id!==c.id)})}/>
        <span className={group.memberAvatar}><CharacterAvatar name={c.name} src={c.avatar_url}/></span><span>{c.name}</span>
      </label>)}</div><p>캐릭터 두 명 이상을 선택해 줘. 나는 자동으로 참여해.</p>
    </fieldset>
    <label className={group.toggle}><input type="checkbox" checked={value.autoEnabled} disabled={disabled} onChange={e=>onChange({...value,autoEnabled:e.target.checked})}/><span>내가 말하지 않아도 캐릭터끼리 대화</span></label>
    <p>켜두면 앱을 닫아도 아래 한도까지 이어가. 끄면 내가 말한 뒤 각 캐릭터가 한 번씩 답해.</p>
    <label>전체 연속 메시지 제한<input type="number" min={1} max={100} required value={value.totalLimit} disabled={disabled} onChange={e=>onChange({...value,totalLimit:Number(e.target.value)})}/></label>
    <label>캐릭터 한 명당 메시지 제한<input type="number" min={1} max={20} required value={value.perCharacterLimit} disabled={disabled} onChange={e=>onChange({...value,perCharacterLimit:Number(e.target.value)})}/></label>
    <p>내가 마지막으로 말한 뒤 보낼 수 있는 개수야. 먼저 닿은 한도에서 멈추고, 내가 다시 말하면 횟수가 새로 시작돼.</p>
  </div>;
}
export function GroupCreator({characters,initialIds=[],onCreated,onClose}:{characters:GroupCharacter[];initialIds?:string[];onCreated:(room:GroupRoom)=>void;onClose:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [draft,setDraft]=useState<GroupSettings>({...defaultGroupSettings,participantIds:initialIds});
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{dialog.current?.showModal();},[]);
  async function create(e:FormEvent){e.preventDefault();if(busy||!validGroupSettings(draft))return;setBusy(true);setError('');try{onCreated(await groupCall<GroupRoom>('create',undefined,draft));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <dialog ref={dialog} className={group.dialog} aria-label="단체 대화 만들기" onClose={onClose}>
    <div className={group.dialogHeader}><h2>단체 대화 만들기</h2><button type="button" aria-label="만들기 닫기" onClick={()=>dialog.current?.close()}>×</button></div>
    <form onSubmit={create}><GroupFields value={draft} onChange={setDraft} characters={characters} disabled={busy}/>
      {error&&<p role="alert" className={group.error}>{error}</p>}<p className={group.hint}>캐릭터들은 각자 저장된 설정과 말투로 대화해.</p>
      <button type="submit" className={group.primary} style={{width:'100%',marginTop:20}} disabled={busy||!validGroupSettings(draft)}>{busy?'만드는 중…':'대화방 만들기'}</button>
    </form>
  </dialog>;
}
function GroupSettingsDialog({room,characters,onSaved,onAction,onClose}:{room:GroupRoom;characters:GroupCharacter[];onSaved:()=>Promise<void>;onAction:(name:'pause'|'start'|'reset')=>Promise<void>;onClose:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null),baseVersion=useRef(room.version),[draft,setDraft]=useState<GroupSettings>({...room});
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[confirmNew,setConfirmNew]=useState(false);
  useEffect(()=>{dialog.current?.showModal();},[]);
  async function save(e:FormEvent){e.preventDefault();if(busy||!validGroupSettings(draft))return;setBusy(true);setError('');try{await groupCall('save',room.id,{...draft,version:baseVersion.current});await onSaved();onClose();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  async function act(name:'pause'|'start'|'reset'){if(busy)return;setBusy(true);setError('');try{await onAction(name);setConfirmNew(false);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <dialog ref={dialog} className={group.dialog} aria-label="단체방 설정" onClose={onClose}>
    <div className={group.dialogHeader}><h2>단체방 설정</h2><button type="button" aria-label="설정 닫기" onClick={()=>dialog.current?.close()}>×</button></div>
    <section className={group.conversationControls} aria-label="대화 진행 설정">
      <strong>{room.active?'캐릭터들이 대화를 이어가고 있어':room.error||'대화 대기 중'}</strong>
      <div className={group.counts}><span>전체 {room.turnsUsed}/{room.totalLimit}</span>{room.participantIds.map(id=><span key={id}>{characters.find(c=>c.id===id)?.name||'캐릭터'} {room.counts[id]||0}/{room.autoEnabled?room.perCharacterLimit:1}</span>)}</div>
      <div className={group.actions}><button type="button" disabled={busy} onClick={()=>void act(room.active?'pause':'start')}>{room.active?'대화 멈추기':'캐릭터 대화 시작'}</button><button type="button" disabled={busy} onClick={()=>setConfirmNew(!confirmNew)}>새로운 대화</button></div>
      {confirmNew&&<div className={group.newConversation}><p>이전 기록은 보관하고, 현재 방에서 새 문맥으로 시작해.</p><button type="button" className={group.primary} disabled={busy} onClick={()=>void act('reset')}>새 대화 시작</button></div>}
    </section>
    <form onSubmit={save}><GroupFields value={draft} onChange={setDraft} characters={characters} disabled={busy}/>
      {error&&<p role="alert" className={group.error}>{error}</p>}
      <button type="submit" className={group.primary} style={{width:'100%',marginTop:20}} disabled={busy||!validGroupSettings(draft)}>{busy?'처리 중…':'설정 저장'}</button>
    </form>
  </dialog>;
}
function GroupPhotoViewer({src,onClose}:{src:string|null;onClose:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(src&&!dialog.current?.open)dialog.current?.showModal();else if(!src)dialog.current?.close();},[src]);
  return <dialog ref={dialog} className={styles.photoViewer} aria-label="단체방 사진 크게 보기" onClose={onClose}>
    <div className={styles.photoViewerToolbar}><button className={styles.photoViewerAction} type="button" aria-label="사진 닫기" onClick={onClose}>×</button>{src&&<a className={styles.photoViewerAction} href={src} download="photo.jpg" aria-label="사진 저장">↓</a>}</div>
    <div className={styles.photoViewerStage}>{src&&<img src={src} alt="단체방에서 주고받은 사진"/>}</div>
  </dialog>;
}
export default function GroupChat({roomId,characters,onBack,onChanged}:{roomId:string;characters:GroupCharacter[];onBack:()=>boolean|void;onChanged:()=>void}) {
  const [page,setPage]=useState<GroupPage|null>(null),[older,setOlder]=useState<GroupMessage[]>([]),[before,setBefore]=useState<number|null>(null);
  const [draft,setDraft]=useState(''),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[busy,setBusy]=useState(false),[settings,setSettings]=useState(false),[attachment,setAttachment]=useState<GroupImage|null>(null),[photo,setPhoto]=useState<string|null>(null);
  const [profile,setProfile]=useState<ProfileCharacter|null>(null),requestVersion=useRef(0),surface=useRef<HTMLElement|null>(null),conversation=useRef('');
  const input=useRef<HTMLInputElement>(null),fileInput=useRef<HTMLInputElement>(null),sending=useRef(false),settingsVersion=useRef(0),timer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const refresh=useCallback(async()=>{
    const version=++requestVersion.current;
    const response=await fetch(`/api/dokyeong/groups?roomId=${roomId}`,{cache:'no-store'});const value=await response.json();
    if(!response.ok)throw Error(value.error||'대화를 불러오지 못했어.');
    if(version===requestVersion.current){
      if(conversation.current&&conversation.current!==value.room.conversationId){setOlder([]);setBefore(null);setAttachment(null);setPhoto(null);}
      conversation.current=value.room.conversationId;setPage(value);setBefore(current=>current??(value.messages.length===100?value.before:null));setLoadError('');
    }
    return value as GroupPage;
  },[roomId]);
  useEffect(()=>{
    let cancelled=false;
    const poll=async()=>{try{await refresh();}catch(e){if(!cancelled)setLoadError((e as Error).message);}if(!cancelled)timer.current=setTimeout(()=>void poll(),1800);};
    void poll();return()=>{cancelled=true;requestVersion.current++;if(timer.current)clearTimeout(timer.current);};
  },[refresh]);
  const room=page?.room;
  const messages=[...new Map([...older,...(page?.messages||[])].map(m=>[m.id,m])).values()].sort((a,b)=>(a.seq||0)-(b.seq||0));
  const scroll=useChatScroll(true,roomId,!!page,messages,'');
  async function sendMessage(text:string,image?:GroupImage){
    if(sending.current)throw Error('앞 메시지를 보내고 있어. 잠깐 뒤 다시 말해 줘.');
    sending.current=true;setBusy(true);setError('');
    try{await groupCall('send',roomId,{messageId:crypto.randomUUID(),text,...(image?{image}:{})});await refresh();scroll.goLatest();onChanged();}
    finally{sending.current=false;setBusy(false);}
  }
  const voice=useGroupVoice({roomId,messages:page?.messages||[],conversationId:room?.conversationId,onSend:async text=>{await sendMessage(text);},onMode:async mode=>{await groupCall('mode',roomId,{mode});return refresh();},onError:setError});
  function back(){if(photo){setPhoto(null);return false;}if(profile){setProfile(null);return false;}if(settings){setSettings(false);return false;}voice.stop();return onBack();}
  useBackSwipe(surface,back,true);
  async function action(name:'pause'|'start'|'reset'){
    if(sending.current)return;
    voice.interrupt();if(name==='reset'){voice.stop(false);setDraft('');}
    await groupCall(name,roomId);await refresh();onChanged();
  }
  async function send(e:FormEvent){
    e.preventDefault();const text=(input.current?.value??draft).trim();if((!text&&!attachment)||busy)return;
    voice.interrupt();try{await sendMessage(text,attachment||undefined);setDraft('');setAttachment(null);}catch(e){setError((e as Error).message);}
  }
  async function attach(file?:File){if(!file)return;setBusy(true);try{const image=await prepareChatImage(file);setAttachment({...image,mimeType:'image/jpeg'});}catch(e){setError((e as Error).message);}finally{setBusy(false);if(fileInput.current)fileInput.current.value='';}}
  async function loadOlder(){if(!before||busy)return;setBusy(true);try{const response=await fetch(`/api/dokyeong/groups?roomId=${roomId}&before=${before}`,{cache:'no-store'});const value=await response.json();if(!response.ok)throw Error(value.error);if(value.room.conversationId!==conversation.current)return;setOlder(current=>[...value.messages,...current]);setBefore(value.messages.length===100?value.before:null);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  function messagePhoto(m:GroupMessage){
    const src=m.hasImage?groupMediaUrl(roomId,m.id):m.albumPhotoId&&m.speakerId?callPhotoUrl(m.speakerId,m.albumPhotoId):null;
    if(src)return <div className={styles.imageBubble}><button className={styles.photoThumbnail} type="button" aria-label={`${m.speakerName}의 사진 크게 보기`} onClick={()=>setPhoto(src)}><img src={src} alt={`${m.speakerName}이 보낸 사진`} loading="lazy"/></button></div>;
    if(m.imageStatus==='queued'||m.imageStatus==='running')return <span className={group.photoProgress}>사진 준비 중…</span>;
    if(m.imageStatus==='failed')return <span className={group.photoFailure}>{m.imageError||'사진을 만들지 못했어. 다시 요청해 줘.'}</span>;
    return null;
  }
  return <main ref={surface} lang="ko" className={styles.shell}>
    <div className={styles.phone}>
      <header className={`${styles.chatHeader} ${group.groupHeader}`}>
        <div className={group.headerBack}><button type="button" className={group.plainButton} aria-label="대화 목록으로" onClick={back}>‹</button><strong className={group.title}>{room?.name||'단체 대화'}</strong></div>
        <div className={group.headerActions}><button type="button" aria-label={voice.active?'단체 음성 통화 종료':'단체 음성 통화 시작'} title={voice.active?'통화 종료':'음성 통화'} disabled={!room||voice.connecting} onClick={()=>voice.active?voice.stop():void voice.start()}>{voice.active?'◼':'☎'}</button><button type="button" aria-label="단체방 설정" disabled={!room} onClick={()=>{settingsVersion.current++;setSettings(true);}}>⚙</button></div>
      </header>
      {room&&<div className={group.roster} aria-label="채팅 참여자"><span>나</span>{room.participantIds.map(id=>{const c=characters.find(c=>c.id===id);return c?<span key={id}>{c.name}</span>:null;})}</div>}
      {(voice.active||voice.connecting)&&<div className={group.voiceBar} role="status"><span>{voice.connecting?'통화 연결 중…':voice.speaker?`${voice.speaker} 말하는 중`:voice.transcribing?'내 말을 듣고 있어…':voice.listening?'듣는 중…':voice.muted?'마이크 꺼짐':'음성 통화 중'}</span><button type="button" disabled={!voice.active} onClick={voice.toggleMute}>{voice.muted?'마이크 켜기':'음소거'}</button><button type="button" onClick={()=>voice.stop()}>통화 종료</button></div>}
      <div className={styles.chatViewport}><section ref={scroll.scrollRef} className={styles.chatArea} onScroll={scroll.onScroll} aria-label="단체 대화 메시지">
        <div ref={scroll.contentRef} className={styles.chatContent}>
          {before&&<button type="button" className={group.older} disabled={busy} onClick={()=>void loadOlder()}>이전 대화 보기</button>}
          {!page&&<p className={group.empty}>대화를 불러오고 있어.</p>}
          {page&&!messages.length&&<p className={group.empty}>먼저 말을 걸어 봐.<br/>설정에서 캐릭터 대화도 시작할 수 있어.</p>}
          {messages.map(m=>{const c=characters.find(c=>c.id===m.speakerId);return m.role==='user'?<div key={m.id} className={styles.userRow}><div className={styles.userStack}>{messagePhoto(m)}{m.content&&<div className={`${styles.bubble} ${styles.userBubble}`}>{m.content}</div>}</div></div>:
            <div key={m.id} className={styles.assistantRow}><button type="button" className={`${styles.messageAvatar} ${group.avatarButton}`} aria-label={`${m.speakerName} 프로필 크게 보기`} onClick={()=>setProfile(c||{name:m.speakerName})}><CharacterAvatar name={m.speakerName} src={c?.avatar_url}/></button>
              <div className={styles.messageColumn}><span className={styles.senderName}>{m.speakerName}</span>{voice.captionIds.has(m.id)&&<small role="status">음성 재생 실패 · 자막으로 표시</small>}{messagePhoto(m)}<div className={styles.bubbleLine}><div className={`${styles.bubble} ${styles.assistantBubble}`}>{m.content}</div><time>{new Date(m.ts).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Seoul'})}</time></div></div></div>;})}
        </div>
      </section>{scroll.showLatest&&<button className={styles.latestButton} aria-label="최신 메시지로 이동" onClick={scroll.goLatest}>↓</button>}</div>
      {(error||loadError)&&<p role="alert" className={group.error} style={{padding:'0 18px'}}>{error||loadError}</p>}
      {attachment&&<div className={group.attachment}><img src={attachment.dataUrl} alt="보낼 사진 미리 보기"/><button type="button" aria-label="첨부 사진 취소" onClick={()=>setAttachment(null)}>×</button></div>}
      <form className={styles.composer} onSubmit={send}><input ref={fileInput} type="file" accept="image/*" className={styles.hiddenFile} onChange={e=>void attach(e.target.files?.[0])}/><div className={styles.composerPill}><button type="button" className={styles.composerIcon} disabled={!room||busy} aria-label="단체방 사진 첨부" onClick={()=>fileInput.current?.click()}>＋</button><input ref={input} value={draft} onChange={e=>setDraft(e.target.value)} maxLength={2000} placeholder="단체방에 메시지 보내기" aria-label="단체방 메시지" disabled={!room}/><button type="submit" className={styles.sendButton} disabled={!room||busy||(!draft.trim()&&!attachment)} aria-label="단체방 메시지 보내기">↑</button></div></form>
    </div>
    {settings&&room&&<GroupSettingsDialog key={settingsVersion.current} room={room} characters={characters} onAction={action} onClose={()=>setSettings(false)} onSaved={async()=>{await refresh();onChanged();}}/>}
    <ProfilePhotoDialog character={profile} onClose={()=>setProfile(null)}/><GroupPhotoViewer src={photo} onClose={()=>setPhoto(null)}/>
  </main>;
}
