# Mlimani AI Film Worker

Private Render service for Director Mode film generation using **LTX-2.5 through RunPod Serverless only**, FFmpeg MP4 assembly, and Cloudflare R2 object storage.

## Storage and provider
- Film job and clip metadata are stored in the **existing AINEW PostgreSQL database** in dedicated `mlimani_film_jobs` and `mlimani_film_clips` tables. No second PostgreSQL instance is created.
- Temporary clip files and FFmpeg assembly use the worker's Render persistent disk. Final MP4 files and LTX input/output objects use the existing Cloudflare R2 bucket `mlimani-ai-videos`.
- The worker does not charge users. AINEW owns wallet charging and refunds.
- LTX-2.5 is the only film provider. There is no Agnes, Pollinations, fal.ai, or silent paid-provider fallback.
- `LTX25_PILOT_ENABLED=false` remains the default until the RunPod endpoint and storage are verified.

## Director timing
- 5-second scene: generate 6 seconds and trim to 5.
- 10-second scene: generate 10 seconds.
- 15-second scene: generate 10 seconds plus a 6-second continuation, then trim the second clip to 5.
- Up to 360 scenes and 30 minutes per film.

## Render configuration
Use the same Render workspace and Oregon region as AINEW. Set these secrets on the private worker without pasting them into GitHub or chat:
- `AINEW_CONFIG_DATABASE_URL`: copy the existing AINEW PostgreSQL connection string from the AINEW service environment.
- `MLIMANI_INTERNAL_TOKEN`: same value as the AINEW service.
- `RUNPOD_API_KEY` and `RUNPOD_LTX25_ENDPOINT_ID`: RunPod credentials and the actual Serverless endpoint ID (not the template ID).
- `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`: reuse the existing R2 credentials; bucket is `mlimani-ai-videos`.

After the private service is live, set `MLIMANI_FILM_WORKER_URL=http://mlimani-film-worker:10000` on AINEW. Keep the LTX pilot disabled until database, RunPod, and R2 checks pass.

## Validation before production
Run syntax checks and unit tests, verify the worker can create/read its PostgreSQL tables, then submit one short paid pilot and verify the final MP4, callback, and wallet refund behavior before enabling customer access.
