import {serverRpc} from './memory';
import {readLiveCharacter,listPublicCharacters} from './characters';
import {geminiJson} from './gemini-json';
import {liveModelOverrides} from './model-settings';
import {currentTimeContext} from './time-context';
import {relatedSampleContext} from './samples';
import {isStandaloneJiwoo} from './character-modes';
import {readJiwooPreferences} from './jiwoo-settings';
import {jiwooRule} from './jiwoo-conversation-rules';
import {groupConversationPrompt,groupDialogue,type GroupRoom,type GroupMessage} from './group-chat';
type Claim={room:GroupRoom;messages:GroupMessage[];lease:string;epoch:string;speakerId:string};
export async function runGroupWorker(roomId?:string,maxTurns=2) {
  let completed=0;
  for(let turn=0;turn<Math.min(4,maxTurns);turn++) {
    const claim=await serverRpc<Claim|null>('live_group_work',{action:'claim',target_room:roomId||null});
    if(!claim)break;
    try {
      const [character,characters,models]=await Promise.all([readLiveCharacter(claim.speakerId),listPublicCharacters(),liveModelOverrides()]);
      if(!character)throw Error('Missing group character');
      const roster=characters.filter(c=>claim.room.participantIds.includes(c.id));
      const samples=await relatedSampleContext(claim.messages.map(m=>({role:m.speakerId===character.id?'assistant':'user',content:`${m.speakerName}: ${m.content}`})),character.id,character.name);
      const preferences=isStandaloneJiwoo(character.id)?await readJiwooPreferences():null;
      const ownRules=preferences?jiwooRule(preferences,'common')+jiwooRule(preferences,'style')+jiwooRule(preferences,'text'):'';
      const result=await geminiJson<{text:string}>(character.prompt+ownRules+samples+currentTimeContext()+groupConversationPrompt(character.name,claim.room,roster,claim.messages),
        {type:'OBJECT',properties:{text:{type:'STRING'}},required:['text']},undefined,undefined,{model:models.textModel});
      const text=groupDialogue(result.text,character.name,roster.map(c=>c.name));
      const saved=await serverRpc<GroupRoom|null>('live_group_work',{action:'commit',target_room:claim.room.id,data:{epoch:claim.epoch,lease:claim.lease,speakerId:character.id,text}});
      if(!saved)break;
      completed++;
      if(!saved.active)break;
    } catch {
      await serverRpc('live_group_work',{action:'fail',target_room:claim.room.id,data:{epoch:claim.epoch,lease:claim.lease}}).catch(()=>{});
      console.warn('LIVE_GROUP_REPLY_RETRY',claim.room.id);
      break;
    }
  }
  return {completed};
}
