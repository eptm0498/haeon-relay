import {liveConfig} from './config';
export class GeminiJsonError extends Error {
 constructor(public readonly status:number,public readonly retryAfterSeconds?:number){super(`Gemini JSON ${status}`);this.name='GeminiJsonError';}
}
export async function geminiJson<T>(prompt:string,schema:object,signal?:AbortSignal,image?:{mimeType:string;data:string},options?:{temperature?:number;model?:string|null}):Promise<T> {
 const key=process.env.GEMINI_API_KEY;if(!key)throw new Error('Gemini not configured');
 const started=Date.now(),deadline=started+55000;
 const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(55000)]):AbortSignal.timeout(55000);
 let model=options?.model??liveConfig.gemini.responseModel,attempts=0,status:number|undefined;
 const call=async(selected:string)=>{
  attempts++;
  return fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(selected)}:generateContent`,{
   method:'POST',headers:{'x-goog-api-key':key,'Content-Type':'application/json'},
   body:JSON.stringify({
    contents:[{role:'user',parts:[{text:prompt},...(image?[{inlineData:image}]:[])]}],
    generationConfig:{
     responseMimeType:'application/json',responseSchema:schema,maxOutputTokens:6000,
     temperature:selected==='gemini-helium'?undefined:(options?.temperature??0.6),
     thinkingConfig:{thinkingLevel:'low'},
    },
   }),
   signal:requestSignal,cache:'no-store'
  });
 };
 try {
  let response=await call(model);
  if(!options?.model&&[403,404].includes(response.status)&&liveConfig.gemini.fallbackModel!==model){
   await response.body?.cancel();model=liveConfig.gemini.fallbackModel;response=await call(model);
  }
  const retryHeader=response.headers.get('retry-after');
  const retryAfter=retryHeader?(/^\d+(?:\.\d+)?$/.test(retryHeader)?Number(retryHeader):Math.max(0,(Date.parse(retryHeader)-Date.now())/1000)):undefined;
  const retryDelay=Math.max(350,(retryAfter??.5)*1000);
  // Retry a brief explicit provider outage in this lease; never replay a successful generation.
  if([429,502,503,504].includes(response.status)&&retryDelay<=2000&&deadline-Date.now()>retryDelay+3000&&!requestSignal.aborted){
   await response.body?.cancel();
   await new Promise<void>((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);reject(requestSignal.reason);};
    const timer=setTimeout(()=>{requestSignal.removeEventListener('abort',abort);resolve();},retryDelay);
    requestSignal.addEventListener('abort',abort,{once:true});if(requestSignal.aborted)abort();
   });
   response=await call(model);
  }
  status=response.status;
  if(!response.ok){
   const header=response.headers.get('retry-after');
   const seconds=header?(/^\d+(?:\.\d+)?$/.test(header)?Number(header):Math.max(0,(Date.parse(header)-Date.now())/1000)):undefined;
   await response.body?.cancel();throw new GeminiJsonError(response.status,Number.isFinite(seconds)?Math.min(300,Math.ceil(seconds!)):response.status===429?30:undefined);
  }
  const result=await response.json();const text=(result.candidates?.[0]?.content?.parts||[]).filter((p:{thought?:boolean})=>!p.thought).map((p:{text?:string})=>p.text||'').join('');
  const parsed=JSON.parse(text) as T;
  console.info('LIVE_GEMINI_JSON_TIMING',{model,elapsedMs:Date.now()-started,attempts,promptChars:prompt.length,outputChars:text.length,promptTokens:result.usageMetadata?.promptTokenCount,thoughtTokens:result.usageMetadata?.thoughtsTokenCount});
  return parsed;
 }catch(error){
  console.warn('LIVE_GEMINI_JSON_FAILED',{model,status,elapsedMs:Date.now()-started,attempts,reason:error instanceof Error?error.name:'unknown'});throw error;
 }
}
