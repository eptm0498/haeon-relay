import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as groups from '../lib/dokyeong/group-chat.ts';
import * as album from '../lib/dokyeong/jiwoo-album.ts';
import * as intent from '../lib/dokyeong/photo-intent.ts';
import * as modes from '../lib/dokyeong/character-modes.ts';
const a=modes.STANDALONE_JIWOO_ID,b=modes.SEONGHYEON_ID;
const room={id:'325a93f2-4f2c-45bc-8476-e0e3ef064b79',name:'친구들',participantIds:[a,b],autoEnabled:true,totalLimit:6,perCharacterLimit:3,turnsUsed:0,counts:{},active:true,version:1,epoch:'round',error:'',pendingSpeakerId:null,updatedAt:''};
function compile(path,dependencies,extra={}) {
 const exports={};
 const source=fs.readFileSync(new URL(path,import.meta.url),'utf8');
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {exports,require:name=>{assert.ok(dependencies[name],name);return dependencies[name];},console:{info(){},warn(){}},Intl,Response,...extra});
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
 const claims=[a,b].map((speakerId,i)=>({room:{...room,mode:'voice'},lease:'lease-'+i,epoch:'round',speakerId,messages:[{id:'prior',role:'assistant',speakerId:i?a:b,speakerName:i?'지우':'성현',content:'오늘 저녁 뭐 먹었어?',ts:1}]}));
 const prompts=[],actions=[],samples=[],modelsUsed=[];
 const own={[a]:'PRIVATE-JIWOO-PERSONA',[b]:'PRIVATE-SEONGHYEON-PERSONA'};
 const modules={
  './memory':{serverRpc:async(_,body)=>{actions.push(body);if(body.action==='claim')return claims.shift()||null;return {...room,active:body.data.speakerId===a};}},
  './characters':{readLiveCharacter:async id=>({id,name:id===a?'지우':'성현',prompt:own[id]}),listPublicCharacters:async()=>[{id:a,name:'지우'},{id:b,name:'성현'}]},
  './gemini-json':{geminiJson:async (prompt,_schema,_signal,_image,options)=>{prompts.push(prompt);modelsUsed.push(options.model);return {text:'나는 집에서 먹었어.'};}},
  './model-settings':{liveModelOverrides:async()=>({textModel:'configured-model',voiceModel:'configured-voice-model'})},
  './time-context':{currentTimeContext:()=>''},
  './samples':{relatedSampleContext:async(_,id)=>{samples.push(id);return 'OWN-SAMPLES-'+id;}},
  './character-modes':modes,'./jiwoo-settings':{readJiwooPreferences:async()=>({saved:true})},
  './jiwoo-conversation-rules':{jiwooRule:()=>'-JIWOO-ONLY-RULE-'},'./group-chat':groups,'./call-photos':{readCallPhotos:async()=>[]},'./jiwoo-album':album,'./photo-intent':intent,
 };
 const worker=compile('../lib/dokyeong/group-worker.ts',modules);
 assert.equal((await worker.runGroupWorker(room.id,4)).completed,2);
 assert.ok(prompts[0].includes(own[a]));assert.ok(!prompts[0].includes(own[b]));
 assert.ok(prompts[1].includes(own[b]));assert.ok(!prompts[1].includes(own[a]));
 assert.ok(prompts[0].includes('JIWOO-ONLY-RULE'));assert.ok(!prompts[1].includes('JIWOO-ONLY-RULE'));
 assert.deepEqual(samples,[a,b]);assert.deepEqual(modelsUsed,['configured-voice-model','configured-voice-model']);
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
   './character-modes':modes,'./jiwoo-settings':{},'./jiwoo-conversation-rules':{},'./group-chat':groups,'./call-photos':{readCallPhotos:async()=>[]},'./jiwoo-album':album,'./photo-intent':intent,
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
   '@/lib/dokyeong/memory':{serverRpc:async()=>{calls.push(1);return room;}},'@/lib/dokyeong/group-chat':groups,'@/lib/dokyeong/group-worker':{},'@/lib/dokyeong/group-media':{},
  });
  const response=await route.POST(new Request('https://app.test/api/dokyeong/groups',{method:'POST',body:JSON.stringify({action:'create',data:{...groups.defaultGroupSettings,participantIds:[a]}})}));
  assert.equal(response.status,status);assert.equal(calls.length,0);
 }
});

