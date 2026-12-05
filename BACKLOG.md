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
