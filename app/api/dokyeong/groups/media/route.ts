import type {NextRequest} from 'next/server';
import {authenticated,noStore,unauthorized} from '@/lib/dokyeong/auth';
import {serverRpc} from '@/lib/dokyeong/memory';
import {groupId,validGroupImage,type GroupImage} from '@/lib/dokyeong/group-chat';
export const runtime='nodejs';
export async function GET(request:NextRequest) {
 if(!authenticated(request))return unauthorized();
 const roomId=request.nextUrl.searchParams.get('roomId'),messageId=request.nextUrl.searchParams.get('messageId');
 if(!groupId(roomId)||!groupId(messageId))return new Response(null,{status:400,headers:noStore});
 try {
  const image=await serverRpc<GroupImage|null>('live_group_work',{action:'media',target_room:roomId,data:{messageId}});
  if(!validGroupImage(image))return new Response(null,{status:404,headers:noStore});
  return new Response(new Uint8Array(Buffer.from(image.dataUrl.split(',')[1],'base64')),{headers:{...noStore,'Content-Type':'image/jpeg','X-Content-Type-Options':'nosniff'}});
 }catch{return new Response(null,{status:503,headers:noStore});}
}
