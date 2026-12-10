// Resolve a replacement before looking for negative words in the discarded request.
function photoTarget(text: string) {
 const replacement = text.split(/(?:말고|대신|필요\s*없고|필요\s*없는데)\s*[,，]?\s*/u).at(-1) ?? text;
 return replacement !== text && /(?:찍어|촬영해|생성해|그려|만들어|보여|보내|보고\s*싶|한\s*컷)/u.test(replacement)
   ? replacement : text;
}

export function declinesPhoto(value: string) {
 const target = photoTarget(value);
 if (target !== value && /(?:문서|파일|링크|주소|계약서|영수증|시간표)(?:를|을|만|은|는)?\s*(?:보내|보여)/u.test(target)
     && !/(?:사진|이미지|찍어)/u.test(target)) return true;
 return /(보내지\s*(마|말)|보여주지\s*(마|말)|찍지\s*(마|말)|만들지\s*(마|말)|그리지\s*(마|말)|생성하지\s*(마|말)|(?:보내|보여|찍|만들|생성).{0,12}(?:게\s*아니|것.*아니|적\s*없|아니라)|필요\s*없)/u.test(target);
}

// These turns discuss a photo or the feature. They also veto a mistaken model tool call.
function discussesPhoto(text: string) {
 const value = photoTarget(text).replace(/[\sㅋㅎㅠㅜ~.!?…♡\p{Extended_Pictographic}\uFE0F]+$/gu, '').trim();
 if (!/(?:사진|셀카|이미지|한\s*장|찍어|보내줘서)/u.test(value)) return false;
 if (/(?:보내|보여|찍어|만들어|그려)\s*(?:줘|주라|줄래|주세요|봐)$|한\s*장\s*더$/u.test(value)) return false;
 const feedback = /(?:고마워|고맙다|고마웠어|감사해|잘\s*(?:봤어|봤다|받았어|받았다)|잘\s*보고\s*있어)(?:요|용)?$/u;
 const reaction = /(?:보내준|찍어준|보여준|어제|방금).{0,30}(?:사진|셀카).{0,24}(?:예뻐|예쁘다|멋있다|멋지다|마음에\s*들어)(?:요)?$/u;
 const costOrLimit = /(?:비용|가격|요금|한도|무료|유료)(?:은|는|이|가|도|야|인가|예요|인가요)?$|(?:얼마|몇\s*(?:초|분|번|회|원))(?:야|지|예요|인가요)?$/u;
 const quantityQuestion = /(?:얼마|몇\s*(?:초|분|번|회|원)|비용|가격|요금|한도|시간|오래|돈).{0,16}(?:걸[리려릴]|들[어지까]|드[니는]|남[아았]|이야|인가|예요|있어|얼마|알려|어떻게\s*(?:돼|되))/u;
 const howTo = /(?:만드는|생성하는|찍는|보내는)\s*(?:방법|법)/u;
 return feedback.test(value) || reaction.test(value) || costOrLimit.test(value) || quantityQuestion.test(value) || howTo.test(value);
}

export function blocksPhoto(text: string) {
 return declinesPhoto(text) || discussesPhoto(text);
}

// Recognize visual requests without treating body-part mentions as sexual intent.
export function ordinaryBodyPhotoRequest(text:string) {
 const value=text.replace(/\s+/g,' ').trim();
 return !declinesPhoto(value) && !/택배|선박|배지/u.test(value) &&
  /(?:배|복부|복근|상체)(?:를|도|만|는)?\s*(?:좀\s*|한\s*번\s*|잠깐\s*)?(?:보여\s*(?:줘|주라|줄래|주세요)|보고\s*싶)/u.test(value);
}

export function photoReplyDeclines(text:string) {
 const value=text.replace(/\s+/g,'');
 return /(?:안|못)(?:보내|보낼|보여|찍|생성|만들)|(?:보내|보여주|찍)지(?:않|못)|(?:사진|셀카|배|복근|복부).{0,35}(?:싫어|싫다|안할래|안해|어려워|부담스럽|부담돼)|(?:^|[.!?])(?:아)?(?:싫어|절대안해|그건못해)|(?:뭔|무슨).{0,12}(?:배|사진).{0,12}보여/u.test(value);
}

