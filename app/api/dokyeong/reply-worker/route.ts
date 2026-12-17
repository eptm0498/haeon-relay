import {runReplyWorker} from '@/lib/dokyeong/reply-jobs';
import {sendMissedCallFollowups} from '@/lib/dokyeong/missed-call-followup';
import {authenticatedWorker,noStore} from '@/lib/dokyeong/auth';
import {runGroupMediaWorker} from '@/lib/dokyeong/group-media';
import {runGroupWorker} from '@/lib/dokyeong/group-worker';
export const runtime='nodejs';export const maxDuration=300;
export async function POST(request:Request){
 if(!authenticatedWorker(request))return new Response(null,{status:401,headers:noStore});
 try{
  const followups=sendMissedCallFollowups().catch(()=>{
   console.warn('LIVE_MISSED_CALL_TEXT_RETRY');
   return 0;
  });
  const [replies,missedCallTexts,groups,groupPhoto]=await Promise.all([runReplyWorker(),followups,runGroupWorker().catch(()=>({completed:0})),runGroupMediaWorker().catch(()=>false)]);
  return Response.json({...replies,missedCallTexts,groupMessages:groups.completed,groupPhoto},{headers:noStore});
 }
 catch{console.warn('LIVE_REPLY_WORKER_FAILED');return Response.json({error:'worker unavailable'},{status:503,headers:noStore});}
}
