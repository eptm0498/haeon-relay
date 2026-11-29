import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {randomBytes} from 'node:crypto';
import ts from 'typescript';
import sharp from 'sharp';
import * as characterModes from '../lib/dokyeong/character-modes.ts';
import * as imageScene from '../lib/dokyeong/image-scene.ts';

function compile(path, dependencies, extra = {}) {
  const exports = {};
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  }}).outputText, {exports, require: name => {
    assert.ok(dependencies[name], name);
    return dependencies[name];
  }, Buffer, AbortSignal, console, ...extra});
  return exports;
}
const album = compile('../lib/dokyeong/generated-photo-album.ts', {'sharp': sharp, './image-scene': imageScene});
const plan = {appearance: '성인 남성', scene: '카페에서 커피를 마시는 일상 셀카',
  albumSituation: '카페에서 커피를 마시는 셀카', albumTags: ['카페', '커피', '셀카', '휴식', '얼굴']};
const plain = value => JSON.parse(JSON.stringify(value));
const tinyImage = {dataUrl: 'data:image/jpeg;base64,' + (await sharp({create: {
  width: 32, height: 48, channels: 3, background: '#abc',
}}).jpeg().toBuffer()).toString('base64'), mimeType: 'image/jpeg'};

test('archive classification produces five unique bounded tags even after malformed or duplicate model tags', () => {
  const details = album.generatedPhotoAlbumDetails({albumSituation: ' 설명 ', albumTags: [
    ' #농구 ', '농구', '', 7, 'a'.repeat(21), '운동',
  ]}, '농구장에서 유니폼을 입고 쉬는 일상 사진');
  assert.equal(details.situation, '설명');
  assert.equal(details.tags.length, 5);
  assert.equal(new Set(details.tags).size, 5);
  assert.deepEqual(plain(details.tags.slice(0, 2)), ['농구', '운동']);
  assert.ok(details.tags.every(tag => tag.length > 0 && tag.length <= 20));
  const fallback = album.generatedPhotoAlbumDetails({}, '산책 중 찍은 사진');
  assert.equal(fallback.situation, '산책 중 찍은 사진');
  assert.equal(fallback.tags.length, 5);
});

test('the album copy keeps portrait proportions and fits the actual editor storage contract', async () => {
  const noise = await sharp(randomBytes(2048 * 2560 * 3), {
    raw: {width: 2048, height: 2560, channels: 3},
  }).jpeg({quality: 94}).toBuffer();
  const result = await album.prepareGeneratedPhotoAlbum(plan, plan.scene, {
    dataUrl: 'data:image/jpeg;base64,' + noise.toString('base64'),
  });
  assert.ok(result.image.length <= 600000);
  const metadata = await sharp(Buffer.from(result.image, 'base64')).metadata();
  assert.equal(metadata.format, 'jpeg');
  assert.equal(metadata.height, 1280);
  assert.equal(metadata.width, 1024);
  assert.deepEqual(plain(result.tags), plan.albumTags);
});

async function worker(characterId, {noJob = false, generationFailure = false} = {}) {
  const actions = [], modelCalls = [], generations = [];
  const job = {id: '78a1ef6e-7270-487b-aeb0-b7c683344a35', character_id: characterId,
    lease: 'lease', payload: {text: '카페 셀카 한 장 새로 만들어줘', scene: '카페 셀카'}};
  class ImageGenerationError extends Error {}
  const modules = {
    './memory': {serverRpc: async (_, data) => {
      actions.push(data);
      return data.action === 'claim' ? noJob ? null : job : {};
    }, memoryContext: async () => '', updateMemory: async () => 0},
    './characters': {readLiveCharacter: async () => ({id: characterId, name: characterId === characterModes.SEONGHYEON_ID ? '성현' : '지우', prompt: '성인 대학생', avatar_url: null}),
      readCharacterReferences: async () => ({face: [], body: []})},
    './image-generation': {ImageGenerationError, generateCharacterPhoto: async input => {
      generations.push(input);
      if (generationFailure) throw new ImageGenerationError('생성 실패');
      return {image: tinyImage, model: 'test', referenceCount: 0};
    }},
    './push': {deliverPushJobs: async () => 0}, './time-context': {currentTimeContext: () => ''},
    './gemini-json': {geminiJson: async (prompt, schema) => {modelCalls.push({prompt, schema}); return plan;}},
    './image-scene': imageScene, './character-modes': characterModes, './generated-photo-album': album,
  };
  const code = compile('../lib/dokyeong/image-jobs.ts', modules, {console: {log() {}, warn() {}}});
  const result = await code.runImageJob(job.id);
  return {result, actions, modelCalls, generations};
}

test('Jiwoo and Seonghyeon complete photos with separate five-tag album data and one existing planning call', async () => {
  for (const id of [characterModes.STANDALONE_JIWOO_ID, characterModes.SEONGHYEON_ID]) {
    const result = await worker(id);
    assert.equal(result.result, true);
    assert.equal(result.modelCalls.length, 1);
    assert.equal(result.generations.length, 1);
    assert.ok(result.modelCalls[0].schema.required.includes('albumTags'));
    const completed = result.actions.find(action => action.action === 'complete');
    assert.equal(completed.data.image.dataUrl, tinyImage.dataUrl);
    assert.equal(completed.data.album.tags.length, 5);
    assert.deepEqual(plain(completed.data.album.tags), plan.albumTags);
    assert.equal(completed.data.album.situation, plan.albumSituation);
    assert.deepEqual(Object.keys(completed.data).sort(), ['album', 'image', 'lease']);
    assert.ok(!result.actions.some(action => action.action === 'fail'));
  }
});

test('other characters and failed generations never create an automatic album entry', async () => {
  const other = await worker('another-character');
  assert.equal(other.actions.find(action => action.action === 'complete').data.album, undefined);
  assert.ok(!other.modelCalls[0].schema.required.includes('albumTags'));
  const failed = await worker(characterModes.SEONGHYEON_ID, {generationFailure: true});
  assert.equal(failed.result, false);
  assert.ok(failed.actions.some(action => action.action === 'fail'));
  assert.ok(!failed.actions.some(action => action.action === 'complete'));
});

test('pending archive retries run without generating a second image or calling the model', async () => {
  const result = await worker(characterModes.SEONGHYEON_ID, {noJob: true});
  assert.equal(result.result, false);
  assert.equal(result.actions.at(-1).action, 'archive');
  assert.equal(result.modelCalls.length, 0);
  assert.equal(result.generations.length, 0);
});