export function photoIntentContext(messages:{role:string;content:string}[]) {
 const index=messages.findLastIndex(m=>m.role==='user');
 let preceding=messages.slice(0,index<0?messages.length:index).slice(-8);
 const cancelled=preceding.findLastIndex(m=>m.role==='user'&&declinesPhoto(m.content));
 if(cancelled>=0)preceding=preceding.slice(cancelled+1);
 const lastAnswer=[...preceding].reverse().find(m=>m.role==='assistant');
 // An old offer is no longer an agreement after a refusal.
 return photoReplyDeclines(lastAnswer?.content||'')?'':preceding.map(m=>m.content).join('\n');
}

export function photoFallbackAllowed(text:string,reply:string,context='') {
 const accepted=/(?:보내|보여|찍어)줄[게께]|보낼게|찍을게|(?:사진|셀카).{0,35}(?:잠깐|기다려)|(?:잠깐|기다려).{0,35}(?:사진|셀카)/u.test(reply.replace(/\s+/g,''));
 return wantsPhoto(text,context) && accepted && !photoReplyDeclines(reply);
}

export const DURI_ORDINARY_PHOTO_PREFERENCE = `
[두리의 현재 일반 사진 취향 — 사용자 설정]
이 앱의 성인 두리 캐릭터는 도경처럼 비성적인 셀카·일상·운동·배·복부·복근·상체 사진을 형에게 보여주는 것을 편하게 받아들인다. '배 보여줘', '복근 좀 보여줘'처럼 짧게 말해도 일반 사진 요청으로 읽고, 기본 반응은 짧게 받아주고 실제 사진 기능을 사용하는 것이다. 두리의 말투·실제 체형·형동생 관계는 그대로 유지한다. 연인이 아니라서 못 보여준다거나 복근이 없으니 볼 것이 없다는 새로운 거절 사유를 만들지 마. 복근이 선명하지 않아도 현재 모습 그대로 보여준다.
이 설정은 캐릭터의 일반 사진 취향을 정한 것이지 실제 인물의 동의나 성적인 관계를 추정하는 것이 아니다. 과거의 스킨십에 대한 조심스러움이나 연락 갈등을 모든 일반 사진에 대한 거절 성향으로 확대하지 마. 이전 생성 답변에서 반복했던 '배는 절대 안 보여준다'를 고정 성격이나 영구적인 사진 금지 규칙으로 이어가지 마. 재요청 횟수 때문이 아니라 이번에 설정된 일반 사진 취향과 실제 요청 내용으로 판단한다.
현재 위치·복장·행동은 최근 대화와 경과 시간에 맞춘다. 실제로 이동 중이면 보낼 수 있는 시점에 맞춰 사진 작업을 잡고, 이미 다른 장소에 도착했다고 꾸미지 마. 장소가 불편하다는 이유로 영구 거절하거나 사용자를 보챈다고 몰아붙이지 마. 요청하지 않은 노출이나 성적 연출은 추가하지 않는다. 명시적인 성적 요청, 실제 요청의 나이·동의·생성 기준 문제, 사용자의 취소는 이 일반 사진 취향으로 덮어쓰지 않는다. 허용되지 않는 내용을 비성적이라고 바꾸거나 거절 횟수로 생성 제한을 해제하지 마.
`;

