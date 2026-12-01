import {after,type NextRequest} from 'next/server';
import {authenticated,noStore,sameOrigin,unauthorized} from '@/lib/dokyeong/auth';
import {serverRpc} from '@/lib/dokyeong/memory';
import {groupId,validGroupSettings,validGroupImage,type GroupPage,type GroupRoom} from '@/lib/dokyeong/group-chat';
import {runGroupMediaWorker} from '@/lib/dokyeong/group-media';
import {runGroupWorker} from '@/lib/dokyeong/group-worker';
export const runtime='nodejs';
export const maxDuration=300;
const failure=(message:string,status=400)=>Response.json({error:message},{status,headers:noStore});
export async function GET(request:NextRequest) {
  if(!authenticated(request))return unauthorized();
  const id=request.nextUrl.searchParams.get('roomId'),before=request.nextUrl.searchParams.get('before');
  if(id&&!groupId(id)||before&&(!/^\d+$/.test(before)||!Number.isSafeInteger(Number(before))))return failure('대화방을 확인해 줘.');
  try {
    if(!id)return Response.json(await serverRpc<GroupRoom[]>('live_group_work',{action:'list'}),{headers:noStore});
    const page=await serverRpc<GroupPage|null>('live_group_work',{action:'read',target_room:id,data:{before:before||null}});
    if(!page)return failure('대화방을 찾지 못했어.',404);
    if(!before)after(async()=>{await Promise.allSettled([page.room.active?runGroupWorker(id,2):Promise.resolve(),runGroupMediaWorker(id)]);});
    return Response.json(page,{headers:noStore});
  } catch {return failure('대화방을 불러오지 못했어.',503);}
}
export async function POST(request:NextRequest) {
  if(!authenticated(request))return unauthorized();
  if(!sameOrigin(request))return failure('요청을 확인해 줘.',403);
  try {
    const raw=await request.text();if(raw.length>1_870_000)return failure('내용이 너무 길어.',413);
    const body=JSON.parse(raw),{action,roomId,data={}}=body;
    if(!['create','save','send','pause','start','reset','mode'].includes(action)||action!=='create'&&!groupId(roomId))return failure('대화방을 확인해 줘.');
    if(['create','save'].includes(action)&&!validGroupSettings(data))return failure('방 이름과 참여자, 메시지 제한을 확인해 줘.');
    if(action==='save'&&(!Number.isSafeInteger(data.version)||data.version<1))return failure('설정을 다시 불러와 줘.');
    if(action==='mode'&&!['text','voice'].includes(data.mode))return failure('대화 방식을 확인해 줘.');
    if(action==='send'&&(!groupId(data.messageId)||typeof data.text!=='string'||(!data.text.trim()&&!data.image)||data.text.length>2000||data.image!==undefined&&!validGroupImage(data.image)))return failure('메시지를 확인해 줘.');
    const room=await serverRpc<GroupRoom|null>('live_group_work',{action,target_room:roomId||null,data});
    if(!room)return failure('대화방을 찾지 못했어.',404);
    if(room.active)after(async()=>{await Promise.allSettled([runGroupWorker(room.id,2),runGroupMediaWorker(room.id)]);});
    return Response.json(room,{headers:noStore});
  } catch(error) {
    const conflict=error instanceof Error&&error.message==='VERSION_CONFLICT';
    return failure(conflict?'다른 기기에서 설정이 바뀌었어. 다시 불러와 줘.':'처리하지 못했어. 잠시 뒤 다시 시도해 줘.',conflict?409:503);
  }
}
