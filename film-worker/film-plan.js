export function buildFilmClipPlan(scenes) {
  if (!Array.isArray(scenes) || scenes.length < 1 || scenes.length > 360) throw new Error('Filamu inahitaji scenes 1 hadi 360.');
  const clips = [];
  let totalSeconds = 0;
  for (let sceneIndex = 0; sceneIndex < scenes.length; sceneIndex++) {
    const scene = scenes[sceneIndex] || {};
    const duration = Number(scene.duration);
    const prompt = String(scene.prompt || '').trim();
    if (!prompt || ![5, 10, 15].includes(duration)) throw new Error('Scene ' + (sceneIndex + 1) + ' ina maelezo au muda usioruhusiwa.');
    totalSeconds += duration;
    const parts = duration === 5
      ? [{ modelSeconds: 6, targetSeconds: 5 }]
      : duration === 10
        ? [{ modelSeconds: 10, targetSeconds: 10 }]
        : [{ modelSeconds: 10, targetSeconds: 10 }, { modelSeconds: 6, targetSeconds: 5 }];
    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const part = parts[partIndex];
      const continuation = partIndex > 0
        ? ' Continue directly from the previous clip with matching camera direction, same main subject, face, clothing, lighting, environment and action; do not restart the scene.'
        : '';
      clips.push({
        sceneIndex,
        partIndex,
        modelSeconds: part.modelSeconds,
        targetSeconds: part.targetSeconds,
        prompt: (prompt + continuation).slice(0, 4000),
        aspect_ratio: ['9:16', '16:9', '1:1'].includes(scene.aspectRatio) ? scene.aspectRatio : '16:9'
      });
    }
  }
  if (totalSeconds < 60 || totalSeconds > 1800) throw new Error('Jumla ya muda wa scenes iwe kati ya dakika 1 na 30.');
  return { totalSeconds, totalScenes: scenes.length, clips };
}