test('autonomous messages have at most three complete sentences and do not force user-centred topics',()=>{
 const messages=[{role:'assistant',speakerName:'지우',content:'무슨 운동 좋아해?',ts:1}];
 assert.equal(groups.isAutonomousGroupTurn(messages),true);
 assert.equal(groups.isAutonomousGroupTurn([{role:'user'}]),false);
 assert.equal(groups.conciseGroupDialogue('농구 좋아해. 축구도 가끔 해. 너는 뭐 해? 운동 얘기는 계속해도 재밌어.'),'농구 좋아해. 축구도 가끔 해. 너는 뭐 해?');
 assert.throws(()=>groups.conciseGroupDialogue('가'.repeat(350)));
 const prompt=groups.groupConversationPrompt('성현',{...room,mode:'voice'},[{id:a,name:'지우'},{id:b,name:'성현'}],messages);
 assert.ok(prompt.includes('2~3개의 짧고 완결된 문장'));
 assert.ok(prompt.includes('각자의 취미·전공·생활·취향·의견'));
 assert.ok(prompt.includes('실제 입으로 말할 구어체'));
});

test('group media validation rejects unsupported, oversized and malformed image payloads',()=>{
 const image={mimeType:'image/jpeg',dataUrl:'data:image/jpeg;base64,'+'a'.repeat(80)};
 assert.equal(groups.validGroupImage(image),true);
 for(const value of [null,{}, {...image,mimeType:'image/svg+xml'},{...image,dataUrl:'https://outside.example/image.jpg'},{...image,dataUrl:image.dataUrl+'#bad'},{...image,dataUrl:image.dataUrl+'a'.repeat(1850000)}])assert.equal(groups.validGroupImage(value),false);
});

test('group voice serializes each character, deduplicates polls and aborts on interruption',async()=>{
 const {GroupVoiceQueue}=compile('../lib/dokyeong/group-voice-queue.ts',{}, {AbortController});
 const starts=[],ends=[],release=[];let live=0,maxLive=0;
 const queue=new GroupVoiceQueue(async(m,signal)=>{
  starts.push(m.speakerId);live++;maxLive=Math.max(maxLive,live);
  await new Promise(resolve=>{release.push(resolve);signal.addEventListener('abort',resolve,{once:true});});
  live--;ends.push(m.id);
 });
 const history=[{id:'old',role:'assistant',speakerId:a,content:'지난 말'}];
 queue.begin(history);queue.enqueue(history);assert.equal(starts.length,0);
 const messages=[{id:'one',role:'assistant',speakerId:a,content:'농구 좋아해.'},{id:'two',role:'assistant',speakerId:b,content:'나는 걷는 게 좋아.'}];
 queue.enqueue(messages);queue.enqueue(messages);assert.deepEqual(starts,[a]);
 release.shift()();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(starts,[a,b]);assert.equal(maxLive,1);
 queue.cancel();await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(ends,['one','two']);
 queue.enqueue(messages);await new Promise(resolve=>setImmediate(resolve));assert.equal(starts.length,2);
});

test('group image requests can select an own-album photo, or queue a new photo with only group context',async()=>{
 for(const fresh of [false,true]) {
  let claimed=false;const writes=[],photoId='68fd56bd-9769-46ba-bda3-49f515b1e915';
  const modules={
   './memory':{serverRpc:async(_,body)=>{if(body.action==='claim'){if(claimed)return null;claimed=true;return {room,lease:'lease',epoch:'epoch',speakerId:b,messages:[{id:'user',role:'user',speakerName:'도혁',content:fresh?'성현아 새로 셀카 생성해서 보내줘.':'성현아 운동 끝나고 찍은 셀카 보내줘.',ts:1}]};}writes.push(body);return {...room,active:false};}},
   './characters':{readLiveCharacter:async()=>({id:b,name:'성현',prompt:'성현 설정'}),listPublicCharacters:async()=>[{id:a,name:'지우'},{id:b,name:'성현'}]},
   './gemini-json':{geminiJson:async (prompt,schema)=>{if(!schema.properties.kind){assert.ok(prompt.includes('운동 끝 셀카'));return {selection:'1'};}assert.ok(prompt.includes('단체방 사진 기능'));return {text:'오늘 운동 좀 열심히 했어.',kind:fresh?'photo':'album',selection:'1',scene:'체육복을 입고 농구 뒤 셀카'};}},
   './model-settings':{liveModelOverrides:async()=>({})},'./time-context':{currentTimeContext:()=>''},'./samples':{relatedSampleContext:async()=>''},
   './character-modes':modes,'./jiwoo-settings':{},'./jiwoo-conversation-rules':{},'./group-chat':groups,'./call-photos':{readCallPhotos:async()=>[{id:photoId,situation:'운동 끝 셀카',tags:['농구','운동 끝','체육복','셀카','휴식'],useFor:'both'}]},'./jiwoo-album':album,'./photo-intent':intent,
  };
  assert.equal((await compile('../lib/dokyeong/group-worker.ts',modules).runGroupWorker(room.id)).completed,1);
  if(fresh){assert.ok(writes[0].data.photo);assert.equal(writes[0].data.albumPhotoId,undefined);assert.ok(writes[0].data.photo.context.includes('도혁:'));}
  else{assert.equal(writes[0].data.albumPhotoId,photoId);assert.equal(writes[0].data.photo,undefined);}
 }
});

