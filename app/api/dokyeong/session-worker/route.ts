import {runMessageSessionWorker} from '@/lib/dokyeong/message-session-worker';
import {authenticatedWorker,noStore} from '@/lib/dokyeong/auth';
export const runtime='nodejs';
export const maxDuration=180;
export async function POST(request:Request) {
 if(!authenticatedWorker(request))return new Response(null,{status:401,headers:noStore});
 try{return Response.json(await runMessageSessionWorker(),{headers:noStore});}
 catch{console.warn('LIVE_MESSAGE_SESSION_WORKER_FAILED');return Response.json({error:'worker unavailable'},{status:503,headers:noStore});}
}
