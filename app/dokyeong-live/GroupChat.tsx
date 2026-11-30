"use client";
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {defaultGroupSettings,validGroupSettings,type GroupSettings,type GroupRoom,type GroupMessage,type GroupPage} from '@/lib/dokyeong/group-chat';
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
function GroupSettingsDialog({room,characters,onSaved,onClose}:{room:GroupRoom;characters:GroupCharacter[];onSaved:()=>Promise<void>;onClose:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null),[draft,setDraft]=useState<GroupSettings>({...room});
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{dialog.current?.showModal();},[]);
  async function save(e:FormEvent){e.preventDefault();if(busy||!validGroupSettings(draft))return;setBusy(true);setError('');try{await groupCall('save',room.id,{...draft,version:room.version});await onSaved();onClose();}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <dialog ref={dialog} className={group.dialog} aria-label="단체방 설정" onClose={onClose}>
    <div className={group.dialogHeader}><h2>단체방 설정</h2><button type="button" aria-label="설정 닫기" onClick={()=>dialog.current?.close()}>×</button></div>
    <form onSubmit={save}><GroupFields value={draft} onChange={setDraft} characters={characters} disabled={busy}/>
      {error&&<p role="alert" className={group.error}>{error}</p>}
      <button type="submit" className={group.primary} style={{width:'100%',marginTop:20}} disabled={busy||!validGroupSettings(draft)}>{busy?'저장 중…':'설정 저장'}</button>
    </form>
  </dialog>;
}
export default function GroupChat({roomId,characters,onBack,onChanged}:{roomId:string;characters:GroupCharacter[];onBack:()=>boolean|void;onChanged:()=>void}) {
  const [page,setPage]=useState<GroupPage|null>(null),[older,setOlder]=useState<GroupMessage[]>([]),[before,setBefore]=useState<number|null>(null);
  const [draft,setDraft]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[settings,setSettings]=useState(false);
  const [profile,setProfile]=useState<ProfileCharacter|null>(null),requestVersion=useRef(0),surface=useRef<HTMLElement|null>(null);
  const input=useRef<HTMLInputElement>(null),settingsVersion=useRef(0),timer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const refresh=useCallback(async()=>{
    const version=++requestVersion.current;
    const response=await fetch(`/api/dokyeong/groups?roomId=${roomId}`,{cache:'no-store'});const value=await response.json();
    if(!response.ok)throw Error(value.error||'대화를 불러오지 못했어.');
    if(version===requestVersion.current){setPage(value);setBefore(current=>current??(value.messages.length===100?value.before:null));setError('');}
    return value as GroupPage;
  },[roomId]);
  useEffect(()=>{
    let cancelled=false;
    const poll=async()=>{try{await refresh();}catch(e){if(!cancelled)setError((e as Error).message);}if(!cancelled)timer.current=setTimeout(()=>void poll(),1800);};
    void poll();return()=>{cancelled=true;requestVersion.current++;if(timer.current)clearTimeout(timer.current);};
  },[refresh]);
  const room=page?.room;
  const messages=[...new Map([...older,...(page?.messages||[])].map(m=>[m.id,m])).values()].sort((a,b)=>(a.seq||0)-(b.seq||0));
  const scroll=useChatScroll(true,roomId,!!page,messages,'');
  function back(){if(profile){setProfile(null);return false;}if(settings){setSettings(false);return false;}return onBack();}
  useBackSwipe(surface,back,true);
  async function action(name:'pause'|'start'){
    if(busy)return;setBusy(true);setError('');try{await groupCall(name,roomId);await refresh();onChanged();}catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  async function send(e:FormEvent){
    e.preventDefault();const text=(input.current?.value??draft).trim();if(!text||busy)return;
    setBusy(true);setError('');try{await groupCall('send',roomId,{messageId:crypto.randomUUID(),text});setDraft('');if(input.current)input.current.value='';await refresh();scroll.goLatest();onChanged();}catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  async function loadOlder(){if(!before||busy)return;setBusy(true);try{const response=await fetch(`/api/dokyeong/groups?roomId=${roomId}&before=${before}`,{cache:'no-store'});const value=await response.json();if(!response.ok)throw Error(value.error);setOlder(current=>[...value.messages,...current]);setBefore(value.messages.length===100?value.before:null);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  return <main ref={surface} lang="ko" className={styles.shell}>
    <div className={styles.phone}>
      <header className={`${styles.chatHeader} ${group.groupHeader}`}>
        <div className={group.headerBack}><button className={styles.backButton} onClick={back} aria-label="채팅 목록"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 4.5 8 12l7.5 7.5"/></svg></button>
          <div className={group.title}><strong>{room?.name||'단체 대화'}</strong><small>나와 캐릭터 {room?.participantIds.length||0}명</small></div></div>
        <div className={group.headerActions}><button type="button" aria-label="캐릭터 초대 및 단체방 설정" disabled={!room} onClick={()=>{settingsVersion.current++;setSettings(true);}}>⚙</button></div>
      </header>
      {room&&<><div className={group.roster}>{room.participantIds.map(id=>{const c=characters.find(c=>c.id===id);return c?<button key={id} type="button" aria-label={`${c.name} 프로필 크게 보기`} onClick={()=>setProfile(c)}><span className={group.rosterAvatar}><CharacterAvatar name={c.name} src={c.avatar_url}/></span><span>{c.name}</span></button>:null;})}</div>
        <div className={group.status}><div>{room.active?'캐릭터들이 대화를 이어가고 있어':room.error||'대화 대기 중'}<div className={group.counts}><span>전체 {room.turnsUsed}/{room.totalLimit}</span>{room.participantIds.map(id=><span key={id}>{characters.find(c=>c.id===id)?.name||'캐릭터'} {room.counts[id]||0}/{room.autoEnabled?room.perCharacterLimit:1}</span>)}</div></div>
          <div className={group.actions}><button type="button" disabled={busy} onClick={()=>void action(room.active?'pause':'start')}>{room.active?'대화 멈추기':'캐릭터 대화 시작'}</button></div>
        </div></>}
      <div className={styles.chatViewport}><section ref={scroll.scrollRef} className={styles.chatArea} onScroll={scroll.onScroll} aria-label="단체 대화 메시지">
        <div ref={scroll.contentRef} className={styles.chatContent}>
          {before&&<button type="button" className={group.older} disabled={busy} onClick={()=>void loadOlder()}>이전 대화 보기</button>}
          {!page&&<p className={group.empty}>대화를 불러오고 있어.</p>}
          {page&&!messages.length&&<p className={group.empty}>캐릭터들을 초대했어.<br/>먼저 말을 걸거나 캐릭터 대화를 시작해 봐.</p>}
          {messages.map(m=>{const c=characters.find(c=>c.id===m.speakerId);return m.role==='user'?<div key={m.id} className={styles.userRow}><div className={styles.bubbleLine}><div className={`${styles.bubble} ${styles.userBubble}`}>{m.content}</div></div></div>:
            <div key={m.id} className={styles.assistantRow}><button type="button" className={`${styles.messageAvatar} ${group.avatarButton}`} aria-label={`${m.speakerName} 프로필 크게 보기`} onClick={()=>setProfile(c||{name:m.speakerName})}><CharacterAvatar name={m.speakerName} src={c?.avatar_url}/></button>
              <div className={styles.messageColumn}><span className={styles.senderName}>{m.speakerName}</span><div className={styles.bubbleLine}><div className={`${styles.bubble} ${styles.assistantBubble}`}>{m.content}</div><time>{new Date(m.ts).toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Seoul'})}</time></div></div></div>;})}
        </div>
      </section>{scroll.showLatest&&<button className={styles.latestButton} aria-label="최신 메시지로 이동" onClick={scroll.goLatest}>↓</button>}</div>
      {error&&<p role="alert" className={group.error} style={{padding:'0 18px'}}>{error}</p>}
      <form className={styles.composer} onSubmit={send}><div className={styles.composerPill}><input ref={input} value={draft} onChange={e=>setDraft(e.target.value)} maxLength={2000} placeholder="단체방에 메시지 보내기" aria-label="단체방 메시지" disabled={!room}/><button type="submit" className={styles.sendButton} disabled={!room||busy||!draft.trim()} aria-label="단체방 메시지 보내기">↑</button></div></form>
    </div>
    {settings&&room&&<GroupSettingsDialog key={settingsVersion.current} room={room} characters={characters} onClose={()=>setSettings(false)} onSaved={async()=>{await refresh();onChanged();}}/>}
    <ProfilePhotoDialog character={profile} onClose={()=>setProfile(null)}/>
  </main>;
}
