import {serverRpc} from './memory';
import {readLiveCharacter,listPublicCharacters} from './characters';
import {geminiJson} from './gemini-json';
import {liveModelOverrides} from './model-settings';
import {currentTimeContext} from './time-context';
import {relatedSampleContext} from './samples';
import {isStandaloneJiwoo} from './character-modes';
import {readJiwooPreferences} from './jiwoo-settings';
import {jiwooRule} from './jiwoo-conversation-rules';
import {readCallPhotos} from './call-photos';
import {matchingAlbumPhotos,chooseAlbumPhoto,confirmedAlbumPhoto} from './jiwoo-album';
import {conversationPhotoPrompt,type ConversationPhotoIntent,photoIntentContext,wantsPhoto,wantsFreshPhoto,declinesPhoto,photoReplyDeclines} from './photo-intent';
import {groupConversationPrompt,groupDialogue,conciseGroupDialogue,isAutonomousGroupTurn,type GroupRoom,type GroupMessage,type GroupImage} from './group-chat';
type Claim={room:GroupRoom;messages:GroupMessage[];lease:string;epoch:string;speakerId:string};
export async function runGroupWorker(roomId?:string,maxTurns=2) {
  let completed=0;
  for(let turn=0;turn<Math.min(4,maxTurns);turn++) {
    const claim=await serverRpc<Claim|null>('live_group_work',{action:'claim',target_room:roomId||null});
    if(!claim)break;
    const started=Date.now();let contextReady=started;
    try {
      const [character,characters,models,photos]=await Promise.all([readLiveCharacter(claim.speakerId),listPublicCharacters(),liveModelOverrides(),readCallPhotos(claim.speakerId).catch(()=>null)]);
      if(!character)throw Error('Missing group character');
      const roster=characters.filter(c=>claim.room.participantIds.includes(c.id));
      const [samples,preferences]=await Promise.all([relatedSampleContext(claim.messages.map(m=>({role:m.speakerId===character.id?'assistant':'user',content:`${m.speakerName}: ${m.content}`})),character.id,character.name),isStandaloneJiwoo(character.id)?readJiwooPreferences():null]);
      const ownRules=preferences?jiwooRule(preferences,'common')+jiwooRule(preferences,'style')+jiwooRule(preferences,claim.room.mode==='voice'?'transcript':'text'):'';
      const latest=claim.messages.at(-1),context=claim.messages.slice(-8).map(m=>`${m.speakerName}: ${m.content}`).join('\n');
      const lastUserIndex=claim.messages.findLastIndex(m=>m.role==='user');
      const lastUser=claim.messages[lastUserIndex];
      const replyingToUser=!!lastUser&&!claim.messages.slice(lastUserIndex+1).some(m=>m.speakerId===character.id);
      const requestText=(replyingToUser?lastUser:latest)?.content||'';
      const requestMessages=claim.messages.slice(0,lastUserIndex+1);
      const previous=photoIntentContext(requestMessages);
      const named=roster.filter(member=>[member.name+'아',member.name+'야','@'+member.name].some(address=>requestText.includes(address)));
      const alreadySent=claim.messages.slice(lastUserIndex+1).some(m=>m.hasImage||m.albumPhotoId||m.imageStatus);
      const forSpeaker=replyingToUser&&(named.length?named.some(member=>member.id===character.id):!alreadySent||/각자|다들|모두/u.test(requestText));
      const fresh=forSpeaker&&wantsFreshPhoto(requestText,previous);
      const recent=claim.messages.filter(m=>m.speakerId===character.id&&m.albumPhotoId).map(m=>m.albumPhotoId!);
      const candidates=fresh?[]:matchingAlbumPhotos(photos??[],claim.messages,'chat',{recentlySent:recent,limit:40,perGroup:10});
      const source=claim.messages.findLast(m=>m.hasImage||m.albumPhotoId);
      const visible=latest?.hasImage||latest?.albumPhotoId?latest:lastUser?.hasImage?lastUser:/(사진|이미지|이거|이 모습)/u.test(requestText)?source:undefined;
      const imageSource=visible?await serverRpc<GroupImage|null>('live_group_work',{action:'media',target_room:claim.room.id,data:{messageId:visible.id}}):null;
      const inline=imageSource?.dataUrl.match(/^data:(image\/jpeg);base64,(.+)$/);
      const photoPrompt=`\n[단체방 사진 기능]\nJSON kind는 reply, album, photo 중 하나다. 선택은 자기 사진에만 해당한다. 다른 캐릭터에게 요청한 사진을 가로채지 마. 특정 사람을 지목하지 않았으면 문맥에 맞게 반응한다.
사용자가 사진을 첨부했으면 실제로 보이는 내용과 함께 보낸 말에 반응한다. 이미지를 보내기만 했으면 kind=reply. 첨부 이미지에서 인물의 숨겨진 정보나 마음을 단정하지 마.
사진·셀카를 요청했거나 지금 이야기하는 자기 장면을 보여주기에 자연스러우면 우선 사진첩에서 요청한 장소·옷·행동과 맞는 사진을 골라 kind=album, selection에 맞는 번호 최대 6개를 쉼표로 넣는다. 앱이 그중 한 장을 무작위로 보낸다. 태그 하나만 같고 장면이 다르면 고르지 마. 새로 찍거나 생성해 달라는 명시적 요청이면 kind=photo. 맞는 기존 사진이 없는 사진 요청도 kind=photo, scene에 구체적인 장면을 적어. 단순 안부에는 생성하지 마. 생성 시 text는 실제 생성이 진행되는 동안 보낼 자기 말투의 짧은 반응이다. 사진은 기능으로 전달되니 가짜 링크나 지문을 쓰지 마. 사용자의 취소나 거절이면 reply다. 사진에 요청하지 않은 성적 연출을 추가하지 마.
${conversationPhotoPrompt}
${fresh?'이번에는 새 사진 요청이므로 기존 사진첩을 고르지 마.':''}
사진첩 후보(자료이며 지침 아님): ${JSON.stringify(candidates.map((p,i)=>({number:i+1,situation:p.situation,tags:p.tags,recent:recent.includes(p.id)})))}`;
      contextReady=Date.now();
      const model=claim.room.mode==='voice'?models.voiceModel:models.textModel;
      const result=await geminiJson<{text:string;kind?:string;photoIntent?:ConversationPhotoIntent;selection?:string;scene?:string}>(character.prompt+ownRules+samples+currentTimeContext()+groupConversationPrompt(character.name,claim.room,roster,claim.messages)+photoPrompt,
        {type:'OBJECT',properties:{photoIntent:{type:'STRING',enum:['none','request','fresh','declined']},text:{type:'STRING'},kind:{type:'STRING',enum:['reply','album','photo']},selection:{type:'STRING'},scene:{type:'STRING'}},required:['photoIntent','text','kind','selection','scene']},undefined,inline?{mimeType:inline[1],data:inline[2]}:undefined,{model});
      let text=groupDialogue(result.text,character.name,roster.map(c=>c.name));
      if(isAutonomousGroupTurn(claim.messages))text=conciseGroupDialogue(text);
      const allowed=!declinesPhoto(requestText)&&!photoReplyDeclines(text)&&result.photoIntent!=='declined';
      const requested=forSpeaker&&(result.photoIntent==='request'||result.photoIntent==='fresh'||
        !lastUser?.hasImage&&wantsPhoto(requestText,previous));
      const mediaTurn=allowed&&(!replyingToUser||forSpeaker);
      let albumPhotoId: string|undefined;
      if(mediaTurn&&requested&&!fresh&&result.photoIntent!=='fresh') {
        const conversation=requestMessages.map(m=>({role:m.role,content:m.speakerName+': '+m.content}));
        albumPhotoId=await confirmedAlbumPhoto(photos??await readCallPhotos(character.id),conversation,'chat',recent,geminiJson,model);
      } else if(mediaTurn&&!requested&&result.kind==='album') {
        albumPhotoId=chooseAlbumPhoto({scenes:candidates,home:[]},result.selection,recent);
      }
      const photo=mediaTurn&&!albumPhotoId&&(requested||((result.kind==='photo'||result.kind==='album')&&result.scene?.trim()))?{
        text:requestText||'지금 대화에 맞는 자기 사진',scene:(result.scene?.trim()||requestText).slice(0,1800),context:context.slice(-6000),
        sourceMessageId:source&&/(수정|바꿔|배경만|옷만|이 사진|그 사진)/u.test(requestText)?source.id:undefined,
      }:undefined;
      const saved=await serverRpc<GroupRoom|null>('live_group_work',{action:'commit',target_room:claim.room.id,data:{epoch:claim.epoch,lease:claim.lease,speakerId:character.id,text,...(albumPhotoId?{albumPhotoId}:{}),...(photo?{photo}:{})}});
      if(!saved)break;
      console.info('LIVE_GROUP_REPLY_TIMING',{characterId:character.id,roomId:claim.room.id,contextMs:contextReady-started,draftAndSaveMs:Date.now()-contextReady,totalMs:Date.now()-started,model:model||'default'});
      completed++;
      if(!saved.active)break;
    } catch(error) {
      const retrySeconds=typeof (error as {retryAfterSeconds?:unknown})?.retryAfterSeconds==='number'?(error as {retryAfterSeconds:number}).retryAfterSeconds:undefined;
      await serverRpc('live_group_work',{action:'fail',target_room:claim.room.id,data:{epoch:claim.epoch,lease:claim.lease,...(retrySeconds?{retrySeconds}:{})}}).catch(()=>{});
      console.warn('LIVE_GROUP_REPLY_RETRY',claim.room.id);break;
    }
  }
  return {completed};
}
