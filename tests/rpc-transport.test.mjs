import test from 'node:test';
import assert from 'node:assert/strict';
import {liveSupabase,rpcTransport,retryAllowed} from '../lib/dokyeong/rpc-transport.ts';

test('LIVE requires both dedicated project settings even if shared settings exist',()=>{
 const origin='https://testtesttesttesttest.supabase.co';
 const key='sb_publishable_Example123-_';
 assert.deepEqual(liveSupabase({LIVE_SUPABASE_URL:origin+'/',LIVE_SUPABASE_KEY:key}),{origin,key});
 for(const env of [
  {},
  {SUPABASE_URL:origin,SUPABASE_ANON_KEY:key},
  {LIVE_SUPABASE_URL:origin},
  {LIVE_SUPABASE_KEY:key},
  {LIVE_SUPABASE_URL:'',LIVE_SUPABASE_KEY:''},
  {LIVE_SUPABASE_URL:origin+'.example.invalid',LIVE_SUPABASE_KEY:key},
  {LIVE_SUPABASE_URL:origin+'/rest/v1/',LIVE_SUPABASE_KEY:key},
  {LIVE_SUPABASE_URL:origin,LIVE_SUPABASE_KEY:'sb_secret_example'},
 ])assert.throws(()=>liveSupabase(env),/Invalid LIVE Supabase/);
});

test('publishable keys use apikey only, and legacy JWTs keep Bearer authentication',async()=>{
 const original=globalThis.fetch;
 try{
  for(const key of ['sb_publishable_example','eyJabc.payload.signature']){
   globalThis.fetch=async(_,options)=>{
    const headers=new Headers(options.headers);
    assert.equal(headers.get('apikey'),key);
    assert.equal(headers.get('authorization'),key.startsWith('eyJ')?'Bearer '+key:null);
    return Response.json({ok:true});
   };
   await rpcTransport('https://example.invalid/',key,'live_sync_history',{},1000);
  }
 }finally{globalThis.fetch=original;}
});

test('only known reads and idempotent appends/enqueues can retry',()=>{
 assert.equal(retryAllowed('live_sync_history',{action:'append'}),true);
 assert.equal(retryAllowed('live_sync_history',{action:'read'}),true);
 assert.equal(retryAllowed('live_reply_work',{action:'enqueue'}),true);
 for(const action of ['claim','deliver','schedule','fail'])assert.equal(retryAllowed('live_reply_work',{action}),false);
 assert.equal(retryAllowed('live_sync_history',{action:'reset'}),false);
 assert.equal(retryAllowed('live_data_work',{action:'save_settings'}),false);
 assert.equal(retryAllowed('unknown_write',{}),false);
});
test('transient read recovers while capability conflicts and mutations are never replayed',async()=>{
 const original=globalThis.fetch;const log=console.error;console.error=()=>{};
 try{
  let calls=0;
  globalThis.fetch=async()=>{calls++;if(calls===1)throw Object.assign(Error('timeout'),{name:'TimeoutError'});return Response.json({ok:true});};
  assert.deepEqual(await rpcTransport('https://example.invalid/','private-key','live_sync_history',{action:'read'},1000),{ok:true});assert.equal(calls,2);
  for(const code of ['40001','PT409']){
   calls=0;globalThis.fetch=async()=>{calls++;return Response.json({code},{status:409});};
   await assert.rejects(rpcTransport('https://example.invalid/','key','live_sync_history',{action:'append'},100),/VERSION_CONFLICT/);assert.equal(calls,1);
  }
  calls=0;globalThis.fetch=async()=>{calls++;throw Object.assign(Error('timeout'),{name:'TimeoutError'});};
  await assert.rejects(rpcTransport('https://example.invalid/','key','live_reply_work',{action:'claim'},100));assert.equal(calls,1);
 }finally{globalThis.fetch=original;console.error=log;}
});
test('the requested RPC timeout is an end-to-end budget, not a forced ten-second wait per attempt',async()=>{
 const original=globalThis.fetch,log=console.error;console.error=()=>{};let calls=0;
 try{
  globalThis.fetch=async(_,options)=>{calls++;return new Promise((_,reject)=>{options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});});};
  const started=Date.now();let guard;
  try{await assert.rejects(Promise.race([rpcTransport('https://example.invalid/','secret','live_server_character',{},40),new Promise((_,reject)=>{guard=setTimeout(()=>reject(Error('budget not enforced')),1000);})]),error=>error.name==='TimeoutError');}
  finally{clearTimeout(guard);}
  assert.equal(calls,1);assert.ok(Date.now()-started<500);
 }finally{globalThis.fetch=original;console.error=log;}
});
