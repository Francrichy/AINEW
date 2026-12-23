// Central capability registry for Mlimani's multi-provider AI platform.
// This reports configuration and integration readiness only; it never exposes secrets.
const providerDefinitions = [
  { id: 'liveavatar', name: 'LiveAvatar', services: ['live_avatar', 'live_call', 'avatar_library'], key: 'LIVEAVATAR_API_KEY', integration: 'active', description: 'Live avatars, real-time calls and avatar catalog.' },
  { id: 'pollinations', name: 'Pollinations', services: ['image_generation'], key: 'POLLINATIONS_API_KEY', integration: 'active', description: 'Image generation only; no longer used for video generation.' },
  { id: 'pika', name: 'Pika H3 Flex', services: ['video_generation'], key: 'PIKA_API_KEY', serviceRequiredEnv: { video_generation: ['PIKA_CUSTOMER_ENABLED','R2_BUCKET','R2_ENDPOINT','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY'] }, integration: 'active', description: 'Pika H3 Flex hosted video generation; internal five-second Labs tests are separate from customer Wallet billing.' },
  { id: 'ltx25', name: 'LTX-2.5 · RunPod', services: ['video_generation'], key: 'RUNPOD_API_KEY', serviceRequiredEnv: { video_generation: ['RUNPOD_LTX25_ENDPOINT_ID','LTX25_CUSTOMER_ENABLED','R2_BUCKET','R2_ENDPOINT','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY'] }, integration: 'active', description: 'Mlimani primary video engine. RunPod endpoint and private R2 storage must be configured; customer generation remains disabled until explicitly enabled.' },
  { id: 'openrouter-chat', name: 'OpenRouter', services: ['chat', 'text_generation'], key: 'OPENROUTER_API_KEY', integration: 'active', description: 'Text and chat model routing.' },
  { id: 'elevenlabs', name: 'ElevenLabs', services: ['music_generation'], key: 'ELEVENLABS_API_KEY', integration: 'active', description: 'Music generation adapter is available in Mlimani Studio.' },
  { id: 'acestep', name: 'ACE-Step Music', services: ['music_generation'], key: 'GOOGLE_SERVICE_ACCOUNT_JSON', serviceRequiredEnv: { music_generation: ['ACESTEP_API_URL','ACESTEP_CUSTOMER_ENABLED'] }, integration: 'active', description: 'Mlimani Music generation through the isolated ACE-Step service.' },
  { id: 'cartesia', name: 'Cartesia', services: ['voice_generation'], key: 'CARTESIA_API_KEY', integration: 'active', description: 'Text-to-speech adapter is available; a valid voice ID and approved price are required.' },
  { id: 'deepgram', name: 'Deepgram', services: ['speech_to_text', 'speech_recognition'], key: 'DEEPGRAM_API_KEY', integration: 'active', description: 'Pre-recorded audio transcription adapter is available; language support must be verified per account/model.' },
  { id: 'replicate', name: 'Replicate', services: ['animation'], key: 'REPLICATE_API_TOKEN', integration: 'planned', description: 'Animation adapter code is staged but its routes are not registered in the current server release.' },
  { id: 'stability', name: 'Stability AI', services: ['image_generation', 'image_editing'], key: 'STABILITY_API_KEY', integration: 'active', description: 'Stable Image Core generation adapter is available; an approved per-image price is required.' }
];

const serviceDefinitions = [
  { id: 'live_call', name: 'Live Call', description: 'Real-time avatar conversations' },
  { id: 'avatar_library', name: 'Avatar Library', description: 'Browse and select AI presenters for Live Talk' },
  { id: 'voice_generation', name: 'Voice Studio', description: 'Create spoken audio and voiceovers' },
  { id: 'music_generation', name: 'Music Studio', description: 'Generate original music and instrumental tracks' },
  { id: 'speech_to_text', name: 'Speech Recognition', description: 'Convert speech into text' },
  { id: 'video_generation', name: 'Video Studio', description: 'Generate videos with Pika H3 Flex; LTX-2.5 remains reserved for Director Mode' },
  { id: 'image_generation', name: 'Image Studio', description: 'Create and edit images' },
  { id: 'animation', name: 'Animation Studio', description: 'Cartoon and animated content' },
  { id: 'chat', name: 'AI Chat', description: 'Text and assistant models' }
];

export function buildAiProviderCatalog(env = process.env) {
  const configured = providerDefinitions.map(provider => {
    const credentialConfigured = Boolean(env[provider.key]);
    const selected = provider.id === 'pollinations'
      || provider.id === 'pika' && String(env.PIKA_CUSTOMER_ENABLED || '').toLowerCase() === 'true'
      || provider.id === 'ltx25' && String(env.LTX25_CUSTOMER_ENABLED || '').toLowerCase() === 'true'
      || provider.id === 'acestep' && String(env.STUDIO_MUSIC_PROVIDER || '').toLowerCase() === 'acestep' && String(env.ACESTEP_CUSTOMER_ENABLED || '').toLowerCase() === 'true'
      || provider.id === 'elevenlabs' && String(env.STUDIO_MUSIC_PROVIDER || 'acestep').toLowerCase() === 'elevenlabs'
      || ['liveavatar', 'cartesia', 'deepgram', 'stability', 'openrouter-chat'].includes(provider.id)
      || provider.id === 'replicate' && String(env.STUDIO_ANIMATION_PROVIDER || 'replicate').toLowerCase() === 'replicate';
    const taskReady = provider.serviceRequiredEnv
      ? Object.fromEntries(Object.entries(provider.serviceRequiredEnv).map(([service, keys]) => [service, credentialConfigured && keys.every(key =>
          key.endsWith('_CUSTOMER_ENABLED')
            ? String(env[key] || '').toLowerCase() === 'true'
            : Boolean(env[key])
        )]))
      : null;
    const ready = provider.integration === 'active' && credentialConfigured
      && (provider.requiredEnv || []).every(key => Boolean(env[key]))
      && (!taskReady || Object.values(taskReady).some(Boolean));
    return {
      id: provider.id,
      name: provider.name,
      services: provider.services,
      credentialConfigured,
      credentialName: provider.key,
      integrationStatus: provider.integration,
      serviceReady: taskReady,
      ready,
      selected: Boolean(selected && ready),
      description: provider.description
    };
  });
  const services = serviceDefinitions.map(service => {
    const providers = configured.filter(provider => provider.services.includes(service.id));
    const readyProviders = providers.filter(provider => provider.serviceReady ? Boolean(provider.serviceReady[service.id]) : provider.ready);
    return {
      ...service,
      providers,
      available: readyProviders.length > 0,
      activeProviderIds: readyProviders.filter(provider => provider.selected || Boolean(provider.serviceReady?.[service.id])).map(provider => provider.id)
    };
  });
  return {
    platform: 'Mlimani AI',
    architecture: 'multi-provider',
    generatedAt: new Date().toISOString(),
    services,
    providers: configured,
    note: 'CredentialConfigured means a key exists. Planned integrations are not callable until their adapters are implemented and tested.'
  };
}
