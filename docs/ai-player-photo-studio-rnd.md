# Cricbids AI Player Photo Studio — R&D

## Goal

Turn a player's uploaded photo into a clean, player-only cutout with a transparent PNG background. The output should look like a broadcast/auction player cutout, not a passport photo and not a generated replacement of the player.

## User experience

1. Player uploads a JPEG, PNG, or WebP photo.
2. The app validates the file and shows the original.
3. Background-removal processing runs and reports progress.
4. The player reviews the transparent cutout on a checkerboard preview.
5. The player can retry, discard, or approve the result.
6. The approved transparent PNG is uploaded to Firebase Storage and its download URL is saved in the existing `Player.photo` field.

## Image rules

- Export PNG with a real alpha channel; never flatten transparency onto white.
- Keep the player's face, body, clothing, jersey marks, and equipment unchanged.
- Do not generate or beautify facial features, alter skin tone, or replace clothing.
- Preserve the original upload until the processed result is approved.
- Use a consistent portrait canvas (initial experiment: 4:5) with the complete head and shoulders/body visible; do not force a passport crop.
- Keep transparent padding around the cutout so it can be placed over auction graphics.
- If multiple people are detected, ask the user to crop/select one person before removal.
- If confidence/quality is poor, allow the user to keep the original rather than silently saving a bad cutout.

## Existing integration points

- Manual player form: `src/app/pages/players/player-form/player-form.component.ts`
- Public registration: `src/app/pages/public/player-registration/player-registration.component.ts`
- Both currently use `ImageCropperComponent` and then `StorageService.uploadPlayerImage()`.
- Storage implementation: `src/app/core/services/storage.service.ts`
- Player image URL remains in the existing `Player.photo` field; no Firestore schema migration is needed.

## Proposed processing boundary

Introduce a dedicated `PlayerPhotoProcessor` abstraction with:
- `process(file): Promise<Blob>` returning PNG bytes with alpha.
- A typed progress/error result for UI states.
- A browser implementation behind a feature flag for the R&D branch.
- A future server implementation if browser model size, device performance, or quality is not acceptable.

Do not put a paid provider secret/API key in Angular environment files or browser code. If a hosted provider is selected, call it through an authenticated server endpoint (Firebase callable/HTTPS function) with the secret stored server-side.

## Candidate evaluation

Evaluate a browser-side segmentation/removal model (for example, IMG.LY background-removal) against a server-side provider. Before adopting a package/provider, verify:
- Current commercial-use license and attribution requirements.
- Model download size, cold-start time, memory use, and mobile browser compatibility.
- Whether processing can stay on-device and what data leaves the device.
- Edge quality around hair, hands, bats, and cricket kit.
- Cost per image and rate limits for a hosted option.
- PNG alpha correctness and output dimensions.

An isolated browser prototype is available at `public/ai-photo-studio-prototype.html` and is served at `/ai-photo-studio-prototype.html` in the Angular app. It uses `@katana-video/web-bg-removal@0.1.1` with the `birefnet_lite` model through a browser ESM import. It does not modify player forms, upload files, or persist results. The SDK and listed model weights are MIT licensed according to the package README; the package itself labels its API early-stage, so treat this as an evaluation candidate rather than a production dependency. No Angular dependency or lockfile has been changed at this stage. Do not simulate successful removal with CSS/canvas tricks.

## Acceptance checks for the experiment

- Transparent pixels remain transparent after Firebase upload/download.
- Subject edges do not have obvious halos or missing limbs.
- Original photo remains recoverable until approval.
- Upload failure does not lose the local processed preview.
- Both manual player creation/edit and public registration use the same processor.
- Existing image cropper remains available as fallback.
- No change to auction/live-screen/player data contracts.
- Test on a low-end Android phone as well as desktop Chrome.

## Rollout plan

1. Run `/ai-photo-studio-prototype.html` locally and benchmark BiRefNet Lite against a representative set of cricket photos on desktop and Android.
2. Choose the processor based on edge quality, device compatibility, cold-start/model caching, license, privacy, and cost.
3. Implement a shared processing service and preview/approve UI.
4. Route both upload flows through it and export transparent PNG.
5. Run Angular build/tests and verify Firebase Storage round-trip before considering merge.
