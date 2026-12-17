import {authenticatedWorker,noStore} from '@/lib/dokyeong/auth';
import {runImageJob} from '@/lib/dokyeong/image-jobs';
export const runtime='nodejs';export const maxDuration=300;
export async function POST(request:Request){
 if(!authenticatedWorker(request))return new Response(null,{status:401,headers:noStore});
 try{return Response.json({completed:await runImageJob()});}catch{return new Response(null,{status:503});}
}
