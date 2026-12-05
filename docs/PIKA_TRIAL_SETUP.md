# Pika H3 Flex trial integration

## Scope

This is the first hosted video-provider integration for Mlimani Labs Studio. It keeps the existing Studio page, Wallet, PawaPay top-up flow, avatar assets, uploaded start images and Cloudflare R2 storage. The existing LTX-2.5 adapter remains in the repository for a later provider switch.

## Provider

- API: Pika H3 Flex hosted API
- Base URL: https://api.dev.pika.art
- Authentication: `X-API-Key` header (server-side only)
- Text-to-video: `POST /v1/media/pika/pika-h3-flex/text-to-video`
- Image-to-video: `POST /v1/media/pika/pika-h3-flex/image-to-video`
- Poll: `GET /v1/media/jobs/{id}`
- API key environment variable: `PIKA_API_KEY`

Never put the API key in browser JavaScript, GitHub commits, or customer-visible responses.

## Trial controls

- Customer video routes are fail-closed unless `PIKA_API_KEY`, Cloudflare R2 and the existing R2 configuration are available.
- Clip lengths exposed by the Studio quick creator: 5, 10 and 15 seconds.
- Resolutions: 480p, 768p and 1080p. Pika generates 1080p from 768p and upscales.
- Aspect ratios are mapped to Pika's supported aspect-ratio values.
- The Pika cost estimate uses the published per-second rates, the configured USD/TZS rate and the existing markup multiplier. The UI shows the resulting TZS estimate before the user confirms.
- Wallet is charged before submission. Definitive provider rejection or terminal generation failure triggers a refund. Ambiguous submission failures are marked for Admin review rather than automatically refunded.
- Completed output is copied into the existing private R2 bucket under a per-user object key.

## Tanzanian Swahili dialogue

- Optional dialogue voices: sw-TZ-RehemaNeural (female) and sw-TZ-DaudiNeural (male).
- Azure Speech REST synthesis runs server-side. Required environment variables: AZURE_SPEECH_KEY, AZURE_SPEECH_REGION, and AZURE_TTS_USD_PER_MILLION_CHARS.
- The per-character TTS amount is calculated separately and added to the Pika video amount before Wallet/PawaPay confirmation. The configured USD-per-million-character rate must match the actual Azure resource region/tier; the service remains disabled for dialogue if it is missing.
- Speech MP3 is stored temporarily in the existing private R2 bucket, then FFmpeg mixes the spoken track with Pika's original audio at a lower background level. The final MP4 replaces the temporary speech asset.
- ffmpeg-static is bundled in the existing AINEW app service. No separate Render worker/service is required for this short-clip mixing path.
- Azure keys stay server-side and are never sent to the browser. The speech path is fail-closed until both Azure credentials and a positive TTS rate are configured.
- Dialogue is limited to 18 characters per video second to reduce the risk of speech being cut off. Longer scripts should be split into multiple clips.
- Azure charges per character; the Azure F0 tier currently lists 0.5 million free neural TTS characters per month, subject to eligibility and quota. Confirm the actual resource pricing before enabling paid usage.

## Director Mode status

The Director Mode UI and existing long-film workflow are intentionally retained. This adapter currently handles the short video creator endpoint. Replacing the long-film Film Worker with Pika scene generation plus MP4 assembly is a separate phase; do not claim 30-minute Pika film assembly is live until that pipeline has been implemented and tested.

## Required verification before enabling customers

1. Add `PIKA_API_KEY` to the AINEW Render service environment only after the account and API budget are approved.
2. Confirm the existing Cloudflare R2 connection and bucket are available.
3. Confirm USD/TZS and markup values in Admin pricing.
4. Configure the Azure Speech key, region and verified per-million-character rate only after the Azure resource and budget are approved.
5. Test estimates for no-dialogue, Rehema and Daudi without submitting a job.
6. After explicit approval to spend provider credits, run one 5-second 480p test with Rehema, then a Daudi test; verify the MP4 contains both dialogue and Pika ambience.
7. Verify job polling, R2 storage, private download, combined Wallet charge and refunds for Azure failures and definitive Pika failures.
8. Only then enable customer-facing generation.
