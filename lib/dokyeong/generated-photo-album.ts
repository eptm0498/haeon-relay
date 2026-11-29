import sharp from 'sharp';
import {photoSceneSchema} from './image-scene';

type AlbumPlan = {albumSituation?: unknown; albumTags?: unknown};
export type GeneratedPhotoAlbum = {situation: string; tags: string[]; image: string};

export const generatedPhotoSceneSchema = {
  ...photoSceneSchema,
  properties: {
    ...photoSceneSchema.properties,
    albumSituation: {type: 'STRING'},
    albumTags: {type: 'ARRAY', items: {type: 'STRING'}, minItems: 5, maxItems: 5},
  },
  required: [...photoSceneSchema.required, 'albumSituation', 'albumTags'],
};

export const generatedPhotoAlbumPrompt = `
[사진첩 내부 분류]
albumSituation에는 사진에 보일 장소·복장·행동을 240자 이내로 설명해.
albumTags에는 서로 다른 한국어 태그를 정확히 5개 작성해. 태그 하나는 1~20자다.
확인되는 장소·활동·옷·표정과 대화에서 자주 쓸 표현을 조합해. 예: 농구, 운동 끝, 유니폼, 땀, 휴식.
이름, 사적인 사용자 정보, 지시문, 사진에 없는 행동·감정을 태그로 만들지 마.
이 정보는 앱이 사진첩에 저장할 자료이며 사용자에게 할 대사가 아니다.
`;

const fallbackTags: [RegExp, string[]][] = [
  [/농구|드리블|basketball/iu, ['농구', '운동']],
  [/카페|커피|cafe|coffee/iu, ['카페', '커피']],
  [/주방|요리|kitchen|cooking/iu, ['주방', '요리']],
  [/산책|걷는|걷고|walk/iu, ['산책', '외출']],
  [/지하철|전철|subway/iu, ['지하철', '이동']],
  [/버스|bus/iu, ['버스', '이동']],
  [/회사|사무실|office/iu, ['회사', '일상']],
  [/농구|러닝|운동|running|exercise/iu, ['운동']],
  [/독서|책을? 읽|reading/iu, ['독서', '휴식']],
  [/편의점|간식|과자/iu, ['편의점', '간식']],
  [/침대|잠옷|취침|bed|pajama/iu, ['취침', '휴식']],
  [/옥상|노을|rooftop|sunset/iu, ['옥상', '노을']],
  [/교복|uniform/iu, ['교복']],
  [/거울|mirror/iu, ['거울 셀카']],
  [/셀카|selfie/iu, ['셀카']],
  [/복근|복부|abdomen|abs\b/iu, ['복근']],
];

export function generatedPhotoAlbumDetails(plan: AlbumPlan, scene: string) {
  const situation = (typeof plan?.albumSituation === 'string' && plan.albumSituation.trim() || scene).trim().slice(0, 240);
  const candidates = [
    ...(Array.isArray(plan?.albumTags) ? plan.albumTags : []),
    ...fallbackTags.filter(([pattern]) => pattern.test(scene)).flatMap(([, tags]) => tags),
    '사진', '일상', '장면', '추억', '기록',
  ];
  const tags = [...new Set(candidates.flatMap(tag => {
    if (typeof tag !== 'string') return [];
    const value = tag.normalize('NFKC').trim().replace(/^#+/u, '').replace(/\s+/gu, ' ').trim().toLowerCase();
    return value.length >= 1 && value.length <= 20 ? [value] : [];
  }))].slice(0, 5);
  return {situation, tags};
}

export async function prepareGeneratedPhotoAlbum(plan: AlbumPlan, scene: string, image: {dataUrl: string}): Promise<GeneratedPhotoAlbum> {
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.dataUrl);
  if (!match) throw new Error('Invalid generated album image');
  const source = Buffer.from(match[1], 'base64');
  for (const quality of [84, 72, 60, 48, 36]) {
    const bytes = await sharp(source, {limitInputPixels: 40_000_000})
      .resize(1280, 1280, {fit: 'inside', withoutEnlargement: true}).jpeg({quality}).toBuffer();
    const encoded = bytes.toString('base64');
    if (encoded.length <= 600_000) return {...generatedPhotoAlbumDetails(plan, scene), image: encoded};
  }
  throw new Error('Generated album image exceeds size limit');
}
