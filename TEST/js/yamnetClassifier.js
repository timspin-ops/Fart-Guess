(function (root) {
  'use strict';

  var TootTestLab = (root.TootTestLab = root.TootTestLab || {});

  var ESM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@0.10.20/+esm';
  var WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-audio@0.10.20/wasm';
  var MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite';

  var DISTRACTOR_CLASSES = {
    'Speech': true,
    'Conversation': true,
    'Narration, monologue': true,
    'Male speech, man speaking': true,
    'Female speech, woman speaking': true,
    'Child speech, kid speaking': true,
    'Television': true,
    'Music': true,
    'Singing': true,
    'Laughter': true,
    'Dog': true,
    'Bark': true,
    'Cough': true,
    'Throat clearing': true,
    'Applause': true,
    'Chatter': true,
    'Knock': true,
    'Silence': true,
    'White noise': true,
    'Hubbub, speech noise, speech babble': true
  };

  var state = {
    status: 'idle',
    errorMessage: '',
    classifier: null,
    mockFn: null,
    loadPromise: null
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function safeNum(v, fb) {
    return typeof v === 'number' && Number.isFinite(v) ? v : (fb || 0);
  }

  function isFileProtocol() {
    return Boolean(root.location && root.location.protocol === 'file:');
  }

  function resampleTo16k(samples, sampleRate) {
    var sr = Math.max(8000, Number(sampleRate) || 44100);
    var src = samples;
    if (!src || src.length === 0) return new Float32Array(15600);

    var maxSrcLen = Math.round(sr * 3.0);
    if (src.length > maxSrcLen) {
      var bestIdx = 0;
      var bestAbs = 0;
      var step = Math.max(1, Math.floor(src.length / 4000));
      for (var s = 0; s < src.length; s += step) {
        var av = Math.abs(src[s]);
        if (av > bestAbs) {
          bestAbs = av;
          bestIdx = s;
        }
      }
      var start = Math.max(0, Math.min(src.length - maxSrcLen, bestIdx - Math.floor(maxSrcLen * 0.45)));
      src = src.subarray(start, start + maxSrcLen);
    }

    var out;
    if (sr === 16000) {
      out = src instanceof Float32Array ? src : new Float32Array(src);
    } else {
      var outLen = Math.max(1, Math.round((src.length * 16000) / sr));
      out = new Float32Array(outLen);
      var ratio = src.length / outLen;
      for (var i = 0; i < outLen; i++) {
        var fIdx = i * ratio;
        var i0 = Math.floor(fIdx);
        var i1 = Math.min(src.length - 1, i0 + 1);
        var frac = fIdx - i0;
        out[i] = src[i0] * (1 - frac) + src[i1] * frac;
      }
    }

    if (out.length < 15600) {
      var padded = new Float32Array(15600);
      var off = Math.floor((15600 - out.length) / 2);
      padded.set(out, off);
      return padded;
    }
    return out;
  }

  function summarizeCategories(windowResults) {
    var maxByName = {};
    var arr = Array.isArray(windowResults) ? windowResults : (windowResults ? [windowResults] : []);

    for (var w = 0; w < arr.length; w++) {
      var win = arr[w];
      var heads = win && Array.isArray(win.classifications) ? win.classifications : [];
      var cats = heads[0] && Array.isArray(heads[0].categories) ? heads[0].categories : [];
      for (var c = 0; c < cats.length; c++) {
        var cat = cats[c];
        if (!cat) continue;
        var cname = String(cat.categoryName || cat.displayName || '').trim();
        if (!cname) continue;
        var sc = clamp(safeNum(cat.score, 0), 0, 1);
        if (typeof maxByName[cname] !== 'number' || sc > maxByName[cname]) {
          maxByName[cname] = sc;
        }
      }
    }

    var ranked = Object.keys(maxByName)
      .map(function (name) {
        return { name: name, score: Number(maxByName[name].toFixed(4)) };
      })
      .sort(function (a, b) {
        return b.score - a.score;
      });

    var topDistractor = null;
    for (var i = 0; i < ranked.length; i++) {
      if (DISTRACTOR_CLASSES[ranked[i].name]) {
        topDistractor = ranked[i];
        break;
      }
    }

    return {
      fartScore: Number(clamp(safeNum(maxByName['Fart'], 0), 0, 1).toFixed(4)),
      belchScore: Number(clamp(safeNum(maxByName['Belch, eructation'], 0), 0, 1).toFixed(4)),
      topDistractor: topDistractor,
      topCategories: ranked.slice(0, 4)
    };
  }

  function normalizeResultObject(rawRes, inferMs, sourceTag) {
    if (!rawRes) return null;
    var summary;
    if (Array.isArray(rawRes) || (rawRes.classifications && Array.isArray(rawRes.classifications))) {
      summary = summarizeCategories(rawRes);
    } else if (Array.isArray(rawRes.categories)) {
      summary = summarizeCategories([{ classifications: [{ categories: rawRes.categories }] }]);
    } else {
      var topCats = Array.isArray(rawRes.topCategories) ? rawRes.topCategories.slice(0, 4) : [];
      var topDist = rawRes.topDistractor || null;
      if (!topDist && topCats.length > 0) {
        for (var i = 0; i < topCats.length; i++) {
          if (DISTRACTOR_CLASSES[topCats[i].name]) {
            topDist = topCats[i];
            break;
          }
        }
      }
      summary = {
        fartScore: Number(clamp(safeNum(rawRes.fartScore, 0), 0, 1).toFixed(4)),
        belchScore: Number(clamp(safeNum(rawRes.belchScore, 0), 0, 1).toFixed(4)),
        topDistractor: topDist,
        topCategories: topCats
      };
    }

    return {
      ready: true,
      source: sourceTag || 'yamnet',
      fartScore: summary.fartScore,
      belchScore: summary.belchScore,
      topDistractor: summary.topDistractor,
      topCategories: summary.topCategories,
      inferMs: Number(Math.max(0, inferMs).toFixed(1))
    };
  }

  async function load(opts) {
    opts = opts || {};
    if (typeof state.mockFn === 'function') {
      state.status = 'mock';
      state.errorMessage = '';
      return { ok: true, status: 'mock', error: '' };
    }
    if (state.classifier && state.status === 'ready') {
      return { ok: true, status: 'ready', error: '' };
    }
    if (isFileProtocol()) {
      state.status = 'offline';
      state.errorMessage = 'Open via TEST/Launch TEST Lab.bat (http://localhost:3000/TEST/) to load YAMNet WASM.';
      return { ok: false, status: 'offline', error: state.errorMessage };
    }
    if (state.loadPromise) return state.loadPromise;

    state.status = 'loading';
    state.errorMessage = '';

    var esmUrl = opts.esmUrl || ESM_URL;
    var wasmUrl = opts.wasmUrl || WASM_URL;
    var modelUrl = opts.modelUrl || MODEL_URL;

    state.loadPromise = (async function () {
      try {
        var mod = await import(esmUrl);
        if (!mod || !mod.FilesetResolver || !mod.AudioClassifier) {
          throw new Error('MediaPipe Tasks Audio module missing exports');
        }
        var fileset = await mod.FilesetResolver.forAudioTasks(wasmUrl);
        var cls = await mod.AudioClassifier.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath: modelUrl
          },
          maxResults: 12
        });
        state.classifier = cls;
        state.status = 'ready';
        state.errorMessage = '';
        return { ok: true, status: 'ready', error: '' };
      } catch (err) {
        state.classifier = null;
        state.status = 'error';
        state.errorMessage = err && err.message ? err.message : String(err || 'YAMNet load failed');
        state.loadPromise = null;
        return { ok: false, status: 'error', error: state.errorMessage };
      }
    })();

    return state.loadPromise;
  }

  function classifySamples(samples, sampleRate) {
    if (!samples || !samples.length) return null;
    if (typeof state.mockFn !== 'function' && (!state.classifier || state.status !== 'ready')) {
      return null;
    }

    var t0 = (root.performance && typeof root.performance.now === 'function') ? root.performance.now() : Date.now();
    try {
      if (typeof state.mockFn === 'function') {
        var mockOut = state.mockFn(samples, Math.max(8000, Number(sampleRate) || 44100));
        var tMock = ((root.performance && typeof root.performance.now === 'function') ? root.performance.now() : Date.now()) - t0;
        return normalizeResultObject(mockOut, tMock, 'mock');
      }
      var pcm16k = resampleTo16k(samples, sampleRate);
      var rawResults = state.classifier.classify(pcm16k, 16000);
      var tElapsed = ((root.performance && typeof root.performance.now === 'function') ? root.performance.now() : Date.now()) - t0;
      return normalizeResultObject(rawResults, tElapsed, 'yamnet');
    } catch (err) {
      return null;
    }
  }

  function setMockClassifier(fn) {
    if (typeof fn === 'function') {
      state.mockFn = fn;
      state.status = 'mock';
      state.errorMessage = '';
    } else {
      state.mockFn = null;
      state.status = state.classifier ? 'ready' : (isFileProtocol() ? 'offline' : 'idle');
      state.errorMessage = '';
    }
  }

  function getStatus() {
    return {
      status: state.status,
      errorMessage: state.errorMessage,
      isFileProtocol: isFileProtocol(),
      ready: Boolean(state.mockFn || (state.classifier && state.status === 'ready'))
    };
  }

  TootTestLab.YamnetEngine = {
    ESM_URL: ESM_URL,
    WASM_URL: WASM_URL,
    MODEL_URL: MODEL_URL,
    DISTRACTOR_CLASSES: DISTRACTOR_CLASSES,
    load: load,
    classifySamples: classifySamples,
    setMockClassifier: setMockClassifier,
    getStatus: getStatus
  };
})(typeof window !== 'undefined' ? window : globalThis);
