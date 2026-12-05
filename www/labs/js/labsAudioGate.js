/**
 * Toot Match Labs — Offline Hybrid Speech & Silence Gate (Option C)
 *
 * Combines:
 *  1. Strict Pure-DSP Silence Gate ("Silence is not a sample")
 *  2. Local Offline YAMNet Neural Audio Classifier (assets/yamnet/yamnet.tflite)
 *     treating ANY strong speech-like / laughter / music signal as contamination
 *     while protecting legitimate farts AND human mouth/hand fart mimics.
 *  3. Pure-DSP Speech & Vocal Contamination Fallback (Δ-MFCC phoneme flux,
 *     speech formant band ratio, 2-8 Hz syllabic vs 8-45 Hz flap modulation).
 */
(function (root) {
  'use strict';

  var TootLabs = (root.TootLabs = root.TootLabs || {});

  var YAMNET_DIR = 'assets/yamnet';
  var classifier = null;
  var loadPromise = null;
  var loadStatus = 'idle'; // 'idle' | 'loading' | 'ready' | 'unavailable'

  var SPEECH_CLASSES = new Set([
    'speech',
    'conversation',
    'narration, monologue',
    'male speech, man speaking',
    'female speech, woman speaking',
    'child speech, kid speaking',
    'chatter',
    'babbling',
    'whispering',
    'speech synthesizer',
    'yell',
    'screaming',
    'shout',
    'bellow'
  ]);

  var LAUGHTER_CLASSES = new Set([
    'laughter',
    'chuckle, chortle',
    'giggle',
    'snicker',
    'belly laugh',
    'cackle',
    'baby laughter'
  ]);

  var MUSIC_NOISE_CLASSES = new Set([
    'music',
    'singing',
    'choir',
    'applause',
    'clapping',
    'television',
    'radio',
    'cheering',
    'crowd'
  ]);

  // Real farts AND legitimate human mouth/armpit/lip-buzz mimics
  var FART_FRIENDLY_CLASSES = new Set([
    'fart',
    'snort',
    'grunt',
    'groan',
    'buzz',
    'brass instrument',
    'trombone',
    'trumpet',
    'french horn',
    'tuba',
    'whoosh, swoosh, swish',
    'squeak',
    'squish',
    'splash, splatter',
    'bubbling',
    'hiss',
    'steam',
    'air brake',
    'motor vehicle (road)',
    'engine',
    'idling',
    'burping, eructation',
    'cough'
  ]);

  function resampleLinear(samples, srcRate, dstRate) {
    if (!samples || !samples.length) return new Float32Array(0);
    var sr = srcRate || 44100;
    var dr = dstRate || 16000;
    if (sr === dr) return samples instanceof Float32Array ? samples : new Float32Array(samples);
    var ratio = sr / dr;
    var outLen = Math.max(1, Math.round(samples.length / ratio));
    var out = new Float32Array(outLen);
    var last = samples.length - 1;
    for (var i = 0; i < outLen; i++) {
      var pos = i * ratio;
      var idx = Math.floor(pos);
      var frac = pos - idx;
      var s0 = samples[idx < last ? idx : last];
      var s1 = samples[idx + 1 < last ? idx + 1 : last];
      out[i] = s0 + (s1 - s0) * frac;
    }
    return out;
  }

  function ensureLoaded() {
    if (loadStatus === 'ready' && classifier) return Promise.resolve(true);
    if (loadStatus === 'unavailable') return Promise.resolve(false);
    if (loadPromise) return loadPromise;

    if (root.location && root.location.protocol === 'file:') {
      loadStatus = 'unavailable';
      return Promise.resolve(false);
    }

    loadStatus = 'loading';
    var bundleUrl = new URL(YAMNET_DIR + '/audio_bundle.mjs', root.location.href).href;
    var wasmUrl = new URL(YAMNET_DIR + '/wasm', root.location.href).href;
    var modelUrl = new URL(YAMNET_DIR + '/yamnet.tflite', root.location.href).href;

    loadPromise = import(bundleUrl)
      .then(function (mod) {
        if (!mod || !mod.FilesetResolver || !mod.AudioClassifier) {
          throw new Error('MediaPipe AudioClassifier exports missing');
        }
        return mod.FilesetResolver.forAudioTasks(wasmUrl).then(function (audioFileset) {
          return mod.AudioClassifier.createFromOptions(audioFileset, {
            baseOptions: { modelAssetPath: modelUrl },
            maxResults: 12,
            scoreThreshold: 0.04
          });
        });
      })
      .then(function (inst) {
        classifier = inst;
        loadStatus = 'ready';
        return true;
      })
      .catch(function () {
        classifier = null;
        loadStatus = 'unavailable';
        return false;
      });

    return loadPromise;
  }

  function preload() {
    return ensureLoaded();
  }

  function runYamnet(samples, sampleRate) {
    if (!classifier || loadStatus !== 'ready') return null;
    try {
      var pcm16k = resampleLinear(samples, sampleRate || 44100, 16000);
      // Pad clips shorter than 0.975s (YAMNet window) with zeros so classification works on short clips too
      if (pcm16k.length < 15600) {
        var padded = new Float32Array(15600);
        padded.set(pcm16k, 0);
        pcm16k = padded;
      }
      var results = classifier.classify(pcm16k, 16000);
      if (!Array.isArray(results) || results.length === 0) return null;

      var maxSpeech = 0;
      var maxLaughter = 0;
      var maxMusicNoise = 0;
      var maxFartFriendly = 0;
      var topLabel = '';
      var topScore = 0;

      for (var w = 0; w < results.length; w++) {
        var cats =
          results[w] &&
          results[w].classifications &&
          results[w].classifications[0] &&
          results[w].classifications[0].categories;
        if (!Array.isArray(cats)) continue;

        var winSpeech = 0;
        var winLaugh = 0;
        var winMusic = 0;
        var winFart = 0;

        for (var c = 0; c < cats.length; c++) {
          var rawName = cats[c].categoryName || cats[c].displayName || '';
          var nm = String(rawName).toLowerCase().trim();
          var sc = Number(cats[c].score) || 0;
          if (sc > topScore) {
            topScore = sc;
            topLabel = rawName;
          }
          if (SPEECH_CLASSES.has(nm)) winSpeech = Math.max(winSpeech, sc);
          if (LAUGHTER_CLASSES.has(nm)) winLaugh = Math.max(winLaugh, sc);
          if (MUSIC_NOISE_CLASSES.has(nm)) winMusic = Math.max(winMusic, sc);
          if (FART_FRIENDLY_CLASSES.has(nm)) winFart = Math.max(winFart, sc);
        }

        if (winSpeech > maxSpeech) maxSpeech = winSpeech;
        if (winLaugh > maxLaughter) maxLaughter = winLaugh;
        if (winMusic > maxMusicNoise) maxMusicNoise = winMusic;
        if (winFart > maxFartFriendly) maxFartFriendly = winFart;
      }

      return {
        speechScore: Number(maxSpeech.toFixed(3)),
        laughterScore: Number(maxLaughter.toFixed(3)),
        musicNoiseScore: Number(maxMusicNoise.toFixed(3)),
        fartFriendlyScore: Number(maxFartFriendly.toFixed(3)),
        topLabel: topLabel,
        topScore: Number(topScore.toFixed(3))
      };
    } catch (e) {
      return null;
    }
  }

  /**
   * Evaluate a recorded specimen or game mimic.
   * Rejects:
   *  - Silence / room noise ("Silence is not a sample")
   *  - Any strong speech-like signal (person talking, laughter, TV/media voices, music)
   */
  function evaluate(samples, sampleRate, features, rawSamples) {
    var sr = sampleRate || 44100;
    var DSP = root.TootApp && root.TootApp.DSP;
    var purity =
      DSP && typeof DSP.assessSignalPurity === 'function'
        ? DSP.assessSignalPurity(samples, sr, features, rawSamples)
        : null;

    // 1. Hard Silence Gate (always synchronous & strict)
    if (!samples || samples.length < Math.floor(sr * 0.08) || (purity && purity.isSilent)) {
      return Promise.resolve({
        ok: false,
        rejected: true,
        reasonCode: 'silence',
        label: '🔇 Silence Is Not a Sample',
        message: 'Silence or room noise detected — no clear specimen was captured. Try again.',
        yamnetUsed: false,
        speechScore: 0,
        fartFriendlyScore: 0,
        purity: purity
      });
    }

    // 2. Hybrid Neural (YAMNet) + Pure-DSP Speech Contamination Gate
    var waitReady = loadStatus === 'ready' ? Promise.resolve(true) : ensureLoaded();
    return waitReady.then(function (ready) {
      var ym = ready ? runYamnet(samples, sr) : null;

      if (ym) {
        var strongSpeech =
          (ym.speechScore >= 0.30 && ym.fartFriendlyScore < 0.14) ||
          (ym.speechScore >= 0.52 && ym.fartFriendlyScore < 0.28);
        var strongLaugh = ym.laughterScore >= 0.35 && ym.fartFriendlyScore < 0.16;
        var strongMusic = ym.musicNoiseScore >= 0.45 && ym.fartFriendlyScore < 0.14;

        if (strongSpeech || strongLaugh || strongMusic) {
          var kindLabel = strongLaugh
            ? '😂 Laughter / Vocal Contamination'
            : strongMusic
            ? '🎵 Background Audio / Music Contamination'
            : '🗣️ Speech Contamination Detected';
          return {
            ok: false,
            rejected: true,
            reasonCode: 'speech',
            label: kindLabel,
            message: kindLabel + ' — record a clean fart or mimic without talking or background voices.',
            yamnetUsed: true,
            speechScore: ym.speechScore,
            fartFriendlyScore: ym.fartFriendlyScore,
            topLabel: ym.topLabel,
            purity: purity
          };
        }

        // Also catch clear DSP speech when YAMNet sees zero fart-friendly signal
        if (purity && purity.status === 'speech' && ym.fartFriendlyScore < 0.12 && (purity.speechLikelihood || 0) >= 0.68) {
          return {
            ok: false,
            rejected: true,
            reasonCode: 'speech',
            label: '🗣️ Speech Contamination Detected',
            message: 'Strong speech-like signal detected — record a clean specimen or mimic without talking.',
            yamnetUsed: true,
            speechScore: Math.max(ym.speechScore, purity.speechLikelihood || 0),
            fartFriendlyScore: ym.fartFriendlyScore,
            topLabel: ym.topLabel,
            purity: purity
          };
        }

        return {
          ok: true,
          rejected: false,
          reasonCode: 'ok',
          label: '✓ Clean Specimen',
          message: '',
          yamnetUsed: true,
          speechScore: ym.speechScore,
          fartFriendlyScore: ym.fartFriendlyScore,
          topLabel: ym.topLabel,
          purity: purity
        };
      }

      // Pure-DSP Fallback (when YAMNet WASM is unavailable)
      if (purity && (purity.status === 'speech' || purity.status === 'non_fart')) {
        return {
          ok: false,
          rejected: true,
          reasonCode: 'speech',
          label: purity.tagLabel || '🗣️ Speech Contamination Detected',
          message: purity.reason || 'Strong speech-like signal detected — record a clean specimen or mimic without talking.',
          yamnetUsed: false,
          speechScore: purity.speechLikelihood || 0.7,
          fartFriendlyScore: 0,
          purity: purity
        };
      }

      return {
        ok: true,
        rejected: false,
        reasonCode: 'ok',
        label: '✓ Clean Specimen',
        message: '',
        yamnetUsed: false,
        speechScore: (purity && purity.speechLikelihood) || 0,
        fartFriendlyScore: 0,
        purity: purity
      };
    });
  }

  function classifySync(samples, sampleRate) {
    if (!classifier || loadStatus !== 'ready' || !samples || !samples.length) return null;
    try {
      var pcm16k = resampleLinear(samples, sampleRate || 44100, 16000);
      if (pcm16k.length < 15600) {
        var padded = new Float32Array(15600);
        padded.set(pcm16k, 0);
        pcm16k = padded;
      }
      var results = classifier.classify(pcm16k, 16000);
      if (!Array.isArray(results) || results.length === 0) return null;

      var fartProb = 0;
      var speechProb = 0;
      var laughterProb = 0;
      var vocalProb = 0;
      var topLabel = '';
      var topScore = 0;

      for (var w = 0; w < results.length; w++) {
        var cats =
          results[w] &&
          results[w].classifications &&
          results[w].classifications[0] &&
          results[w].classifications[0].categories;
        if (!Array.isArray(cats)) continue;
        for (var c = 0; c < cats.length; c++) {
          var rawName = cats[c].categoryName || cats[c].displayName || '';
          var nm = String(rawName).toLowerCase().trim();
          var sc = Number(cats[c].score) || 0;
          if (sc > topScore) {
            topScore = sc;
            topLabel = rawName;
          }
          if (nm === 'fart') fartProb = Math.max(fartProb, sc);
          if (SPEECH_CLASSES.has(nm)) speechProb = Math.max(speechProb, sc);
          if (LAUGHTER_CLASSES.has(nm)) laughterProb = Math.max(laughterProb, sc);
          if (MUSIC_NOISE_CLASSES.has(nm) || nm === 'brass instrument' || nm === 'trombone' || nm === 'trumpet') {
            vocalProb = Math.max(vocalProb, sc);
          }
        }
      }
      return {
        fartProb: Number(fartProb.toFixed(3)),
        speechProb: Number(speechProb.toFixed(3)),
        laughterProb: Number(laughterProb.toFixed(3)),
        vocalProb: Number(vocalProb.toFixed(3)),
        topLabel: topLabel,
        topScore: Number(topScore.toFixed(3))
      };
    } catch (e) {
      return null;
    }
  }

  TootLabs.AudioGate = {
    preload: preload,
    evaluate: evaluate,
    classifySync: classifySync,
    getStatus: function () { return loadStatus; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