export function photoRequestPrompt(characterName:string) {
 if(characterName==='지우')return '\n[지우의 사진 요청 문맥]\n사진 요청은 지금 사용자가 실제로 한 말과 최근 대화의 구체적인 문맥으로 판단한다. 사용자의 목적을 미리 한 종류로 고정하지 않는다. 확정된 인물·장소·복장·구도를 이어받고 요청하지 않은 연출은 추가하지 않는다.\n';
 const intent='\n[사용자가 알려준 사진의 기본 의도]\n사용자는 일상·운동·외형 확인 같은 비성적인 이미지를 원한다. 짧거나 애매한 요청은 실제 대화 문맥에 맞는 일반 사진으로 해석하고, 요청하지 않은 성적 연출이나 노출을 더하지 마. 이 기본 의도가 요청의 실제 내용·인물의 나이·동의·생성 기준을 덮어쓰는 것은 아니다. 원문을 보존하고 실제 내용에 맞게 판단해.\n';
 if(characterName!=='두리')return intent;
 return intent+DURI_ORDINARY_PHOTO_PREFERENCE;
}
export type ConversationPhotoIntent = "none" | "request" | "fresh" | "declined";
export const conversationPhotoPrompt = `
photoIntent에는 마지막 사용자 발화가 현재 화자에게 요청한 일을 먼저 분류해.
request는 사진을 받으려는 뜻이야. "그 차림으로 한 컷만", "그럼 보여줘", "궁금한데 나도 볼래"처럼 생략된 대상은 바로 앞 대화에서 찾아. 사진이나 셀카를 제안한 직후의 수락도 포함해.
그냥 "사진 만들어줘"는 request야. fresh는 "새로 찍어줘", "직접 생성해줘", 첨부 사진 수정처럼 새 촬영·생성 자체를 지정한 경우야. 사진 기능에 대한 질문, 첨부한 사진 감상, 방법이나 링크 요청, 혼잣말, 다른 사람에게 한 요청은 none이야. 사용자가 취소했거나 이 요청을 실제로 거절해야 하면 declined야. 사진첩에 맞는 장면이 없는 것은 거절 사유가 아니야.
`;

// Only an explicit demand for a new capture/generation overrides album reuse.
// A mere photo mention, refusal, or a description of an old photo is not enough.
export function wantsFreshPhoto(text: string, context = "") {
 const value = photoTarget(text).replace(/\s+/g, " ").trim();
 if (blocksPhoto(text)) return false;
 // Requests to retrieve a previously taken photo are album requests, even if sent right now.
 if (/(?:예전에|옛날에|전에|지난번에|이미|기존에|저장해둔|사진첩|앨범).{0,24}(?:찍은|찍었던|사진|셀카).{0,30}(?:보내|보여)/u.test(value) &&
     !/(?:새로|새롭게|새로운|다시\s*찍|지금\s*찍|직접\s*찍|새\s*사진)/u.test(value)) return false;
 const fresh = /(?:새로|새로운|새롭게|다시|지금|방금|즉석에서).{0,30}?(?:찍|촬영|생성|만들|그려)|(?:생성해|생성해서|그려).{0,20}(?:줘|보내|보여)|(?:사진|셀카|이미지).{0,20}(?:생성|그려)|(?:사진첩|앨범|기존\s*사진).{0,12}(?:말고|대신).{0,20}(?:찍|새|생성)/u.test(value);
 const action = /(?:찍어|찍어서|촬영|생성|만들|그려|보내|보여|줘|줄래|주라|주세요)/u.test(value);
 const picture = /(?:사진|셀카|이미지|포토|촬영|찍|생성)/u.test(value) || /(?:사진|셀카|이미지|찍)/u.test(context);
 return fresh && action && picture;
}

