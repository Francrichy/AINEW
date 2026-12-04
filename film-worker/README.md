# Mlimani AI Film Worker — LTX-2.5

Private Render service that accepts Director Mode scenes, submits each mini-clip to the LTX-2.5 RunPod Serverless endpoint configured from the prepared worker template (the endpoint ID still needs to be created/confirmed), downloads the completed clip from Cloudflare R2, and joins all clips into one MP4 with FFmpeg.

## Provider and clip plan
- **Only provider:** LTX-2.5 through the existing RunPod Serverless endpoint. There is no Agnes integration or provider fallback.
- Director scenes accept 5, 10, or 15 seconds. A 5-second scene is one LTX job; a 10-second scene is one LTX job; a 15-second scene is split into 7 + 8 seconds. The LTX handler accepts 5, 6, 7, 8, and 10-second jobs.
- A film may contain up to 360 scenes and must total 60–1,800 seconds (1–30 minutes). The first Director Film Worker integration generates and assembles at 720p; the first scene's aspect ratio defines the final film canvas, and every clip is normalized to that canvas before concatenation. The separate single-clip Studio LTX route retains its 720p/1080p options.
- LTX output clips are written to the existing Cloudflare R2 bucket under `studio/ltx25/{ownerId}/{ltxJobId}.mp4`. The Film Worker verifies the owner/job key, downloads the clip, and keeps it in R2 until the final MP4 is safely uploaded; temporary clip objects are then cleaned up.
- If a reference image is supplied, the worker places it in a short-lived owner-scoped R2 object for the first clip. For the second half of a 15-second scene, FFmpeg extracts the previous clip's final frame and passes it to LTX as the next clip's image-conditioning frame. LTX downloads and deletes each temporary input object.
- The final MP4 is stored in R2 under `films/{ownerId}/{filmJobId}.mp4`. The Render persistent disk is used for SQLite job state and temporary assembly files, not as the primary customer video store.
- Wallet billing is handled by AINEW before the worker is called. A failed job calls the AINEW callback, which handles the refund.

## Render environment variables
Set these on the private Film Worker service:
- `RUNPOD_API_KEY` — RunPod API key (secret; never commit it).
- `RUNPOD_LTX25_ENDPOINT_ID` — ID of the existing LTX-2.5 Serverless endpoint.
- `MLIMANI_INTERNAL_TOKEN` — same secret as the AINEW web service.
- `APP_CALLBACK_URL` — AINEW internal film-job callback URL.
- `R2_ENDPOINT` — existing Cloudflare R2 S3 endpoint.
- `R2_BUCKET` — existing bucket name (use the bucket already configured for AINEW).
- `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` — bucket-scoped R2 credentials.
- `FILM_DATA_DIR=/var/data` — mounted persistent disk path.

Set these on the AINEW web service:
- `MLIMANI_FILM_WORKER_URL` — private Film Worker internal URL.
- `MLIMANI_INTERNAL_TOKEN` — exactly the same secret as the Film Worker.

Do not create a new R2 bucket or replace the existing AINEW R2 credentials. Copy the existing bucket-scoped credentials to the Film Worker environment securely in Render; do not paste secrets into GitHub or chat.

## Deployment checklist
1. Create or confirm the RunPod LTX-2.5 Serverless endpoint from the prepared template, then record its endpoint ID and verify the mounted model volume contains the complete model pack.
2. Set `LTX25_PILOT_ENABLED=true` on the RunPod endpoint only after the model pack and R2 preflight are confirmed.
3. Configure the Film Worker with the environment variables above and attach the already planned persistent disk.
4. Configure AINEW's worker URL and shared internal token.
5. Verify worker `/health`, a single 5-second LTX clip, a 15-second scene (7+8), R2 final MP4 upload, and a forced-failure refund test before customer launch.

## Local tests
```sh
cd film-worker
npm install
npm test
```
