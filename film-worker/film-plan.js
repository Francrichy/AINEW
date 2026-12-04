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
    const parts = duration <= 12 ? [duration] : [Math.floor(duration / 2), duration - Math.floor(duration / 2)];
    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const seconds = parts[partIndex];
      if (seconds < 4 || seconds > 12) throw new Error('Scene ' + (sceneIndex + 1) + ' haiwezi kugawanywa katika vipande vinavyokubalika na Agnes.');
      clips.push({ sceneIndex, partIndex, seconds, prompt: partIndex === 0 ? prompt : prompt + ' Continue the exact same moment as a direct continuation of the previous clip. Preserve the same main subject, face, clothing, props, location, lighting, visual style and camera direction. Do not restart the action or introduce new characters; continue the movement naturally and end on a coherent frame.', aspect_ratio: ['9:16', '16:9', '1:1'].includes(scene.aspectRatio) ? scene.aspectRatio : '16:9' });
    }
  }
  if (totalSeconds < 60 || totalSeconds > 1800) throw new Error('Jumla ya muda wa scenes iwe kati ya dakika 1 na 30.');
  return { totalSeconds, totalScenes: scenes.length, clips };
}