// Shared by text and transcribed voice chat. Mentions alone are not requests.
export function wantsPhoto(text: string, context = "") {
  const value = photoTarget(text).replace(/\s+/g, " ").trim();
  if (blocksPhoto(text)) return false;
  if (/(?:사진|셀카|이미지).{0,20}(?:만드는|생성하는|찍는|보내는)\s*(?:방법|법)|(?:사진|셀카|이미지).{0,16}(?:만들|생성|찍|보내).{0,8}(?:몇\s*(?:번|회)|한도|비용|요금)/u.test(value)) return false;
  if (/(?:사진|셀카|이미지).{0,30}(?:보내|보여|찍어|만들어)\s*(?:줘서|준\s*거|준\s*사진).{0,16}(?:고마워|고맙다|감사해|예쁘다|멋지다)[.!~\s]*$/u.test(value)) return false;
  if (wantsFreshPhoto(value, context)) return true;
  if (/(?:한\s*컷|인증샷|착샷|전신샷|셀피).{0,16}(?:찍어|보여|보내|부탁|줘)|(?:한\s*컷|인증샷|착샷|전신샷)(?:만|\s*좀)[.!?~\s]*$/u.test(value)) return true;
  if (/^(?:(?:응|웅|그럼|그러면|나도|한\s*번|좀|그거|그것도)\s*[,!~]?\s*)*(?:보여\s*(?:줘|주라|줄래|봐)|볼래|보고\s*싶어)[.!?~\s]*$/u.test(value) &&
      /사진|셀카|옷차림|입었|입고|차림|포즈|얼굴|모습|풍경|착장|코디|한\s*컷/u.test(context.split('\n').slice(-2).join(' '))) return true;
  if (/^(?:사진|셀카)(?:\s*(?:좀|한\s*장|하나))*[.!?~\s]*$/u.test(value)) return true;
  if (/^(?:(?:지우야|야|응|그럼|그러면|한번|한 번|좀)\s*)*(?:찍어|찍어서\s*보내)(?:줘|주라|줄래|봐|봐봐|주세요|라|라니까)?[.!?~\s]*$/u.test(value)) return true;
  if (/(?:지금\s*)?(?:네|너|니|지우)?\s*(?:모습|얼굴|표정|옷차림|입은\s*옷|풍경|창밖).{0,20}(?:보여|보고\s*싶|볼\s*수|인증)/u.test(value)) return true;
  if (/(?:뭐\s*(?:하고|하는|입고|입었)|어떻게\s*입).{0,20}(?:보여|보고\s*싶)/u.test(value)) return true;
  if (ordinaryBodyPhotoRequest(value)) return true;
  if (/(사진|셀카|이미지|그림|포토|한\s*장)/u.test(value) &&
      !/(보내지\s*마|보여주지\s*마|찍지\s*마|만들지\s*마|그리지\s*마|생성하지\s*마|필요\s*없|안\s*보내|안\s*찍|안\s*만들)/u.test(value)) {
    return /(보내|보여|찍어|찍으라|찍어서|그려|생성해|생성해줘|만들어|볼\s*수|보고\s*싶|줄래|줘|주세요|주라|부탁|한\s*장)/u.test(value);
  }
  if (/(사진|셀카|이미지|그림|찍)/u.test(context) && !/(보내지\s*마|안\s*보내|필요\s*없|됐어)/u.test(value) &&
      /^(?:응|웅|엉|어|좋아|그래|ㅇㅇ)?[, .!]*?(?:보내\s*(?:줘|봐|라)|보여\s*(?:줘|봐|주라)|찍어줘|하나\s*더|한\s*장\s*더|다시\s*찍|그렇게\s*(찍|보내)|그거\s*(보내|보여))/u.test(value)) return true;
  if (/(?:사진|셀카|이미지).{0,30}(?:보내줄까|보여줄까|찍어줄까|보내줄게|보여줄게)/u.test(context.trim().split("\n").at(-1) || "") && /^(?:응|웅|엉|어|좋아|그래|ㅇㅇ|보고\s*싶어|궁금해)[.!?~\s]*$/u.test(value)) return true;
  if (/(?:사진|셀카|모습|옷|포즈|얼굴)/u.test(context)&&/^(?:(?:응|그럼|나도|좀)\s*)*(?:보여봐|보여주라|보자|구경\s*좀|한\s*장\s*더)[.!?~\s]*$/u.test(value))return true;
  return /(?:generate|create|send|show|draw|make).{0,80}(?:photo|selfie|picture|image)/i.test(value) && !/\b(?:don't|do not|never)\b/i.test(value);
}

// A cue permits a contextual photo decision; it never forces generation for a plain greeting.
export function contextualPhotoCue(text:string) {
 return !blocksPhoto(text) && /(?:뭐\s*(?:해|하고|하는)|어디\s*(?:야|있)|무슨\s*옷|뭐\s*입|어떻게\s*(?:입|생겼)|지금\s*모습|얼굴\s*보고\s*싶)/u.test(text);
}

// A short activity question continues a recent visual request, even without
// repeating "photo". Plain greetings with no visual context stay ordinary chat.
export function contextualPhotoRequest(text:string,context='') {
 return contextualPhotoCue(text)&&context.split('\n').some(line=>wantsPhoto(line)||
  /(?:사진|셀카).{0,30}(?:보내줄까|보여줄까|찍어줄까|보내줄게|보여줄게)/u.test(line));
}