test('group image-only messages are accepted, invalid payloads never reach storage and reset is supported',async()=>{
 const writes=[];
 const route=compile('../app/api/dokyeong/groups/route.ts',{
  'next/server':{after(){}},'@/lib/dokyeong/auth':{authenticated:()=>true,sameOrigin:()=>true,noStore:{},unauthorized:()=>new Response(null,{status:401})},
  '@/lib/dokyeong/memory':{serverRpc:async(_,body)=>{writes.push(body);return {...room,active:false};}},'@/lib/dokyeong/group-chat':groups,'@/lib/dokyeong/group-worker':{},'@/lib/dokyeong/group-media':{},
 });
 const call=data=>route.POST(new Request('https://app.test/api/dokyeong/groups',{method:'POST',body:JSON.stringify(data)}));
 assert.equal((await call({action:'send',roomId:room.id,data:{messageId:a,text:'',image:{mimeType:'image/jpeg',dataUrl:'data:image/jpeg;base64,'+'a'.repeat(80)}}})).status,200);
 assert.equal((await call({action:'send',roomId:room.id,data:{messageId:b,text:'',image:{mimeType:'image/jpeg',dataUrl:'javascript:bad'}}})).status,400);
 assert.equal((await call({action:'reset',roomId:room.id})).status,200);
 assert.equal((await call({action:'mode',roomId:room.id,data:{mode:'bad'}})).status,400);
 assert.deepEqual(writes.map(w=>w.action),['send','reset']);
});

test('group photo jobs use the shared image generator and archive metadata without private-chat memory',async()=>{
 const actions=[],image={mimeType:'image/jpeg',dataUrl:'data:image/jpeg;base64,'+'a'.repeat(80)},tags=['농구','운동 끝','셀카','체육복','휴식'];
 const scene={appearance:'20세 성인 남성, 원래 얼굴과 체형',scene:'체육복을 입은 농구 후 셀카',albumTags:tags,albumSituation:'농구 후 셀카'};
 const worker=compile('../lib/dokyeong/group-media.ts',{
  './memory':{serverRpc:async(_,data)=>{actions.push(data);if(data.action==='claim')return {id:'job',room_id:room.id,character_id:b,lease:'lease',payload:{text:'새 셀카',scene:'농구 후',context:'지우: 운동했어?'}};return {saved:true};}},
  './characters':{readLiveCharacter:async()=>({id:b,name:'성현',prompt:'성현 자신의 설정',avatar_url:null}),readCharacterReferences:async()=>({face:[],body:[]})},
  './image-generation':{generateCharacterPhoto:async input=>{assert.equal(input.characterId,b);assert.equal(input.scene,scene.scene);assert.equal(input.sourceImage,undefined);return {image};},ImageGenerationError:class extends Error{}},
  './gemini-json':{geminiJson:async prompt=>{assert.ok(prompt.includes('지우: 운동했어?'));return scene;}},
  './image-scene':{photoScenePrompt:input=>JSON.stringify(input),photoSceneSchema:{},parsePhotoScene:v=>v},
  './generated-photo-album':{generatedPhotoAlbumPrompt:'',generatedPhotoSceneSchema:{},prepareGeneratedPhotoAlbum:async()=>({situation:scene.albumSituation,tags,image:'base64'})},
  './character-modes':modes,'./group-chat':groups,
 },{AbortSignal});
 assert.equal(await worker.runGroupMediaWorker(room.id),true);
 assert.deepEqual(actions.map(x=>x.action),['claim','complete']);
 assert.equal(actions[1].data.album.tags.length,5);
 assert.equal(actions[1].data.image,image);
});

test('a failed voice line leaves its subtitle and plays the next speaker once',async()=>{
 const {GroupVoiceQueue}=compile('../lib/dokyeong/group-voice-queue.ts',{}, {AbortController});
 const spoken=[],failed=[];
 const queue=new GroupVoiceQueue(async message=>{spoken.push(message.id);if(message.id==='one')throw Error('TTS unavailable');},message=>failed.push(message.id));
 const messages=['one','two'].map(id=>({id,role:'assistant',speakerId:id,content:'목소리'}));
 queue.begin([]);queue.enqueue(messages);queue.enqueue(messages);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(spoken,['one','two']);assert.deepEqual(failed,['one']);
});
