import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as groups from '../lib/dokyeong/group-chat.ts';
import * as modes from '../lib/dokyeong/character-modes.ts';
const a=modes.STANDALONE_JIWOO_ID,b=modes.SEONGHYEON_ID;
const room={id:'325a93f2-4f2c-45bc-8476-e0e3ef064b79',name:'친구들',participantIds:[a,b],autoEnabled:true,totalLimit:6,perCharacterLimit:3,turnsUsed:0,counts:{},active:true,version:1,epoch:'round',error:'',pendingSpeakerId:null,updatedAt:''};
function compile(path,dependencies,extra={}) {
 const exports={};
 const source=fs.readFileSync(new URL(path,import.meta.url),'utf8');
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {exports,require:name=>{assert.ok(dependencies[name],name);return dependencies[name];},console:{warn(){}},Response,...extra});
 return exports;
}
test('group settings require multiple distinct characters and bounded silence budgets',()=>{
 assert.ok(groups.validGroupSettings({...groups.defaultGroupSettings,participantIds:[a,b]}));
 for(const override of [{participantIds:[a]},{participantIds:[a,a]},{participantIds:[]},{totalLimit:0},{totalLimit:101},{perCharacterLimit:0},{perCharacterLimit:21},{autoEnabled:'yes'}])
  assert.equal(groups.validGroupSettings({...groups.defaultGroupSettings,participantIds:[a,b],...override}),false);
});
test('one group turn cannot contain another character or the user speaking',()=>{
 assert.equal(groups.groupDialogue('성현: 안녕, 형.', '성현',['지우','성현']),'안녕, 형.');
 assert.equal(groups.groupDialogue('“나도 그렇게 생각해.”','성현',['지우','성현']),'나도 그렇게 생각해.');
 for(const text of ['내 생각은 이래.\n지우: 맞아.','도혁: 좋아.','*고개를 끄덕인다* 안녕.',''])assert.throws(()=>groups.groupDialogue(text,'성현',['지우','성현']));
});
test('each group speaker receives only their own saved persona and rules',async()=>{
 const claims=[a,b].map((speakerId,i)=>({room,lease:'lease-'+i,epoch:'round',speakerId,messages:[{id:'prior',role:'assistant',speakerId:i?a:b,speakerName:i?'지우':'성현',content:'오늘 저녁 뭐 먹었어?',ts:1}]}));
 const prompts=[],actions=[],samples=[];
 const own={[a]:'PRIVATE-JIWOO-PERSONA',[b]:'PRIVATE-SEONGHYEON-PERSONA'};
 const modules={
  './memory':{serverRpc:async(_,body)=>{actions.push(body);if(body.action==='claim')return claims.shift()||null;return {...room,active:body.data.speakerId===a};}},
  './characters':{readLiveCharacter:async id=>({id,name:id===a?'지우':'성현',prompt:own[id]}),listPublicCharacters:async()=>[{id:a,name:'지우'},{id:b,name:'성현'}]},
  './gemini-json':{geminiJson:async prompt=>{prompts.push(prompt);return {text:'나는 집에서 먹었어.'};}},
  './model-settings':{liveModelOverrides:async()=>({textModel:'configured-model'})},
  './time-context':{currentTimeContext:()=>''},
  './samples':{relatedSampleContext:async(_,id)=>{samples.push(id);return 'OWN-SAMPLES-'+id;}},
  './character-modes':modes,'./jiwoo-settings':{readJiwooPreferences:async()=>({saved:true})},
  './jiwoo-conversation-rules':{jiwooRule:()=>'-JIWOO-ONLY-RULE-'},'./group-chat':groups,
 };
 const worker=compile('../lib/dokyeong/group-worker.ts',modules);
 assert.equal((await worker.runGroupWorker(room.id,4)).completed,2);
 assert.ok(prompts[0].includes(own[a]));assert.ok(!prompts[0].includes(own[b]));
 assert.ok(prompts[1].includes(own[b]));assert.ok(!prompts[1].includes(own[a]));
 assert.ok(prompts[0].includes('JIWOO-ONLY-RULE'));assert.ok(!prompts[1].includes('JIWOO-ONLY-RULE'));
 assert.deepEqual(samples,[a,b]);
 assert.ok(prompts.every(p=>p.includes('개인 대화방의 비공개 대화')));
 assert.deepEqual(actions.filter(x=>x.action==='commit').map(x=>x.data.speakerId),[a,b]);
});
test('stale commits stop the worker and failed drafts use retry rather than invented dialogue',async()=>{
 for(const fail of [false,true]) {
  let claimCount=0;const actions=[];
  const modules={
   './memory':{serverRpc:async(_,body)=>{actions.push(body);if(body.action==='claim'){claimCount++;return {room,lease:'old',epoch:'old',speakerId:b,messages:[]};}return null;}},
   './characters':{readLiveCharacter:async()=>({id:b,name:'성현',prompt:'PERSONA'}),listPublicCharacters:async()=>[{id:a,name:'지우'},{id:b,name:'성현'}]},
   './gemini-json':{geminiJson:async()=>{if(fail)throw Error('provider unavailable');return {text:'안녕.'};}},
   './model-settings':{liveModelOverrides:async()=>({})},'./time-context':{currentTimeContext:()=>''},'./samples':{relatedSampleContext:async()=>''},
   './character-modes':modes,'./jiwoo-settings':{},'./jiwoo-conversation-rules':{},'./group-chat':groups,
  };
  const worker=compile('../lib/dokyeong/group-worker.ts',modules);
  assert.equal((await worker.runGroupWorker(room.id,4)).completed,0);
  assert.equal(claimCount,1);
  assert.equal(actions.at(-1).action,fail?'fail':'commit');
 }
});
test('group routes enforce authentication, origin, group membership and input limits before writes',async()=>{
 for(const [authenticated,sameOrigin,status] of [[false,true,401],[true,false,403],[true,true,400]]) {
  const calls=[];
  const route=compile('../app/api/dokyeong/groups/route.ts',{
   'next/server':{after(){}},'@/lib/dokyeong/auth':{authenticated:()=>authenticated,sameOrigin:()=>sameOrigin,noStore:{},unauthorized:()=>new Response(null,{status:401})},
   '@/lib/dokyeong/memory':{serverRpc:async()=>{calls.push(1);return room;}},'@/lib/dokyeong/group-chat':groups,'@/lib/dokyeong/group-worker':{},
  });
  const response=await route.POST(new Request('https://app.test/api/dokyeong/groups',{method:'POST',body:JSON.stringify({action:'create',data:{...groups.defaultGroupSettings,participantIds:[a]}})}));
  assert.equal(response.status,status);assert.equal(calls.length,0);
 }
});
