# Toot Match Labs — Feature Backlog

## 1. Institute Specimen Submission Program (Monthly Specimen Challenge)
Allow users to voluntarily submit recordings via email for the **Toot Match Labs Specimen Challenge**.

### Requirements
- Users can email recordings directly from the app (e.g., to `timspin@gmail.com`).
- **Explicit consent required** before submission (checkbox / confirmation modal).
- Consent must explicitly cover:
  - Publication in-app
  - Future specimen libraries
  - Promotional content
  - Acoustic classification / ML model improvement
- Display clear **Submission Terms** before opening email composition.
- Run **YAMNet + DSP contamination screening** prior to submission to reject recordings containing speech, conversation, music, TV audio, silence, or excessive background noise.
- Create monthly **"Featured Specimens"** and **"Institute Commendation"** awards.
- **Future**: Build a curated **Community Specimen Archive** from approved submissions.

---

## 2. Custom Real-vs-Fake ML Classifier
- Train a dedicated lightweight on-device ML model (TFLite / ONNX) on verified real archive specimens vs. human mouth-mimic recordings to improve Real vs. Fake authenticity separation beyond general-purpose YAMNet + DSP cues.

---

## 3. Future Paywall with Early-Adopter Grandfathering
- When introducing a paywall in a future release (e.g., v2.0+), use Apple StoreKit 2 `AppTransaction.shared` (`originalAppVersion` / `originalPurchaseDate`) so all v1.0 early adopters retain free access permanently across updates and new devices.

---

## 4. Living-Room TV Party Mode (Optional)
- Jackbox-style "Big Screen + Phones" party mode (TV displays live 3D spectrogram, waveform, and scores while players use their own phones as wireless microphones and buzzers).

---

## 5. World Fart Competition & World Fart Map
- **World Fart Rankings**: Users can voluntarily email recordings in (building on the Institute Specimen Submission Program + contamination screening & consent flow) to compete in global **World Fart Rankings** (e.g., by acoustic class, duration, pitch, spectral power, rarity, or overall Institute score).
- **World Fart Map (Earthquake-Style Seismic Map)**:
  - Allow submitting users to optionally include their **city or ZIP/postal code** (coarse location only — never exact GPS/home address).
  - Plot verified global submissions on an interactive world map styled like a live **earthquake / seismic activity map** (concentric magnitude rings/epicenters scaled by acoustic intensity or rank, color-coded by specimen class, clickable to inspect telemetry and play the specimen).

---

## 6. Fart DJ (Dual-Turntable Mixer)
- Dual-deck DJ booth (**Turntable A & Turntable B**) where users can load/queue specimens from the Vault or their own recordings onto both decks and mix them together in real time.
- Planned controls: dual jog wheels / pitch & speed sliders (building on the existing scratch/jogger engine), A/B crossfader, play/cue/loop triggers, and optional beat-sync or exportable mix recording.

---

## 7. Authentic Oscilloscope Graphic for Recording
- Upgrade the live recording waveform widget from a plain box into a proper vintage laboratory oscilloscope matching the front-screen monitor aesthetic (illuminated reticle grid, time/amplitude axis ticks & labels, CRT phosphor glow trace, and bezel framing).
