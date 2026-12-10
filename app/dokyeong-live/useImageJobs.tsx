"use client";
import {useEffect,useRef,useState} from 'react';
import styles from './live.module.css';
type Job={id:string;message_id?:string;status:string;attempts:number;error:string;created_at:string;updated_at:string};
const dismissedKey=(id:string)=>'live-dismissed-image-errors:'+id;
function dismissed(id:string):string[]{try{const value=JSON.parse(localStorage.getItem(dismissedKey(id))||'[]');return Array.isArray(value)?value.filter((item):item is string=>typeof item==='string'):[];}catch{return [];}}
export function useImageJobs(characterId:string,enabled:boolean,onChange:()=>void){
 const [snapshot,setSnapshot]=useState<{characterId:string;jobs:Job[]}>({characterId:'',jobs:[]}),[error,setError]=useState('');const refresh=useRef(onChange);refresh.current=onChange;
 const [pollVersion,setPollVersion]=useState(0);
 const hidden=new Set(dismissed(characterId));
 const jobs=snapshot.characterId===characterId?snapshot.jobs.filter(job=>job.status!=='failed'||!hidden.has(job.id)):[];
 useEffect(()=>{
  if(!enabled||!characterId)return;let alive=true;let running=false;let prior='';
  const poll=async()=>{if(running||document.hidden)return;running=true;try{const r=await fetch('/api/dokyeong/images?characterId='+characterId,{cache:'no-store'});if(!r.ok)return;const next:Job[]=await r.json();const key=JSON.stringify(next);if(alive&&prior!==key){prior=key;setSnapshot({characterId,jobs:next});refresh.current();}}catch{}finally{running=false;}};
  void poll();const timer=setInterval(()=>void poll(),3000);window.addEventListener('focus',poll);return()=>{alive=false;clearInterval(timer);window.removeEventListener('focus',poll);};
 },[characterId,enabled,pollVersion]);
 function dismiss(id:string){try{localStorage.setItem(dismissedKey(characterId),JSON.stringify([...new Set([...dismissed(characterId),id])].slice(-100)));}catch{}setSnapshot(current=>({...current,jobs:current.jobs.filter(j=>j.id!==id)}));setError('');}
 async function retry(id:string){setError('');try{const r=await fetch('/api/dokyeong/images',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'retry',id})});const result=await r.json();if(!r.ok)throw Error(result.error);setPollVersion(version=>version+1);}catch(e){setError((e as Error).message);}}
 return {jobs,error,retry,dismiss};
}
type JobsState=ReturnType<typeof useImageJobs>;

export function ImageFailure({job,state}:{job:Job;state:JobsState}) {
 return <div className={styles.imageFailure} role="status"><span>{job.error || '사진을 만들지 못했어.'}</span>
  {job.attempts<3 && <button type="button" onClick={()=>void state.retry(job.id)}>다시 시도</button>}
  <button type="button" onClick={()=>state.dismiss(job.id)} aria-label="사진 생성 실패 안내 닫기">닫기</button>
 </div>;
}

export function ImageJobTray({state,anchored}:{state:JobsState;anchored:Set<string>}) {
 return <>{state.jobs.filter(job=>job.status!=='complete'&&!anchored.has(job.id)).map(job=>job.status==='failed'
  ? <ImageFailure key={job.id} job={job} state={state}/>
  : <div key={job.id} className={styles.jobCard} role="status">사진을 만들고 있어… 앱을 닫아도 이어서 진행해.</div>)}
  {state.error&&<p role="alert">{state.error}</p>}</>;
}
