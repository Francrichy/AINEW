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

## Voice support status

Pika's native synchronized audio is used in this first integration. Tanzanian Swahili TTS with Azure Speech voices Rehema and Daudi is a separate follow-up integration and is not enabled by this change. Do not present the two Azure voices as selectable or available to customers until that integration has been implemented and tested.

## Director Mode status

The Director Mode UI and existing long-film workflow are intentionally retained. This adapter currently handles the short video creator endpoint. Replacing the long-film Film Worker with Pika scene generation plus MP4 assembly is a separate phase; do not claim 30-minute Pika film assembly is live until that pipeline has been implemented and tested.

## Required verification before enabling customers

1. Add `PIKA_API_KEY` to the AINEW Render service environment only after the account and API budget are approved.
2. Confirm the existing Cloudflare R2 connection and bucket are available.
3. Confirm USD/TZS and markup values in Admin pricing.
4. Test estimate without submitting a job.
5. After explicit approval to spend API credits, run one 5-second 480p test, then test 768p and 1080p.
6. Verify job polling, R2 storage, private download, wallet debit and failure refund.
7. Only then enable customer-facing generation.
