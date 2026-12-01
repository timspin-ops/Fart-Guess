# Fart Guess (Toot Match) — Project Guide

## Apps & Entry Points
- **Server**: `server.js` serves the repo on `http://localhost:3000` (unknown extensions like `.wasm`/`.tflite` default to `application/octet-stream`).
- **Main App (`/labs/`)**: *Toot Match Labs — Guess The Fart* (`labs/index.html`, `labs/css/labs.css`, `labs/css/labs-dossier.css`, `labs/js/`, `Launch Toot Match.bat`). Capacitor iOS wrapper lives in `capacitor.config.json`, `ios/`, `www/`.
- **Research Workbench (`/TEST/`)**: *Acoustic Fart Lab (TEST)* (`TEST/index.html`, `TEST/css/testLab.css`, `TEST/js/`, `TEST/Launch TEST Lab.bat`). Runs on `localhost:3000/TEST/` or offline `file:///` with 48 embedded `VaultPreLoads` clips (`TEST/build_preloads_bundle.mjs`). Linked from Main App's `#labs-about-modal` (`#link-about-test-lab`).

## Shared Core (`js/`)
- `js/dsp.js` — Shared FFT/DSP & acoustic feature extraction used by `/labs/` and `/TEST/`.
- `js/audioEngine.js` — Web Audio playback, mic capture, and iOS Safari `navigator.audioSession` coordination (`prepareForCapture()`, `restorePlaybackSession()`, `releaseMicStream({ keepSessionForCapture })`).
- `js/storage.js`, `js/forensicsCharts.js`, `js/spectrogram3d.js` — Clip storage & visualizers.

## TEST Lab Architecture (`TEST/js/`)
- **Page 1 (`#page-sentry` — Auto Sentry Lab)**: Live & batch detection (`14` gates: `4` Stage 1 + `7` Stage 2 + `3` opt-in Stage 2b Sphincter Flap gates), Room Control background subtraction, `#canvas-live-flap-scope`, and `#hybrid-options-bar`.
- **Page 2 (`#page-authenticity` — Real vs. Mouth Lab)**: Cohort spread (`19` rows), Autopsy diff (`27` rows), `6` Auth cues, and **Inspect Active Sound** (`#deck-section`, `data-auth-tab="deck"`) with playhead-synced `#canvas-deck-flap-scope`.
- `TEST/js/detectorLab.js` — Pure DSP/gate engine (`evaluateTelemetry`, `computeSphincterFlapTelemetry`, `computeCepstralPeakProminence`, `FLAP_CRITERIA_IDS`, `hybrid_flap` preset). Stage 2b defaults calibrated to real `VaultPreLoads` medians: `tkeoBurstMin=2.0 dB`, `flapCppMin=0.4 dB`, `flapCadenceMin=0.34`.
- `TEST/js/yamnetClassifier.js` — Opt-in local browser YAMNet veto (`TootTestLab.YamnetEngine`, starts OFF with zero eager network requests; loads `@mediapipe/tasks-audio@0.10.20` WASM + `yamnet.tflite` on demand; degrades to `offline` on `file:///`; exposes `setMockClassifier()`).
- `TEST/js/testApp.js` — UI controller, audio deck, live mic monitor, batch runner, and `#hybrid-options-bar` wiring.

## Rules & Pitfalls
- **iOS `AudioSession`**: Never set `navigator.audioSession.type = 'playback'` while mic capture or warm-mic is active (throws WebKit `InvalidStateError`); release idle mic tracks after capture stops so iOS exits quiet earpiece mode.
- **Labs modal contrast**: `labs/css/labs.css` defines dark card backgrounds while `labs/css/labs-dossier.css` applies dark parchment ink—always pair light surfaces with dark ink (`#141916`/`#0c4a32`) and set explicit `background-color` alongside gradients on `.labs-about-*` / `.labs-splash-*`.
- **Cache busting**: Bump `?v=...` query params in `labs/index.html`, `TEST/index.html`, and `TEST/Launch TEST Lab.bat` when changing JS/CSS.
- **Environment**: Windows PowerShell (`rg` unavailable—use `Select-String`). Syntax-check JS edits with `node --check <file>`. Do not modify `server.js` unless explicitly asked.
- **Session Handoff & E2E Tests**: See [HANDOFF.md](HANDOFF.md) for latest verified baseline, Option C / iOS fixes, and portable verification scripts (`TEST/scripts/verify_test_lab.mjs`, `TEST/scripts/verify_main_about_and_audio.mjs`).
