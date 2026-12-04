import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFilmClipPlan } from './film-plan.js';

test('maps 5, 10 and 15 second Director scenes to supported LTX-2.5 durations', () => {
  const plan = buildFilmClipPlan([
    { prompt: 'Scene ya kwanza', duration: 5 },
    { prompt: 'Scene ya pili', duration: 10 },
    { prompt: 'Scene ya tatu', duration: 15 },
    { prompt: 'Scene ya nne', duration: 10 },
    { prompt: 'Scene ya tano', duration: 15 },
    { prompt: 'Scene ya sita', duration: 5 },
  ]);
  assert.equal(plan.totalSeconds, 70);
  assert.equal(plan.totalScenes, 6);
  assert.deepEqual(plan.clips.map(clip => clip.modelSeconds), [6, 10, 10, 6, 10, 6, 10, 6]);
  assert.deepEqual(plan.clips.map(clip => clip.targetSeconds), [5, 10, 10, 5, 10, 5, 10, 5]);
  assert.equal(plan.clips[2].prompt, 'Scene ya tatu');
  assert.match(plan.clips[3].prompt, /Continue directly from the previous clip/);
  assert.match(plan.clips[3].prompt, /same main subject, face, clothing/);
});

test('allows a 30-minute film made from 360 five-second scenes', () => {
  const scenes = Array.from({ length: 360 }, (_, index) => ({ prompt: 'Scene ' + (index + 1), duration: 5 }));
  const plan = buildFilmClipPlan(scenes);
  assert.equal(plan.totalSeconds, 1800);
  assert.equal(plan.totalScenes, 360);
  assert.equal(plan.clips.length, 360);
});

test('allows a 30-minute film made from 120 fifteen-second scenes', () => {
  const scenes = Array.from({ length: 120 }, (_, index) => ({ prompt: 'Scene ' + (index + 1), duration: 15 }));
  const plan = buildFilmClipPlan(scenes);
  assert.equal(plan.totalSeconds, 1800);
  assert.equal(plan.clips.length, 240);
});

test('rejects unsupported scene durations and more than 360 scenes', () => {
  assert.throws(() => buildFilmClipPlan([{ prompt: 'Scene', duration: 4 }, ...Array(11).fill({ prompt: 'Scene', duration: 5 })]));
  assert.throws(() => buildFilmClipPlan([{ prompt: 'Scene', duration: 16 }, ...Array(3).fill({ prompt: 'Scene', duration: 15 })]));
  assert.throws(() => buildFilmClipPlan(Array.from({ length: 361 }, () => ({ prompt: 'Scene', duration: 5 }))));
});
