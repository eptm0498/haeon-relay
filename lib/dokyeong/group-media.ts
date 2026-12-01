import {serverRpc} from './memory';
import {readLiveCharacter,readCharacterReferences} from './characters';
import {generateCharacterPhoto,ImageGenerationError} from './image-generation';
import {geminiJson} from './gemini-json';
import {photoScenePrompt,photoSceneSchema,parsePhotoScene,type PhotoScene} from './image-scene';
import {generatedPhotoAlbumPrompt,generatedPhotoSceneSchema,prepareGeneratedPhotoAlbum} from './generated-photo-album';
import {hasPhotoAlbum} from './character-modes';
import {validGroupImage,type GroupImage} from './group-chat';
type GroupPhotoJob={id:string;room_id:string;character_id:string;lease:string;payload:{text:string;scene:string;context:string;sourceMessageId?:string}};
export async function runGroupMediaWorker(roomId?:string) {
  const job=await serverRpc<GroupPhotoJob|null>('live_group_media_work',{action:'claim',target_room:roomId||null});
  if(!job){await serverRpc('live_group_media_work',{action:'archive'}).catch(()=>{});return false;}
  try {
    const [character,references,source]=await Promise.all([
      readLiveCharacter(job.character_id),readCharacterReferences(job.character_id),
      job.payload.sourceMessageId?serverRpc<GroupImage|null>('live_group_work',{action:'media',target_room:job.room_id,data:{messageId:job.payload.sourceMessageId}}):null,
    ]);
    if(!character)throw Error('Missing group photo character');
    const albumEnabled=hasPhotoAlbum(character.id);
    // Group-only context: never read the character's private 1:1 memory for this photo.
    const plan=await geminiJson<PhotoScene & {albumSituation?:unknown;albumTags?:unknown}>(photoScenePrompt({name:character.name,characterPrompt:character.prompt,request:job.payload.text,proposedScene:job.payload.scene,context:job.payload.context,editing:validGroupImage(source)})+(albumEnabled?generatedPhotoAlbumPrompt:''),albumEnabled?generatedPhotoSceneSchema:photoSceneSchema);
    const planned=parsePhotoScene(plan);
    const generated=await generateCharacterPhoto({name:character.name,characterPrompt:planned.appearance,references,avatar:character.avatar_url,characterId:character.id,request:job.payload.text,scene:planned.scene,sourceImage:validGroupImage(source)?source.dataUrl:undefined,signal:AbortSignal.timeout(190000)});
    const album=albumEnabled?await prepareGeneratedPhotoAlbum(plan,planned.scene,generated.image):undefined;
    await serverRpc('live_group_media_work',{action:'complete',target_room:job.room_id,data:{jobId:job.id,lease:job.lease,image:generated.image,...(album?{album}:{})}});
    return true;
  } catch(error) {
    await serverRpc('live_group_media_work',{action:'fail',target_room:job.room_id,data:{jobId:job.id,lease:job.lease,error:error instanceof ImageGenerationError?error.message:'사진을 만들지 못했어. 다시 요청해 줘.'}});
    console.warn('LIVE_GROUP_PHOTO_FAILED',job.id);return false;
  }
}
