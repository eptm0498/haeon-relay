import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
function compile(path,modules,extra={}){
 const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(new URL(path,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
 {exports,require:name=>{assert.ok(modules[name],name);return modules[name];},process:{env:{GEMINI_API_KEY:'private-test-key',CHARACTER_HISTORY_KEY:'private-history-capability'}},AbortSignal,Response,setTimeout,clearTimeout,console:{info(){},warn(){}},...extra});return exports;
}
const config={'./config':{liveConfig:{gemini:{responseModel:'selected-default',fallbackModel:'fallback'}}}};
const success=()=>Response.json({candidates:[{content:{parts:[{text:'{"text":"반가워."}'}]}}]});
test('Helium requests retain structured replies and omit sampling parameters',async()=>{
 const requests=[];
 const api=compile('../lib/dokyeong/gemini-json.ts',config,{fetch:async(url,options)=>{
  requests.push({url,body:JSON.parse(options.body)});return success();
 }});
 const schema={type:'OBJECT',properties:{text:{type:'STRING'}}};
 for(const model of ['gemini-helium','gemini-3.8-flash']){
  await api.geminiJson('hello',schema,undefined,undefined,{model,temperature:0.85});
 }
 assert.match(requests[0].url,/\/gemini-helium:generateContent$/);
 const generation=requests[0].body.generationConfig;
 assert.equal(Object.hasOwn(generation,'temperature'),false);
 assert.equal(generation.thinkingConfig.thinkingLevel,'low');
 assert.deepEqual(generation.responseSchema,schema);
 assert.equal(requests[1].body.generationConfig.temperature,0.85);
});
test('a transient provider error retries in the same lease with the same selected model and one overall deadline',async()=>{
 const requests=[];
 const api=compile('../lib/dokyeong/gemini-json.ts',config,{fetch:async(url,options)=>{requests.push({url,options});return requests.length===1?new Response(null,{status:503,headers:{'retry-after':'0'}}):success();}});
 assert.equal((await api.geminiJson('private prompt',{type:'OBJECT'},undefined,undefined,{model:'selected-by-user'})).text,'반가워.');
 assert.equal(requests.length,2);assert.equal(requests[0].url,requests[1].url);assert.ok(requests[0].url.includes('selected-by-user'));
 assert.equal(requests[0].options.signal,requests[1].options.signal);
});
test('rate-limit backoff is preserved; permanent failures and malformed successes are never blindly retried',async()=>{
 for(const [status,retryAfter,invalid] of [[429,'60',false],[400,null,false],[200,null,true]]){
  let calls=0;const api=compile('../lib/dokyeong/gemini-json.ts',config,{fetch:async()=>{calls++;return invalid?Response.json({candidates:[{content:{parts:[{text:'invalid JSON'}]}}]}):new Response(null,{status,headers:retryAfter?{'retry-after':retryAfter}:{}});}});
  await assert.rejects(api.geminiJson('private prompt',{}),error=>invalid?error.name==='SyntaxError':error.status===status&&(status!==429||error.retryAfterSeconds===60));
  assert.equal(calls,1);
 }
});
test('history polling wakes due retry work even when there are no completed messages to deliver',async()=>{
 const tasks=[],workers=[];
 const api=compile('../app/api/dokyeong/history/route.ts',{
  'node:crypto':{createHash:()=>({update(){return this;},digest:()=> 'etag'})},'next/server':{after:callback=>tasks.push(callback)},
  '@/lib/dokyeong/auth':{authenticated:()=>true,noStore:{},sameOrigin:()=>true,unauthorized:()=>new Response(null,{status:401})},
  '@/lib/dokyeong/settings':{rpc:async(name)=>name==='live_data_work'?[]:[]},
  '@/lib/dokyeong/reply-jobs':{deliverReplies:async()=>({count:0,photos:[],characters:[],pendingId:'due-job'}),runReplyWorker:async id=>workers.push(id)},
  '@/lib/dokyeong/push':{deliverPushJobs:async()=>0},'@/lib/dokyeong/image-jobs':{},'@/lib/dokyeong/character-modes':{},'@/lib/dokyeong/incoming-call-intent':{},'@/lib/dokyeong/reply-timing':{},'@/lib/dokyeong/memory':{},
 });
 const response=await api.GET({headers:new Headers()});assert.equal(response.status,200);assert.equal(workers.length,0);
 for(const task of tasks)await task();assert.deepEqual(workers,['due-job']);
});
