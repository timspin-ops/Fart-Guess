(function (root) {
  'use strict';

  var TootApp = (root.TootApp = root.TootApp || {});

  var audioCtx = null;
  var audioUnlocked = false;
  var audioSessionMode = '';
  var nativePlaybackPrimed = false;
  var htmlAudioShield = null;
  var htmlAudioShieldUnlocked = false;
  var unlockListenersBound = false;
  var activeChannels = new Map();
  var seqGeneration = 0;
  var recState = null;
  var autoDetectState = null;
  var micTestState = null;
  var warmStream = null;
  var warmDeviceId = null;
  var warmSourceNode = null;
  var warmSourceCtx = null;
  var selectedDeviceId = '';
  var micBoost = 2.0;
  var startingRecording = false;
  var startingAutoDetect = false;
  var warmingMic = false;

  function isContextRunning(ctx) {
    return Boolean(ctx && ctx.state === 'running');
  }

  function isCapacitorShell() {
    return (
      typeof root !== 'undefined' &&
      Boolean(root.location && (root.location.protocol === 'capacitor:' || root.location.protocol === 'ionic:'))
    );
  }

  function getNativeAudioSession() {
    try {
      return (
        (root.Capacitor && root.Capacitor.Plugins && root.Capacitor.Plugins.TootAudioSession) ||
        null
      );
    } catch (e) {
      return null;
    }
  }

  function hasAudioSession() {
    // Always use navigator.audioSession when WebKit provides it (iOS 16.4+ WKWebView & Safari),
    // because WKWebView runs Web Audio in an isolated GPU Process that ignores native AppDelegate AVAudioSession!
    return typeof navigator !== 'undefined' && Boolean(navigator && navigator.audioSession);
  }

  function hasLiveMicTrack() {
    return Boolean(warmingMic || isRecordingOrStarting() || isMicTesting() || isStreamLive(warmStream));
  }

  // Build a REAL 100ms (800-sample, 8kHz 16-bit PCM) silent WAV Blob URL so iOS WKWebView's
  // isolated GPU Process actually renders a media buffer and exits silent-switch Ambient mode.
  var silentWavUrl = null;
  function getSilentWavUrl() {
    if (silentWavUrl) return silentWavUrl;
    try {
      var numSamples = 800;
      var byteLen = 44 + numSamples * 2;
      var buf = new ArrayBuffer(byteLen);
      var view = new DataView(buf);
      function writeStr(off, s) {
        for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
      }
      writeStr(0, 'RIFF');
      view.setUint32(4, byteLen - 8, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true); // PCM
      view.setUint16(22, 1, true); // mono
      view.setUint32(24, 8000, true); // 8kHz
      view.setUint32(28, 16000, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, numSamples * 2, true);
      var blob = new Blob([buf], { type: 'audio/wav' });
      silentWavUrl = URL.createObjectURL(blob);
      return silentWavUrl;
    } catch (e) {
      return null;
    }
  }

  function triggerHtmlAudioShield() {
    if (htmlAudioShieldUnlocked || typeof document === 'undefined' || !document.createElement) return;
    try {
      var url = getSilentWavUrl();
      if (!url) return;
      if (!htmlAudioShield) {
        htmlAudioShield = document.createElement('audio');
        htmlAudioShield.setAttribute('playsinline', '');
        htmlAudioShield.setAttribute('webkit-playsinline', '');
        htmlAudioShield.preload = 'auto';
        htmlAudioShield.src = url;
      }
      htmlAudioShield.currentTime = 0;
      var p = htmlAudioShield.play();
      if (p && typeof p.then === 'function') {
        p.then(function () {
          htmlAudioShieldUnlocked = true;
        }).catch(function () {});
      } else {
        htmlAudioShieldUnlocked = true;
      }
    } catch (e) {}
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        htmlAudioShieldUnlocked = false;
        nativePlaybackPrimed = false;
        if (audioCtx && audioCtx.state !== 'running') {
          try { audioCtx.resume().catch(function () {}); } catch (e) {}
        }
      }
    });
  }

  function configureAudioSession(mode) {
    var changed = false;
    // 1. Update WebKit GPU-process audioSession (critical for iOS WKWebView playback + Silent switch bypass)
    if (hasAudioSession()) {
      if (!(mode === 'playback' && hasLiveMicTrack())) {
        var cur = '';
        try {
          cur = navigator.audioSession.type || audioSessionMode || '';
        } catch (e0) {
          cur = audioSessionMode || '';
        }
        if (cur !== mode) {
          try {
            navigator.audioSession.type = mode;
            audioSessionMode = navigator.audioSession.type || mode;
            changed = true;
          } catch (e) {}
        } else {
          audioSessionMode = mode;
        }
      }
    }
    // 2. Also sync native iOS AVAudioSession when releasing mic back to playback
    var nativeSess = getNativeAudioSession();
    if (nativeSess && mode === 'playback' && !hasLiveMicTrack() && typeof nativeSess.setPlayback === 'function') {
      try {
        nativeSess.setPlayback().then(function () {
          nativePlaybackPrimed = true;
        }).catch(function () {});
      } catch (e1) {}
    }
    return changed;
  }

  function prepareForCapture() {
    if (!hasAudioSession()) return false;
    try {
      configureAudioSession('play-and-record');
      if (navigator.audioSession.type === 'play-and-record') return true;
    } catch (e) {}
    return configureAudioSession('auto');
  }

  function ensureNativePlaybackSession() {
    if (!isRecordingOrStarting() && !isMicTesting() && !warmingMic && isStreamLive(warmStream)) {
      releaseMicStream();
    }
    if (!hasLiveMicTrack()) {
      if (hasAudioSession()) {
        try {
          if (navigator.audioSession.type !== 'playback') {
            navigator.audioSession.type = 'playback';
            audioSessionMode = navigator.audioSession.type || 'playback';
          }
        } catch (e) {}
      }
      var nativeSess = getNativeAudioSession();
      if (nativeSess && !nativePlaybackPrimed && typeof nativeSess.setPlayback === 'function') {
        return new Promise(function (resolve) {
          var done = false;
          function fin() {
            if (done) return;
            done = true;
            resolve();
          }
          var t = setTimeout(fin, 260);
          try {
            nativeSess.setPlayback().then(function () {
              nativePlaybackPrimed = true;
              clearTimeout(t);
              fin();
            }).catch(function () {
              clearTimeout(t);
              fin();
            });
          } catch (e1) {
            clearTimeout(t);
            fin();
          }
        });
      }
    }
    return Promise.resolve();
  }

  function restorePlaybackSession() {
    if (isRecordingOrStarting() || isMicTesting() || warmingMic) return false;
    if ((hasAudioSession() || isCapacitorShell()) && isStreamLive(warmStream)) {
      releaseMicStream();
      return true;
    }
    return configureAudioSession('playback');
  }

  function bindAudioStateChange(ctx) {
    if (!ctx || ctx._tootStateBound || typeof ctx.addEventListener !== 'function') return;
    ctx._tootStateBound = true;
    ctx.addEventListener('statechange', function () {
      if (ctx.state === 'running') {
        audioUnlocked = true;
      } else {
        audioUnlocked = false;
      }
    });
  }

  function unlockAudio() {
    if (!audioCtx) {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      if (!Ctx) return null;
      audioCtx = new Ctx();
      bindAudioStateChange(audioCtx);
    }
    if (!hasLiveMicTrack()) {
      configureAudioSession('playback');
      triggerHtmlAudioShield();
    }
    if (!isContextRunning(audioCtx)) {
      try {
        var resumeP = audioCtx.resume();
        if (resumeP && typeof resumeP.then === 'function') {
          resumeP
            .then(function () {
              if (audioCtx && audioCtx.state === 'running') audioUnlocked = true;
            })
            .catch(function () {});
        }
      } catch (e) {}
    }
    if (!audioUnlocked || !isContextRunning(audioCtx)) {
      try {
        var silentBuf = audioCtx.createBuffer(1, 1, 22050);
        var silentSrc = audioCtx.createBufferSource();
        silentSrc.buffer = silentBuf;
        silentSrc.connect(audioCtx.destination);
        silentSrc.start(0);
        if (isContextRunning(audioCtx)) {
          audioUnlocked = true;
        }
      } catch (e) {}
    }
    return audioCtx;
  }

  function installGestureUnlockListeners() {
    if (unlockListenersBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    unlockListenersBound = true;
    var onGesture = function () {
      if (!audioCtx || !audioUnlocked || !isContextRunning(audioCtx)) {
        unlockAudio();
      }
    };
    ['touchstart', 'pointerdown', 'click', 'keydown'].forEach(function (evt) {
      document.addEventListener(evt, onGesture, { passive: true, capture: true });
    });
  }
  installGestureUnlockListeners();

  function ensureContext() {
    if (!audioCtx) {
      var Ctx = root.AudioContext || root.webkitAudioContext;
      if (!Ctx) {
        throw new Error('Web Audio API is not supported in this browser.');
      }
      audioCtx = new Ctx();
      bindAudioStateChange(audioCtx);
    }
    if (!hasLiveMicTrack()) {
      configureAudioSession('playback');
    }
    if (audioCtx.state !== 'running') {
      return audioCtx.resume().then(function () {
        if (audioCtx && audioCtx.state === 'running') audioUnlocked = true;
        return audioCtx;
      });
    }
    audioUnlocked = true;
    return Promise.resolve(audioCtx);
  }

  function getDecodeContext() {
    if (audioCtx) return audioCtx;
    var OfflineCtx = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    if (OfflineCtx) {
      try {
        return new OfflineCtx(1, 1, 44100);
      } catch (e) {}
    }
    var Ctx = root.AudioContext || root.webkitAudioContext;
    if (Ctx) {
      audioCtx = new Ctx();
      bindAudioStateChange(audioCtx);
      return audioCtx;
    }
    throw new Error('Web Audio API is not supported in this browser.');
  }

  function decodeAudioBytes(arrayBuffer) {
    if (!arrayBuffer || !arrayBuffer.byteLength) {
      return Promise.reject(new Error('Empty audio buffer.'));
    }
    var ctx;
    try {
      ctx = getDecodeContext();
    } catch (err) {
      return Promise.reject(err);
    }
    var copy = arrayBuffer.slice(0);
    return new Promise(function (resolve, reject) {
      var settled = false;
      function onOk(audioBuf) {
        if (settled) return;
        settled = true;
        resolve(audioBuf);
      }
      function onErr(err) {
        if (settled) return;
        settled = true;
        reject(err || new Error('Failed to decode audio data.'));
      }
      try {
        var maybePromise = ctx.decodeAudioData(copy, onOk, onErr);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(onOk, onErr);
        }
      } catch (err) {
        onErr(err);
      }
    });
  }

  function samplesToAudioBuffer(ctx, samples, sampleRate) {
    var sr = sampleRate || ctx.sampleRate || 44100;
    var len = Math.max(1, samples ? samples.length : 0);
    var buf = ctx.createBuffer(1, len, sr);
    if (samples && samples.length > 0) {
      buf.getChannelData(0).set(samples);
    }
    return buf;
  }

  function audioBufferToMono(audioBuffer) {
    var chCount = audioBuffer.numberOfChannels;
    var len = audioBuffer.length;
    var mono = new Float32Array(len);
    if (chCount === 1) {
      mono.set(audioBuffer.getChannelData(0));
      return { samples: mono, sampleRate: audioBuffer.sampleRate };
    }
    for (var ch = 0; ch < chCount; ch++) {
      var data = audioBuffer.getChannelData(ch);
      for (var i = 0; i < len; i++) {
        mono[i] += data[i] / chCount;
      }
    }
    return { samples: mono, sampleRate: audioBuffer.sampleRate };
  }

  function stopChannel(channel) {
    var entry = activeChannels.get(channel);
    if (!entry) return;
    entry.stopped = true;
    if (entry.rafId) {
      cancelAnimationFrame(entry.rafId);
      entry.rafId = null;
    }
    try {
      if (entry.audioEl) {
        entry.audioEl.onended = null;
        entry.audioEl.onerror = null;
        entry.audioEl.pause();
        entry.audioEl.src = '';
        if (entry.blobUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
          URL.revokeObjectURL(entry.blobUrl);
        }
      } else {
        entry.source.onended = null;
        entry.source.stop();
        entry.source.disconnect();
        entry.gain.disconnect();
      }
    } catch (e) {
      // Ignore already stopped sources
    }
    activeChannels.delete(channel);
    if (entry.onEnded) {
      try {
        entry.onEnded(true);
      } catch (err) {
        // Ignore callback error
      }
    }
  }

  function stopAll() {
    seqGeneration++;
    var keys = Array.from(activeChannels.keys());
    for (var i = 0; i < keys.length; i++) {
      stopChannel(keys[i]);
    }
  }

  function setActiveRate(channel, rate) {
    var entry = activeChannels.get(channel);
    if (!entry || entry.stopped) return;
    var clamped = Math.max(0.25, Math.min(2.5, Number(rate) || 1.0));
    entry.rate = clamped;
    try {
      entry.source.playbackRate.setValueAtTime(clamped, entry.ctx.currentTime);
    } catch (e) {
      entry.source.playbackRate.value = clamped;
    }
  }

  function isPlaying(channel) {
    if (channel) return activeChannels.has(channel);
    return activeChannels.size > 0;
  }

  function samplesToWavBlobUrl(samples, sampleRate, gainScale) {
    var sr = Math.round(sampleRate || 44100);
    var len = samples.length;
    var g = typeof gainScale === 'number' ? gainScale : 0.95;
    var byteLen = 44 + len * 2;
    var buf = new ArrayBuffer(byteLen);
    var view = new DataView(buf);
    function ws(off, s) {
      for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    }
    ws(0, 'RIFF');
    view.setUint32(4, byteLen - 8, true);
    ws(8, 'WAVE');
    ws(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    ws(36, 'data');
    view.setUint32(40, len * 2, true);
    var off = 44;
    for (var i = 0; i < len; i++) {
      var v = samples[i] * g;
      if (v > 1) v = 1;
      else if (v < -1) v = -1;
      view.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      off += 2;
    }
    var blob = new Blob([buf], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }

  function playViaHtmlAudio(samples, sampleRate, opts) {
    var channel = opts.channel || 'solo';
    var rate = Math.max(0.25, Math.min(2.5, Number(opts.playbackRate) || 1.0));
    var requestedOffsetSec = Math.max(0, Number(opts.offsetSec) || 0);
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    var onEnded = typeof opts.onEnded === 'function' ? opts.onEnded : null;
    var durationSec = samples.length / (sampleRate || 44100);
    var blobUrl = samplesToWavBlobUrl(samples, sampleRate, typeof opts.gain === 'number' ? opts.gain : 0.95);
    var audioEl = document.createElement('audio');
    audioEl.setAttribute('playsinline', '');
    audioEl.setAttribute('webkit-playsinline', '');
    audioEl.preload = 'auto';
    audioEl.playbackRate = rate;
    audioEl.src = blobUrl;

    var entry = {
      audioEl: audioEl,
      blobUrl: blobUrl,
      rate: rate,
      durationSec: durationSec,
      rafId: null,
      stopped: false,
      onEnded: onEnded
    };
    activeChannels.set(channel, entry);

    function finishHtml(wasErr) {
      if (entry.stopped) return;
      entry.stopped = true;
      if (entry.rafId) {
        cancelAnimationFrame(entry.rafId);
        entry.rafId = null;
      }
      activeChannels.delete(channel);
      try { URL.revokeObjectURL(blobUrl); } catch (e) {}
      if (!wasErr && onProgress) onProgress(1);
      if (onEnded) onEnded(false);
    }

    function tickHtml() {
      if (entry.stopped || !activeChannels.has(channel)) return;
      var t = audioEl.currentTime || 0;
      var prog = durationSec > 0 ? Math.min(1, t / durationSec) : 1;
      if (onProgress) onProgress(prog);
      if (!audioEl.ended && prog < 1) {
        entry.rafId = requestAnimationFrame(tickHtml);
      }
    }

    audioEl.onended = function () { finishHtml(false); };
    audioEl.onerror = function () { finishHtml(true); };

    if (requestedOffsetSec > 0.01) {
      try { audioEl.currentTime = Math.min(requestedOffsetSec, Math.max(0, durationSec - 0.02)); } catch (e) {}
    }

    var p = audioEl.play();
    if (onProgress) {
      onProgress(durationSec > 0 ? Math.min(1, requestedOffsetSec / durationSec) : 0);
      entry.rafId = requestAnimationFrame(tickHtml);
    }
    if (p && typeof p.then === 'function') {
      return p;
    }
    return Promise.resolve();
  }

  /**
   * Play mono Float32Array samples with real-time playbackRate & progress tracking.
   */
  function playSound(samples, sampleRate, opts) {
    opts = opts || {};
    if (!samples || samples.length === 0) {
      if (opts.onEnded) opts.onEnded(false);
      return Promise.resolve();
    }

    var channel = opts.channel || 'solo';
    var rate = Math.max(0.25, Math.min(2.5, Number(opts.playbackRate) || 1.0));
    var requestedOffsetSec = Math.max(0, Number(opts.offsetSec) || 0);
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
    var onEnded = typeof opts.onEnded === 'function' ? opts.onEnded : null;

    stopChannel(channel);

    // On Capacitor iOS, play standard audio directly through HTML5 <audio> (AVPlayer media route)
    // so playback NEVER drops out or goes silent in WKWebView's isolated Web Audio GPU Process!
    if (
      isCapacitorShell() &&
      !opts.lowpassHz &&
      typeof document !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      return ensureNativePlaybackSession().then(function () {
        return playViaHtmlAudio(samples, sampleRate, opts);
      }).catch(function () {
        stopChannel(channel);
        return ensureContext().then(function (ctx) {
          var audioBuf = samplesToAudioBuffer(ctx, samples, sampleRate);
          var src = ctx.createBufferSource();
          src.buffer = audioBuf;
          src.playbackRate.value = rate;
          src.connect(ctx.destination);
          src.start(0, requestedOffsetSec);
          if (onEnded) src.onended = function () { onEnded(false); };
        });
      });
    }

    var sessionChanged = false;
    if (hasAudioSession() && !isRecordingOrStarting() && !isMicTesting() && !warmingMic) {
      if (isStreamLive(warmStream)) {
        releaseMicStream();
        sessionChanged = true;
      }
      if (configureAudioSession('playback')) {
        sessionChanged = true;
      }
    }

    try {
      unlockAudio();
    } catch (e) {}

    function startOnContext(ctx) {
      var audioBuf = samplesToAudioBuffer(ctx, samples, sampleRate);
      var source = ctx.createBufferSource();
      source.buffer = audioBuf;
      source.playbackRate.value = rate;

      var gain = ctx.createGain();
      gain.gain.value = typeof opts.gain === 'number' ? opts.gain : 0.95;

      var filterNode = null;
      if (
        typeof opts.lowpassHz === 'number' &&
        opts.lowpassHz > 0 &&
        opts.lowpassHz < 20000 &&
        typeof ctx.createBiquadFilter === 'function'
      ) {
        filterNode = ctx.createBiquadFilter();
        filterNode.type = 'lowpass';
        filterNode.frequency.value = Math.max(80, Math.min(20000, opts.lowpassHz));
        filterNode.Q.value = typeof opts.filterQ === 'number' ? opts.filterQ : 0.7;
        source.connect(filterNode);
        filterNode.connect(gain);
      } else {
        source.connect(gain);
      }
      gain.connect(ctx.destination);

      var durationSec = audioBuf.duration;
      var startOffset = Math.min(requestedOffsetSec, Math.max(0, durationSec - 0.01));
      var entry = {
        ctx: ctx,
        source: source,
        gain: gain,
        rate: rate,
        durationSec: durationSec,
        playedAudioSec: startOffset,
        lastPerfMs: performance.now(),
        rafId: null,
        stopped: false,
        resumeRetried: false,
        onEnded: onEnded
      };

      activeChannels.set(channel, entry);

      function tick(nowMs) {
        if (entry.stopped || !activeChannels.has(channel)) return;
        if (entry.ctx && entry.ctx.state !== 'running') {
          entry.lastPerfMs = nowMs;
          if (!entry.resumeRetried && typeof entry.ctx.resume === 'function') {
            entry.resumeRetried = true;
            try {
              var rp = entry.ctx.resume();
              if (rp && typeof rp.catch === 'function') rp.catch(function () {});
            } catch (err) {}
          }
          entry.rafId = requestAnimationFrame(tick);
          return;
        }
        var dt = Math.max(0, (nowMs - entry.lastPerfMs) / 1000);
        entry.lastPerfMs = nowMs;
        entry.playedAudioSec += dt * entry.rate;
        var progress = durationSec > 0 ? Math.min(1, entry.playedAudioSec / durationSec) : 1;
        if (onProgress) {
          onProgress(progress);
        }
        if (progress < 1) {
          entry.rafId = requestAnimationFrame(tick);
        }
      }

      source.onended = function () {
        if (entry.stopped) return;
        entry.stopped = true;
        if (entry.rafId) {
          cancelAnimationFrame(entry.rafId);
          entry.rafId = null;
        }
        activeChannels.delete(channel);
        if (onProgress) onProgress(1);
        if (onEnded) onEnded(false);
      };

      source.start(0, startOffset);
      if (onProgress) {
        onProgress(durationSec > 0 ? Math.min(1, startOffset / durationSec) : 0);
        entry.rafId = requestAnimationFrame(tick);
      }
    }

    if (!sessionChanged && audioCtx && isContextRunning(audioCtx) && (!getNativeAudioSession() || nativePlaybackPrimed || hasLiveMicTrack())) {
      startOnContext(audioCtx);
      return Promise.resolve();
    }

    var nativeSess = getNativeAudioSession();
    var nativePrep =
      nativeSess && !hasLiveMicTrack() && !nativePlaybackPrimed && typeof nativeSess.setPlayback === 'function'
        ? nativeSess
            .setPlayback()
            .then(function () {
              nativePlaybackPrimed = true;
              audioSessionMode = 'playback';
            })
            .catch(function () {})
        : Promise.resolve();

    return nativePrep
      .then(function () {
        return ensureContext();
      })
      .then(function (ctx) {
        if (ctx && ctx.state !== 'running' && typeof ctx.resume === 'function') {
          return ctx.resume().then(function () { return ctx; }).catch(function () { return ctx; });
        }
        return ctx;
      })
      .then(startOnContext);
  }

  /**
   * Play an array of { samples, sampleRate, playbackRate, channel, onProgress, onEnded } sequentially.
   */
  function playSequence(items, pauseMs) {
    stopAll();
    var myGen = ++seqGeneration;
    var pause = typeof pauseMs === 'number' ? pauseMs : 280;

    function step(idx) {
      if (myGen !== seqGeneration || idx >= items.length) {
        return Promise.resolve();
      }
      var item = items[idx];
      return new Promise(function (resolve) {
        var settled = false;
        playSound(item.samples, item.sampleRate, {
          playbackRate: item.playbackRate || 1.0,
          channel: item.channel || 'seq_' + idx,
          onProgress: item.onProgress,
          onEnded: function (wasCancelled) {
            if (item.onEnded) item.onEnded(wasCancelled);
            if (settled) return;
            settled = true;
            if (wasCancelled || myGen !== seqGeneration) {
              resolve();
              return;
            }
            if (idx + 1 < items.length && pause > 0) {
              setTimeout(function () {
                step(idx + 1).then(resolve);
              }, pause);
            } else {
              step(idx + 1).then(resolve);
            }
          }
        }).catch(function () {
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      });
    }

    return step(0);
  }

  /**
   * Play multiple sounds simultaneously (Overlay comparison).
   */
  function playSimultaneous(items) {
    stopAll();
    var promises = items.map(function (item, idx) {
      return new Promise(function (resolve) {
        playSound(item.samples, item.sampleRate, {
          playbackRate: item.playbackRate || 1.0,
          channel: item.channel || 'sim_' + idx,
          gain: typeof item.gain === 'number' ? item.gain : 0.72,
          onProgress: item.onProgress,
          onEnded: function (wasCancelled) {
            if (item.onEnded) item.onEnded(wasCancelled);
            resolve();
          }
        }).catch(function () {
          resolve();
        });
      });
    });
    return Promise.all(promises);
  }

  function setSelectedDevice(deviceId) {
    var nextId = deviceId || '';
    if (nextId !== warmDeviceId) {
      releaseMicStream();
    }
    selectedDeviceId = nextId;
  }

  function getSelectedDevice() {
    return selectedDeviceId;
  }

  function setMicBoost(gain) {
    var g = Number(gain);
    if (!Number.isFinite(g)) g = 1.0;
    micBoost = Math.max(0.5, Math.min(6.0, g));
    if (micTestState && micTestState.inputGain) {
      micTestState.inputGain.gain.value = micBoost;
    }
    if (recState && recState.inputGain) {
      recState.inputGain.gain.value = micBoost;
    }
    if (autoDetectState && autoDetectState.inputGain) {
      autoDetectState.inputGain.gain.value = micBoost;
    }
  }

  function getMicBoost() {
    return micBoost;
  }

  function listInputDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return Promise.resolve([]);
    }
    return navigator.mediaDevices
      .enumerateDevices()
      .then(function (devices) {
        var inputs = [];
        for (var i = 0; i < devices.length; i++) {
          if (devices[i].kind === 'audioinput') {
            inputs.push({
              deviceId: devices[i].deviceId,
              label: devices[i].label || ''
            });
          }
        }
        return inputs;
      })
      .catch(function () {
        return [];
      });
  }

  function buildAudioConstraints(deviceId) {
    var audio = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: true
    };
    if (deviceId) {
      audio.deviceId = { exact: deviceId };
    }
    return audio;
  }

  function mapMicError(err) {
    var isFile = root.location && root.location.protocol === 'file:';
    if (!err) return new Error('Could not access microphone.');
    var name = err.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return new Error(
        isFile
          ? 'Microphone blocked on file:// page. Start "Launch Toot Match.bat" (or node server.js) and open http://localhost:3000/'
          : isCapacitorShell()
          ? 'Microphone permission denied. Open iPhone Settings → Guess The Fart → Microphone and enable access, then try again.'
          : 'Microphone permission denied. Click the lock/mic icon in your browser address bar and allow Microphone access.'
      );
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return new Error('No microphone found. Plug in or enable a microphone in Windows Sound settings, or pick another Mic above.');
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return new Error('Microphone is busy or blocked by Windows privacy settings / another app.');
    }
    if (name === 'InvalidStateError' || /audio\s*session|compatible\s+with\s+audio\s+capture/i.test(err.message || '')) {
      return new Error('iOS AudioSession conflicted with microphone capture. Tap Record again or check Safari microphone permissions.');
    }
    return new Error(err.message || 'Could not access microphone.');
  }

  function isStreamLive(stream) {
    if (!stream || !stream.active) return false;
    var tracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
    for (var i = 0; i < tracks.length; i++) {
      if (tracks[i].readyState === 'live') return true;
    }
    return false;
  }

  function releaseMicStream(opts) {
    opts = opts || {};
    if (micTestState && micTestState.active) {
      stopMicTest();
    }
    if (autoDetectState && autoDetectState.active) {
      stopAutoDetect(true);
    }
    if (warmSourceNode) {
      try { warmSourceNode.disconnect(); } catch (e) {}
    }
    if (warmStream) {
      try {
        warmStream.getTracks().forEach(function (t) { t.stop(); });
      } catch (e) {}
    }
    warmStream = null;
    warmDeviceId = null;
    warmSourceNode = null;
    warmSourceCtx = null;
    if (!opts.keepSessionForCapture && !warmingMic && !isRecordingOrStarting() && !isMicTesting()) {
      configureAudioSession('playback');
    }
  }

  function getOrCreateSourceNode(ctx, stream) {
    if (stream === warmStream && warmSourceNode && warmSourceCtx === ctx) {
      return warmSourceNode;
    }
    var node = ctx.createMediaStreamSource(stream);
    if (stream === warmStream) {
      warmSourceNode = node;
      warmSourceCtx = ctx;
    }
    return node;
  }

  function hasWarmMic() {
    return isStreamLive(warmStream) && warmDeviceId === (selectedDeviceId || '');
  }

  function warmMic() {
    warmingMic = true;
    prepareForCapture();
    return ensureContext()
      .then(function () {
        return openMicStream(selectedDeviceId);
      })
      .then(function () {
        warmingMic = false;
        return true;
      })
      .catch(function (err) {
        warmingMic = false;
        if (!isRecordingOrStarting() && !isMicTesting()) {
          configureAudioSession('playback');
        }
        throw err;
      });
  }

  function openMicStream(deviceId) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      var isFile = root.location && root.location.protocol === 'file:';
      return Promise.reject(
        new Error(
          isFile
            ? 'Microphone requires http://localhost:3000/ (not file://). Double-click "Launch Toot Match.bat" or run "node server.js".'
            : 'Microphone API unavailable in this browser. Open http://localhost:3000/ in Chrome, Edge, or Safari.'
        )
      );
    }

    var targetId = deviceId || '';
    prepareForCapture();
    if (warmStream && warmDeviceId === targetId && isStreamLive(warmStream)) {
      return Promise.resolve(warmStream);
    }

    releaseMicStream({ keepSessionForCapture: true });
    prepareForCapture();
    var nativeSess = getNativeAudioSession();
    var prepPromise =
      nativeSess && typeof nativeSess.setPlayAndRecord === 'function'
        ? nativeSess.setPlayAndRecord().then(function (res) {
            nativePlaybackPrimed = false;
            if (res && res.granted === false) {
              var permErr = new Error('Microphone permission denied');
              permErr.name = 'NotAllowedError';
              throw permErr;
            }
            audioSessionMode = 'play-and-record';
            return true;
          })
        : Promise.resolve(true);

    var primary = { audio: buildAudioConstraints(deviceId) };
    return prepPromise
      .then(function () {
        prepareForCapture();
        return navigator.mediaDevices
          .getUserMedia(primary)
          .catch(function (err) {
            if (err && (err.name === 'InvalidStateError' || /audio\s*session|compatible\s+with\s+audio\s+capture/i.test(err.message || ''))) {
              if (hasAudioSession()) {
                try {
                  navigator.audioSession.type = navigator.audioSession.type === 'auto' ? 'play-and-record' : 'auto';
                  audioSessionMode = navigator.audioSession.type;
                } catch (eSess) {}
              }
              return navigator.mediaDevices.getUserMedia(primary).catch(function () {
                prepareForCapture();
                return navigator.mediaDevices.getUserMedia({ audio: true });
              });
            }
            if (err && (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError')) {
              var fallback = deviceId ? { audio: { deviceId: { exact: deviceId } } } : { audio: true };
              return navigator.mediaDevices.getUserMedia(fallback).catch(function () {
                return navigator.mediaDevices.getUserMedia({ audio: true });
              });
            }
            throw err;
          });
      })
      .then(function (stream) {
        warmStream = stream;
        warmDeviceId = targetId;
        var tracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
        for (var i = 0; i < tracks.length; i++) {
          tracks[i].onended = function () {
            if (warmStream === stream && !isStreamLive(stream)) {
              releaseMicStream();
            }
          };
        }
        // iOS WKWebView suspends/interrupts AudioContext when AVAudioSession transitions to playAndRecord.
        // Explicitly resume AudioContext right after getUserMedia resolves so playback never goes silent.
        if (audioCtx && audioCtx.state !== 'running') {
          try {
            var rp = audioCtx.resume();
            if (rp && typeof rp.then === 'function') {
              return rp.then(function () { return stream; }).catch(function () { return stream; });
            }
          } catch (eRes) {}
        }
        return stream;
      })
      .catch(function (err) {
        if (!isRecordingOrStarting() && !isMicTesting() && !warmingMic) {
          configureAudioSession('playback');
        }
        throw mapMicError(err);
      });
  }

  function stopMicTest() {
    if (!micTestState) return;
    var st = micTestState;
    micTestState = null;
    st.active = false;
    if (st.rafId) cancelAnimationFrame(st.rafId);
    try { st.sourceNode.disconnect(); } catch (e) {}
    try { st.inputGain.disconnect(); } catch (e) {}
    try { st.analyser.disconnect(); } catch (e) {}
    try { st.zeroGain.disconnect(); } catch (e) {}
    if (st.stream && st.stream !== warmStream) {
      try {
        st.stream.getTracks().forEach(function (t) { t.stop(); });
      } catch (e) {}
    }
    if ((hasAudioSession() || isCapacitorShell()) && !isRecordingOrStarting() && !warmingMic) {
      releaseMicStream();
    }
  }

  function isMicTesting() {
    return Boolean(micTestState && micTestState.active);
  }

  function startMicTest(onLevel) {
    stopMicTest();
    if ((recState && recState.active) || (autoDetectState && autoDetectState.active)) {
      return Promise.reject(new Error('Stop recording before testing microphone.'));
    }

    configureAudioSession('play-and-record');
    return ensureContext().then(function (ctx) {
      return openMicStream(selectedDeviceId).then(function (stream) {
        var sourceNode = getOrCreateSourceNode(ctx, stream);
        var inputGain = ctx.createGain();
        inputGain.gain.value = micBoost;

        var analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;

        var zeroGain = ctx.createGain();
        zeroGain.gain.value = 0;

        sourceNode.connect(inputGain);
        inputGain.connect(analyser);
        analyser.connect(zeroGain);
        zeroGain.connect(ctx.destination);

        var track = stream.getAudioTracks()[0];
        var trackLabel = (track && track.label) || 'Default Microphone';
        var timeData = new Float32Array(analyser.fftSize);

        var st = {
          active: true,
          stream: stream,
          sourceNode: sourceNode,
          inputGain: inputGain,
          analyser: analyser,
          zeroGain: zeroGain,
          rafId: null
        };
        micTestState = st;

        function pump() {
          if (!st.active) return;
          analyser.getFloatTimeDomainData(timeData);
          var sumSq = 0;
          var peak = 0;
          for (var i = 0; i < timeData.length; i++) {
            var v = timeData[i];
            var a = Math.abs(v);
            if (a > peak) peak = a;
            sumSq += v * v;
          }
          var rms = Math.sqrt(sumSq / timeData.length);
          if (onLevel) {
            onLevel({
              rms: rms,
              peak: peak,
              trackLabel: trackLabel,
              muted: Boolean(track && track.muted)
            });
          }
          st.rafId = requestAnimationFrame(pump);
        }

        st.rafId = requestAnimationFrame(pump);
        return { trackLabel: trackLabel, muted: Boolean(track && track.muted) };
      });
    });
  }

  function pickRecorderMimeType() {
    if (typeof MediaRecorder === 'undefined') return '';
    var candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4'
    ];
    for (var i = 0; i < candidates.length; i++) {
      if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(candidates[i])) {
        return candidates[i];
      }
    }
    return '';
  }

  /**
   * Start microphone capture via live Web Audio PCM graph (+ MediaRecorder backup).
   */
  function startRecording(opts) {
    opts = opts || {};
    if (startingRecording || startingAutoDetect || (recState && recState.active) || (autoDetectState && autoDetectState.active)) {
      return Promise.reject(new Error('Recording already in progress.'));
    }

    stopMicTest();
    stopAll();
    startingRecording = true;
    configureAudioSession('play-and-record');

    var onLevel = typeof opts.onLevel === 'function' ? opts.onLevel : null;
    var onAutoStop = typeof opts.onAutoStop === 'function' ? opts.onAutoStop : null;
    var onStarted = typeof opts.onStarted === 'function' ? opts.onStarted : null;
    var maxDurationSec = opts.maxDurationSec || 7;

    return ensureContext()
      .then(function (ctx) {
        return openMicStream(selectedDeviceId).then(function (stream) {
          var track = stream.getAudioTracks()[0];
          var trackLabel = (track && track.label) || 'Default Microphone';
          var trackMuted = Boolean(track && track.muted);

          var sourceNode = getOrCreateSourceNode(ctx, stream);
          var inputGain = ctx.createGain();
          inputGain.gain.value = micBoost;

          var analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;

          var zeroGain = ctx.createGain();
          zeroGain.gain.value = 0;

          var scriptNode = null;
          if (typeof ctx.createScriptProcessor === 'function') {
            scriptNode = ctx.createScriptProcessor(2048, 1, 1);
          }

          sourceNode.connect(inputGain);
          inputGain.connect(analyser);
          if (scriptNode) {
            analyser.connect(scriptNode);
            scriptNode.connect(zeroGain);
          } else {
            analyser.connect(zeroGain);
          }
          zeroGain.connect(ctx.destination);

          // Optional MediaRecorder backup in case ScriptProcessor yields 0 chunks
          var backupRecorder = null;
          var backupChunks = [];
          if (typeof MediaRecorder !== 'undefined') {
            try {
              var mimeType = pickRecorderMimeType();
              backupRecorder = mimeType ? new MediaRecorder(stream, { mimeType: mimeType }) : new MediaRecorder(stream);
              backupRecorder.ondataavailable = function (ev) {
                if (ev.data && ev.data.size > 0) backupChunks.push(ev.data);
              };
              backupRecorder.start(100);
            } catch (err) {
              backupRecorder = null;
            }
          }

          var pcmChunks = [];
          var timeData = new Float32Array(analyser.fftSize);
          var startPerf = performance.now();

          var state = {
            active: true,
            ctx: ctx,
            stream: stream,
            trackLabel: trackLabel,
            trackMuted: trackMuted,
            sourceNode: sourceNode,
            inputGain: inputGain,
            analyser: analyser,
            scriptNode: scriptNode,
            zeroGain: zeroGain,
            pcmChunks: pcmChunks,
            backupRecorder: backupRecorder,
            backupChunks: backupChunks,
            rafId: null,
            timerId: null,
            stopPromise: null
          };
          recState = state;
          startingRecording = false;

          if (scriptNode) {
            scriptNode.onaudioprocess = function (ev) {
              if (!state.active) return;
              var inputBuf = ev.inputBuffer.getChannelData(0);
              state.pcmChunks.push(new Float32Array(inputBuf));
            };
          }

          function pumpLevel() {
            if (!state.active) return;
            if (ctx && ctx.state !== 'running' && typeof ctx.resume === 'function') {
              try { ctx.resume().catch(function () {}); } catch (eRes) {}
            }
            analyser.getFloatTimeDomainData(timeData);
            var sumSq = 0;
            for (var i = 0; i < timeData.length; i++) {
              sumSq += timeData[i] * timeData[i];
            }
            var rms = Math.sqrt(sumSq / timeData.length);
            var elapsed = (performance.now() - startPerf) / 1000;
            if (onLevel) {
              onLevel(timeData, rms, elapsed);
            }
            state.rafId = requestAnimationFrame(pumpLevel);
          }

          state.rafId = requestAnimationFrame(pumpLevel);

          state.timerId = setTimeout(function () {
            if (state.active) {
              stopRecording().then(function (res) {
                if (onAutoStop) onAutoStop(res);
              });
            }
          }, maxDurationSec * 1000);

          if (onStarted) {
            onStarted({ trackLabel: trackLabel, muted: trackMuted });
          }
          return true;
        });
      })
      .catch(function (err) {
        startingRecording = false;
        throw err;
      });
  }

  /**
   * Stop recording, assemble PCM (or fallback Blob), and auto-clip silence & stray clicks.
   */
  function stopRecording() {
    if (!recState) {
      return Promise.resolve({ ok: false, reason: 'not_recording' });
    }
    if (recState.stopPromise) {
      return recState.stopPromise;
    }

    var state = recState;
    state.active = false;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    if (state.timerId) clearTimeout(state.timerId);

    function disconnectAudio() {
      if (state.scriptNode) {
        state.scriptNode.onaudioprocess = null;
        try { state.scriptNode.disconnect(); } catch (e) {}
      }
      try { state.sourceNode.disconnect(); } catch (e) {}
      try { state.inputGain.disconnect(); } catch (e) {}
      try { state.analyser.disconnect(); } catch (e) {}
      try { state.zeroGain.disconnect(); } catch (e) {}
      if (state.stream && state.stream !== warmStream) {
        try {
          state.stream.getTracks().forEach(function (t) { t.stop(); });
        } catch (e) {}
      }
      if (recState === state) {
        recState = null;
      }
      if ((hasAudioSession() || isCapacitorShell()) && !isRecordingOrStarting() && !isMicTesting() && !warmingMic) {
        releaseMicStream();
      }
    }

    var totalLen = 0;
    for (var i = 0; i < state.pcmChunks.length; i++) {
      totalLen += state.pcmChunks[i].length;
    }

    if (totalLen > 0) {
      var rawSamples = new Float32Array(totalLen);
      var offset = 0;
      for (var c = 0; c < state.pcmChunks.length; c++) {
        rawSamples.set(state.pcmChunks[c], offset);
        offset += state.pcmChunks[c].length;
      }

      if (state.backupRecorder && state.backupRecorder.state !== 'inactive') {
        try {
          state.backupRecorder.onstop = null;
          state.backupRecorder.stop();
        } catch (e) {}
      }
      disconnectAudio();

      var sr = state.ctx.sampleRate || 44100;
      var clipInfo = TootApp.DSP.autoClipAudio(rawSamples, sr);
      state.stopPromise = Promise.resolve({
        ok: clipInfo.ok,
        reason: clipInfo.reason || null,
        trackLabel: state.trackLabel,
        muted: state.trackMuted,
        maxRMS: clipInfo.maxRMS,
        rawSamples: rawSamples,
        clippedSamples: clipInfo.clipped,
        sampleRate: sr,
        clipInfo: clipInfo
      });
      return state.stopPromise;
    }

    // Fallback: decode backup MediaRecorder Blob
    state.stopPromise = new Promise(function (resolve) {
      var recorder = state.backupRecorder;
      if (!recorder || recorder.state === 'inactive') {
        disconnectAudio();
        resolve({
          ok: false,
          reason: 'empty_recording',
          trackLabel: state.trackLabel,
          muted: state.trackMuted
        });
        return;
      }

      recorder.onstop = function () {
        var mime = recorder.mimeType || 'audio/webm';
        var blob = new Blob(state.backupChunks, { type: mime });
        disconnectAudio();

        if (!blob || blob.size === 0) {
          resolve({
            ok: false,
            reason: 'empty_recording',
            trackLabel: state.trackLabel,
            muted: state.trackMuted
          });
          return;
        }

        blob
          .arrayBuffer()
          .then(function (arrBuf) {
            return state.ctx.decodeAudioData(arrBuf);
          })
          .then(function (audioBuf) {
            var mono = audioBufferToMono(audioBuf);
            var clipInfo = TootApp.DSP.autoClipAudio(mono.samples, mono.sampleRate);
            resolve({
              ok: clipInfo.ok,
              reason: clipInfo.reason || null,
              trackLabel: state.trackLabel,
              muted: state.trackMuted,
              maxRMS: clipInfo.maxRMS,
              rawSamples: mono.samples,
              clippedSamples: clipInfo.clipped,
              sampleRate: mono.sampleRate,
              clipInfo: clipInfo
            });
          })
          .catch(function (err) {
            resolve({
              ok: false,
              reason: 'decode_failed',
              trackLabel: state.trackLabel,
              muted: state.trackMuted,
              error: err ? err.message : 'Unable to decode audio recording.'
            });
          });
      };

      try {
        recorder.stop();
      } catch (e) {
        disconnectAudio();
        resolve({ ok: false, reason: 'stop_failed', trackLabel: state.trackLabel });
      }
    });

    return state.stopPromise;
  }

  function isRecording() {
    return Boolean((recState && recState.active) || (autoDetectState && autoDetectState.active));
  }

  function isRecordingOrStarting() {
    return Boolean(
      startingRecording ||
        startingAutoDetect ||
        (recState && recState.active) ||
        (autoDetectState && autoDetectState.active)
    );
  }

  function isAutoDetecting() {
    return Boolean(autoDetectState && autoDetectState.active);
  }

  // Trained 18-D z-score 6-centroid acoustic signature model (learned from 47 real preloaded farts)
  var FART_SIGNATURE_MODEL = {
    version: 3,
    trainedOnCount: 47,
    dims: 18,
    mean: [
      0.25598, -0.61806, -0.03775, -0.07022, 0.05126, -0.01402, -0.00526, -0.03514,
      0.24865, 0.32923, 0.26168, 0.16044,
      0.69158, 16.59104, 0.80718, 0.73141, 0.40091, 0.04684
    ],
    std: [
      0.56336, 0.29457, 0.23333, 0.1309, 0.12191, 0.07773, 0.07112, 0.07359,
      0.11458, 0.07495, 0.05719, 0.07936,
      0.13003, 3.79273, 0.15516, 0.28062, 0.17368, 0.00915
    ],
    centroids: [
      [0.44511, 0.4857, -0.0098, 0.2942, -0.41408, 0.06963, -0.15029, 0.1705, 0.50897, -0.07167, -0.4146, -0.36839, 0.40169, 0.14942, -0.1537, 0.40826, -0.09084, 0.25788],
      [0.2653, -1.47504, -1.76166, -0.80151, 1.68864, 0.14508, 1.70254, -0.77724, -0.90917, 2.92632, -0.76261, -0.9017, -1.96864, -1.36676, 0.73921, -0.48797, -1.05098, -0.96891],
      [-2.032, -0.45109, -0.33327, 0.35034, 0.56699, -0.02466, -0.09035, -0.75436, -1.44326, -0.79939, 1.024, 2.1009, -0.56048, 0.21402, -0.006, -0.66386, -0.20755, -0.40754],
      [-0.41982, -1.53879, 0.61668, -1.02166, -1.00413, 1.07504, -1.52672, 1.55594, -0.68301, -0.10494, 1.62403, -0.08505, -0.64775, -0.42311, 0.6385, -0.90472, 1.20395, -0.85796],
      [-0.34272, -0.72822, 0.83565, -1.172, 0.95425, -1.07193, 0.835, 0.05083, -0.48225, -0.29878, 0.75179, 0.43673, -0.2921, -0.10418, 0.14937, -0.7875, 0.66854, -0.21485],
      [-0.48527, -1.19043, -1.59918, 1.27268, 1.53873, 3.09769, -1.23624, -3.2566, -1.49261, 2.59577, 0.3326, -0.53633, -1.97091, -1.24356, 0.83991, -0.63058, -1.22289, -0.54095]
    ]
  };

  /**
   * Scores a clipped audio burst against the 47-fart acoustic prototype model and physical acoustics.
   */
  function scoreFartSignature(clipped, sampleRate, bands, feat) {
    var srUse = Math.max(8000, Number(sampleRate) || 44100);
    if (!clipped || !clipped.length || clipped.length < Math.round(srUse * 0.035)) {
      return {
        matched: false,
        score: 0,
        rmsZDist: 6,
        path: null,
        reason: 'too_quiet',
        message: 'Too quiet — Sentry re-armed'
      };
    }

    var DSP = root.TootApp && root.TootApp.DSP;
    var f = feat || (DSP && typeof DSP.extractFeatures === 'function' ? DSP.extractFeatures(clipped, srUse) : null);
    if (!f) {
      return {
        matched: true,
        score: 0.5,
        rmsZDist: 1.0,
        path: 'no_dsp_fallback',
        reason: null,
        message: null
      };
    }

    var mf = f.mfccMean || [];
    var bp = f.bandProfile || [0, 0, 0, 0];
    var bp0 = bp[0] || 0;
    var bp1 = bp[1] || 0;
    var bp2 = bp[2] || 0;
    var bp3 = bp[3] || 0;
    var flat = typeof f.spectralFlatness === 'number' ? f.spectralFlatness : 0;
    var crestDb = typeof f.crestFactorDb === 'number' ? f.crestFactorDb : 0;
    var vr = typeof f.voicedRatio === 'number' ? f.voicedRatio : 0;
    var md = typeof f.modDepth === 'number' ? f.modDepth : 0;
    var mb1 = f.modBands && typeof f.modBands[1] === 'number' ? f.modBands[1] : 0;
    var mb2 = f.modBands && typeof f.modBands[2] === 'number' ? f.modBands[2] : 0;
    var flux = typeof f.spectralFlux === 'number' ? f.spectralFlux : 0;

    var vec = [
      mf[0] || 0, mf[1] || 0, mf[2] || 0, mf[3] || 0,
      mf[4] || 0, mf[5] || 0, mf[6] || 0, mf[7] || 0,
      bp0, bp1, bp2, bp3,
      flat, crestDb, vr, md, mb2, flux
    ];

    var mean = FART_SIGNATURE_MODEL.mean;
    var std = FART_SIGNATURE_MODEL.std;
    var D = FART_SIGNATURE_MODEL.dims;
    var z = new Array(D);
    for (var d = 0; d < D; d++) {
      var zv = (vec[d] - mean[d]) / std[d];
      z[d] = zv < -6 ? -6 : zv > 6 ? 6 : zv;
    }

    var minSq = Infinity;
    var cents = FART_SIGNATURE_MODEL.centroids;
    for (var c = 0; c < cents.length; c++) {
      var ct = cents[c];
      var sq = 0;
      for (var j = 0; j < D; j++) {
        var diff = z[j] - ct[j];
        sq += diff * diff;
      }
      if (sq < minSq) minSq = sq;
    }

    var rmsZDist = Math.sqrt(minSq / D);
    var protoAff = Math.exp(-0.55 * rmsZDist * rmsZDist);

    var activeDurMs = (clipped.length / srUse) * 1000;
    var dur = typeof f.duration === 'number' ? f.duration : (activeDurMs / 1000);
    var f0 = typeof f.medianPitchHz === 'number' ? f.medianPitchHz : 0;
    var a2k = typeof f.above2kPowerShare === 'number' ? f.above2kPowerShare : 0;
    var roll85 = typeof f.spectralRolloff85Hz === 'number' ? f.spectralRolloff85Hz : (f.spectralCentroidHz || 0);
    var zcr = typeof f.zcr === 'number' ? f.zcr : 0;
    var t10 = typeof f.t10Ratio === 'number' ? f.t10Ratio : 0.25;
    var t90 = typeof f.t90Ratio === 'number' ? f.t90Ratio : 0.75;
    var pRange = typeof f.pitchRangeSemitones === 'number' ? f.pitchRangeSemitones : 0;
    var pTrend = typeof f.pitchTrend === 'number' ? f.pitchTrend : 0;
    var bursts = typeof f.burstCount === 'number' ? f.burstCount : 1;

    var isSharpHarmonicBark =
      dur <= 0.38 &&
      vr >= 0.85 &&
      f0 >= 220 &&
      t10 <= 0.20 &&
      t90 <= 0.46 &&
      bp0 < 0.14 &&
      mb2 < 0.14 &&
      a2k < 0.03 &&
      flat < 0.65 &&
      protoAff < 0.56;

    var matched = false;
    var path = null;
    if (!isSharpHarmonicBark) {
      if (protoAff >= 0.395) {
        matched = true;
        path = 'signature';
      } else if (
        bp0 >= 0.40 &&
        (bp0 + bp1 >= 0.78 || dur <= 0.14) &&
        (crestDb <= 9.5 || bp0 + bp1 >= 0.85) &&
        (bp1 >= bp2 || dur <= 0.14) &&
        a2k < 0.06 &&
        crestDb < 14.5 &&
        f0 >= 45 &&
        f0 <= 175 &&
        (!bands || bands.sub55Ratio <= 0.55) &&
        !(t10 <= 0.10 && t90 <= 0.45 && crestDb >= 13.0)
      ) {
        matched = true;
        path = 'low_bass_toot';
      } else if (
        mb1 >= 0.48 &&
        md >= 0.35 &&
        bp0 + bp1 >= 0.45 &&
        a2k < 0.15 &&
        crestDb < 16.0
      ) {
        matched = true;
        path = 'flutter_rasp';
      } else if (
        vr >= 0.85 &&
        f0 >= 220 &&
        a2k < 0.05 &&
        crestDb >= 4.0 &&
        crestDb <= 12.5 &&
        (pRange >= 2.5 || Math.abs(pTrend) >= 3.0) &&
        bursts <= 1
      ) {
        matched = true;
        path = 'gliding_squeaker';
      } else if (
        flat >= 0.75 &&
        bp0 + bp1 >= 0.46 &&
        a2k <= 0.58 &&
        zcr <= 7000 &&
        crestDb >= 9.0 &&
        crestDb <= 16.5 &&
        activeDurMs >= 160
      ) {
        matched = true;
        path = 'warm_puff';
      }
    }

    var reason = null;
    var message = null;
    if (!matched) {
      if (vr >= 0.55 && flat < 0.48 && roll85 >= 900) {
        reason = 'speech';
        message = 'Filtered speech / TV chatter — Sentry re-armed';
      } else if (crestDb >= 15.5 && md >= 1.5) {
        reason = 'desk_tap';
        message = 'Filtered desk tap / knock — Sentry re-armed';
      } else {
        reason = 'non_fart';
        message = 'Filtered non-fart sound — Sentry re-armed';
      }
    }

    return {
      matched: matched,
      score: Number(protoAff.toFixed(3)),
      rmsZDist: Number(rmsZDist.toFixed(3)),
      path: path,
      reason: reason,
      message: message
    };
  }

  /**
   * Sentry Auto Detect v3 rolling-buffer state machine:
   * - Maintains a fixed 5-second circular raw PCM buffer
   * - Sidechain 2-pole 55 Hz HPF thump rejection + 3-band speech/cough filter
   * - 25 ms sub-frame detection & rolling 20th-percentile ambient noise floor
   * - Acoustic-signature classifier trained on 47 real farts + desk-tap/speech/cough/thump validation
   */
  function createAutoDetectEngine(sampleRate, opts) {
    opts = opts || {};
    var sr = Math.max(8000, Number(sampleRate) || 44100);
    var ringSeconds = Math.max(2.0, Number(opts.ringSeconds) || 5.0);
    var preEventSec = Math.max(2.0, Math.min(ringSeconds, Number(opts.preEventSec) || 3.0));
    var settleSec = Math.max(0, Number(opts.settleSec) || 0);
    var calibrationSec = settleSec + Math.max(0.15, Number(opts.calibrationSec) || 0.35);
    var minPostEventSec = Math.max(1.2, Number(opts.minPostEventSec) || 1.85);
    var postSilenceSec = Math.max(0.8, Number(opts.postSilenceSec) || 1.55);
    var maxPostEventSec = Math.max(minPostEventSec + 1.0, Number(opts.maxPostEventSec) || 8.0);
    var autoRearm = opts.autoRearm !== false;

    function clampVal(v, lo, hi) {
      return v < lo ? lo : v > hi ? hi : v;
    }

    var ringCap = Math.max(1, Math.round(sr * ringSeconds));
    var ringBuf = new Float32Array(ringCap);
    var ringWrite = 0;
    var ringTotalWritten = 0;

    var subFrameSamples = Math.max(128, Math.round(sr * 0.025)); // 25 ms sub-frame

    var phase = 'listening'; // 'listening' | 'triggered' | 'completed'
    var calSamples = 0;
    var noiseFloorRms = 0.004;
    var consecutiveHits = 0;
    var rearmCount = 0;

    // Rolling 20th-percentile ambient noise floor (~2.0 s across 80 x 25 ms sub-frames)
    var floorHistCap = 80;
    var floorHist = new Float32Array(floorHistCap);
    var floorHistIdx = 0;
    var floorHistCount = 0;

    function pushNoiseFloorSample(val, maxClamp) {
      floorHist[floorHistIdx] = val;
      floorHistIdx = (floorHistIdx + 1) % floorHistCap;
      if (floorHistCount < floorHistCap) floorHistCount++;
      var active = [];
      for (var fi = 0; fi < floorHistCount; fi++) active.push(floorHist[fi]);
      active.sort(function (a, b) { return a - b; });
      var p20 = active[Math.min(active.length - 1, Math.floor(active.length * 0.20))];
      noiseFloorRms = clampVal(p20, 0.0012, maxClamp || 0.035);
    }

    // Persistent cascaded 2-pole -12 dB/oct 55 Hz HPF + 3-band crossover (55-750, 750-2600, >2600 Hz)
    var hpAlpha = 1 / (1 + (2 * Math.PI * 36) / sr);
    var hpPrevX1 = 0;
    var hpY1 = 0;
    var hpPrevX2 = 0;
    var hpY2 = 0;
    var alphaB1 = 1 - Math.exp((-2 * Math.PI * 1165) / sr);
    var alphaB2 = 1 - Math.exp((-2 * Math.PI * 4040) / sr);
    var lpB1a = 0;
    var lpB1b = 0;
    var lpB2a = 0;
    var lpB2b = 0;

    // Rolling 1.5s Speech-Context Tracker (60 x 25 ms sub-frames) to block ongoing TV/conversation
    var ctxCap = 60;
    var spcFlag = new Uint8Array(ctxCap);
    var sibFlag = new Uint8Array(ctxCap);
    var spcRmsHist = new Float32Array(ctxCap);
    var ctxIdx = 0;
    var ctxCount = 0;
    var framesSinceSpc = 999;

    function pushSpeechContext(isSpc, isSibActive, rmsVal) {
      spcFlag[ctxIdx] = isSpc ? 1 : 0;
      sibFlag[ctxIdx] = isSibActive ? 1 : 0;
      spcRmsHist[ctxIdx] = isSpc ? rmsVal : 0;
      ctxIdx = (ctxIdx + 1) % ctxCap;
      if (ctxCount < ctxCap) ctxCount++;
      if (isSpc) framesSinceSpc = 0;
      else framesSinceSpc++;
    }

    function getSpeechContext() {
      var speechCount = 0;
      var sibilantCount = 0;
      var rmsList = [];
      for (var ci = 0; ci < ctxCount; ci++) {
        speechCount += spcFlag[ci];
        sibilantCount += sibFlag[ci];
        if (spcRmsHist[ci] > 0) rmsList.push(spcRmsHist[ci]);
      }
      var activeSpeechRms = 0;
      if (rmsList.length > 0) {
        rmsList.sort(function (a, b) { return a - b; });
        activeSpeechRms = rmsList[Math.min(rmsList.length - 1, Math.floor(rmsList.length * 0.75))];
      }
      return {
        speechCount: speechCount,
        sibilantCount: sibilantCount,
        activeSpeechRms: activeSpeechRms,
        inSpeech: (speechCount >= 8 && framesSinceSpc <= 10) || (speechCount >= 5 && sibilantCount >= 2 && framesSinceSpc <= 12)
      };
    }

    var preSnapshot = null;
    var postChunks = [];
    var postSamples = 0;
    var silentSamples = 0;
    var trigAct = 0;
    var trigSpc = 0;
    var trigSib = 0;
    var trigLow = 0;
    var trigFartCore = 0;
    var trigPeakRms = 0;
    var trigEntrySpcRms = 0;
    var finalizedResult = null;

    function writeToRing(chunk) {
      var n = chunk.length;
      if (n >= ringCap) {
        ringBuf.set(chunk.subarray(n - ringCap), 0);
        ringWrite = 0;
        ringTotalWritten += n;
        return;
      }
      var firstLen = Math.min(n, ringCap - ringWrite);
      ringBuf.set(chunk.subarray(0, firstLen), ringWrite);
      if (n > firstLen) {
        ringBuf.set(chunk.subarray(firstLen), 0);
      }
      ringWrite = (ringWrite + n) % ringCap;
      ringTotalWritten += n;
    }

    function readRecentRing(maxSamples) {
      var available = Math.min(ringTotalWritten, ringCap);
      var count = maxSamples > 0 ? Math.min(available, maxSamples) : available;
      var out = new Float32Array(count);
      if (count === 0) return out;
      var startPos = (ringWrite - count + ringCap) % ringCap;
      var firstLen = Math.min(count, ringCap - startPos);
      out.set(ringBuf.subarray(startPos, startPos + firstLen), 0);
      if (count > firstLen) {
        out.set(ringBuf.subarray(0, count - firstLen), firstLen);
      }
      return out;
    }

    function assembleRawSamples() {
      if (preSnapshot && postChunks.length > 0) {
        var raw = new Float32Array(preSnapshot.length + postSamples);
        raw.set(preSnapshot, 0);
        var off = preSnapshot.length;
        for (var i = 0; i < postChunks.length; i++) {
          raw.set(postChunks[i], off);
          off += postChunks[i].length;
        }
        return {
          rawSamples: raw,
          preSecActual: preSnapshot.length / sr,
          postSecActual: postSamples / sr
        };
      }
      var fallback = readRecentRing(ringCap);
      return {
        rawSamples: fallback,
        preSecActual: fallback.length / sr,
        postSecActual: postSamples / sr
      };
    }

    function analyzeSliceBands(slice) {
      var sl = slice ? slice.length : 0;
      if (sl === 0) {
        return {
          sub55Ratio: 0,
          b1Ratio: 0,
          b2Ratio: 0,
          b3Ratio: 0,
          activeSubFrames: 0,
          speechSubFrames: 0,
          sibilantSubFrames: 0,
          lowVoicedSubFrames: 0
        };
      }
      var sHpPrevX1 = 0;
      var sHpY1 = 0;
      var sHpPrevX2 = 0;
      var sHpY2 = 0;
      var sLpB1a = 0;
      var sLpB1b = 0;
      var sLpB2a = 0;
      var sLpB2b = 0;
      var rawPow = 0;
      var hpPow = 0;
      var lp1Pow = 0;
      var lp2Pow = 0;
      var peakSubRms = 0;
      var subInfos = [];

      for (var o = 0; o < sl; o += subFrameSamples) {
        var e = Math.min(sl, o + subFrameSamples);
        var flen = e - o;
        if (flen <= 0) break;
        var frPow = 0;
        var fhPow = 0;
        var flp1Pow = 0;
        var flp2Pow = 0;
        var fZc = 0;
        var fPrevHp = 0;
        for (var i = o; i < e; i++) {
          var s = slice[i];
          frPow += s * s;
          sHpY1 = hpAlpha * (sHpY1 + s - sHpPrevX1);
          sHpPrevX1 = s;
          sHpY2 = hpAlpha * (sHpY2 + sHpY1 - sHpPrevX2);
          sHpPrevX2 = sHpY1;
          var sHp = sHpY2;
          fhPow += sHp * sHp;
          if (i > o && ((sHp >= 0 && fPrevHp < 0) || (sHp < 0 && fPrevHp >= 0))) fZc++;
          fPrevHp = sHp;

          sLpB1a += alphaB1 * (sHp - sLpB1a);
          sLpB1b += alphaB1 * (sLpB1a - sLpB1b);
          sLpB2a += alphaB2 * (sHp - sLpB2a);
          sLpB2b += alphaB2 * (sLpB2a - sLpB2b);
          flp1Pow += sLpB1b * sLpB1b;
          flp2Pow += sLpB2b * sLpB2b;
        }
        rawPow += frPow;
        hpPow += fhPow;
        lp1Pow += flp1Pow;
        lp2Pow += flp2Pow;

        var fRms = Math.sqrt(fhPow / flen);
        if (fRms > peakSubRms) peakSubRms = fRms;
        var fZcr = (fZc * 0.5 * sr) / flen;
        var fp1 = Math.min(fhPow, flp1Pow);
        var fp2 = Math.min(fhPow, Math.max(fp1, flp2Pow));
        var ftot = fhPow + 1e-12;
        subInfos.push({
          rms: fRms,
          zcr: fZcr,
          b1: fp1 / ftot,
          b2: (fp2 - fp1) / ftot,
          b3: (fhPow - fp2) / ftot
        });
      }

      var actGate = Math.max(0.015, peakSubRms * 0.24);
      var activeSubFrames = 0;
      var speechSubFrames = 0;
      var sibilantSubFrames = 0;
      var lowVoicedSubFrames = 0;
      for (var si = 0; si < subInfos.length; si++) {
        var sf = subInfos[si];
        if (sf.rms >= actGate) {
          activeSubFrames++;
          var isSib = (sf.b3 >= 0.32 && sf.b1 < 0.28) || sf.zcr >= 2300;
          var isSpc = isSib || (sf.b2 + sf.b3 >= 0.48) || sf.b3 >= 0.22 || sf.zcr >= 1450;
          var isLow = sf.b1 >= 0.55 && sf.b3 < 0.14 && sf.zcr < 1000;
          if (isSib) sibilantSubFrames++;
          if (isSpc) speechSubFrames++;
          if (isLow) lowVoicedSubFrames++;
        }
      }

      var sub55Ratio = clampVal(1 - hpPow / (rawPow + 1e-12), 0, 1);
      var p1 = Math.min(hpPow, lp1Pow);
      var p2 = Math.min(hpPow, Math.max(p1, lp2Pow));
      var totHp = hpPow + 1e-12;
      return {
        sub55Ratio: sub55Ratio,
        b1Ratio: p1 / totHp,
        b2Ratio: (p2 - p1) / totHp,
        b3Ratio: (hpPow - p2) / totHp,
        activeSubFrames: activeSubFrames,
        speechSubFrames: speechSubFrames,
        sibilantSubFrames: sibilantSubFrames,
        lowVoicedSubFrames: lowVoicedSubFrames
      };
    }

    function validateCapturedEvent(rawSamples, clipInfo, rate) {
      var sampleSr = rate || sr;
      if (!clipInfo || !clipInfo.ok || !clipInfo.clipped || clipInfo.clipped.length === 0) {
        return {
          valid: false,
          reason: 'too_quiet',
          message: 'Too quiet — Sentry re-armed',
          stats: null
        };
      }

      var sIdx = Math.max(0, clipInfo.startSample || 0);
      var eIdx = Math.min(rawSamples.length, clipInfo.endSample || rawSamples.length);
      var activeSlice = eIdx > sIdx ? rawSamples.subarray(sIdx, eIdx) : clipInfo.clipped;
      var bands = analyzeSliceBands(activeSlice);

      var clipped = clipInfo.clipped;
      var clLen = clipped.length;
      var peakAbs = 0;
      var sumSq = 0;
      for (var i = 0; i < clLen; i++) {
        var av = clipped[i] < 0 ? -clipped[i] : clipped[i];
        if (av > peakAbs) peakAbs = av;
        sumSq += clipped[i] * clipped[i];
      }
      var clRms = Math.sqrt(sumSq / Math.max(1, clLen));
      var crestDb = clRms > 1e-9 ? 20 * Math.log10(Math.max(peakAbs, 1e-9) / clRms) : 0;
      var activeDurMs = typeof clipInfo.activeDurationMs === 'number'
        ? clipInfo.activeDurationMs
        : (clipInfo.clippedDuration || (clLen / sampleSr)) * 1000;

      var stats = {
        sub55Ratio: Number(bands.sub55Ratio.toFixed(3)),
        b1Ratio: Number(bands.b1Ratio.toFixed(3)),
        b2Ratio: Number(bands.b2Ratio.toFixed(3)),
        b3Ratio: Number(bands.b3Ratio.toFixed(3)),
        crestDb: Number(crestDb.toFixed(1)),
        activeDurMs: Number(activeDurMs.toFixed(1))
      };

      if (bands.sub55Ratio > 0.66) {
        return {
          valid: false,
          reason: 'thump',
          message: 'Filtered low-frequency thump — Sentry re-armed',
          stats: stats
        };
      }
      if ((activeDurMs < 32 && crestDb > 11.5) || (activeDurMs < 42 && (crestDb > 13.8 || bands.b3Ratio > 0.35 || bands.sub55Ratio > 0.50))) {
        return {
          valid: false,
          reason: 'desk_tap',
          message: 'Filtered desk tap / knock — Sentry re-armed',
          stats: stats
        };
      }
      var DSP = root.TootApp && root.TootApp.DSP;
      var feat = DSP && typeof DSP.extractFeatures === 'function' ? DSP.extractFeatures(clipped, sampleSr) : null;
      var sig = scoreFartSignature(clipped, sampleSr, bands, feat);
      stats.fartSignatureScore = sig.score;

      if (
        !(sig.matched && sig.score >= 0.50 && bands.b1Ratio >= 0.25) &&
        ((bands.b3Ratio > 0.52 && bands.b1Ratio < 0.18) ||
          (bands.b2Ratio + bands.b3Ratio > 0.85 && crestDb > 14.0 && bands.b1Ratio < 0.14 && activeDurMs < 240))
      ) {
        return {
          valid: false,
          reason: 'cough_or_clap',
          message: 'Filtered cough / clap — Sentry re-armed',
          stats: stats
        };
      }

      if (feat) {
        var roll85 = typeof feat.spectralRolloff85Hz === 'number' ? feat.spectralRolloff85Hz : feat.spectralCentroidHz;
        var isVowelPlusSibilant =
          bands.sibilantSubFrames >= 4 && bands.lowVoicedSubFrames >= 4 && feat.voicedRatio >= 0.35 && roll85 >= 1600;
        var isSyllabicCadence =
          feat.duration >= 0.55 &&
          feat.voicedRatio >= 0.42 &&
          feat.modRateHz >= 2.5 &&
          feat.modRateHz <= 7.2 &&
          feat.modBands &&
          feat.modBands[0] >= 0.40 &&
          roll85 >= 1150 &&
          ((feat.burstCount >= 3 && (feat.zcr >= 1000 || feat.above2kPowerShare >= 0.08)) ||
            (roll85 >= 1500 && feat.zcr >= 1350));
        var isSustainedFormantSpeech =
          feat.duration >= 0.55 &&
          feat.voicedRatio >= 0.45 &&
          bands.b2Ratio >= 0.50 &&
          bands.b1Ratio < 0.32 &&
          roll85 >= 1300 &&
          feat.zcr >= 900;

        var strongRealFartSignature =
          (sig.score >= 0.60 && feat.spectralFlatness >= 0.50) ||
          (sig.score >= 0.50 &&
            feat.spectralFlatness >= 0.50 &&
            !isSyllabicCadence &&
            !(bands.sibilantSubFrames >= 6 && bands.lowVoicedSubFrames >= 6 && feat.duration >= 1.2 && sig.score < 0.58));

        if (!strongRealFartSignature && (isVowelPlusSibilant || isSyllabicCadence || isSustainedFormantSpeech)) {
          return {
            valid: false,
            reason: 'speech',
            message: 'Filtered speech / TV chatter — Sentry re-armed',
            stats: stats
          };
        }
      }

      if (!sig.matched) {
        return {
          valid: false,
          reason: sig.reason || 'non_fart',
          message: sig.message || 'Filtered non-fart sound — Sentry re-armed',
          stats: stats
        };
      }

      return { valid: true, reason: null, message: null, stats: stats };
    }

    function finalize(trackLabel, trackMuted, preBuilt) {
      if (finalizedResult) return finalizedResult;
      phase = 'completed';

      var built = preBuilt || assembleRawSamples();
      var rawSamples = built.rawSamples;
      var preSecActual = built.preSecActual;
      var postSecActual = built.postSecActual;

      var DSP = root.TootApp && root.TootApp.DSP;
      var clipInfo = built.clipInfo || (
        DSP && typeof DSP.autoClipAudio === 'function'
          ? DSP.autoClipAudio(rawSamples, sr)
          : {
              ok: rawSamples.length > 0,
              clipped: rawSamples,
              maxRMS: 0.05
            }
      );

      var bandStats = built.bandStats;
      if (!bandStats && clipInfo && clipInfo.ok && rawSamples.length > 0) {
        var sIdx = Math.max(0, clipInfo.startSample || 0);
        var eIdx = Math.min(rawSamples.length, clipInfo.endSample || rawSamples.length);
        bandStats = analyzeSliceBands(eIdx > sIdx ? rawSamples.subarray(sIdx, eIdx) : clipInfo.clipped);
      }

      finalizedResult = {
        ok: Boolean(clipInfo.ok),
        reason: clipInfo.reason || null,
        trackLabel: trackLabel || 'Default Microphone',
        muted: Boolean(trackMuted),
        maxRMS: clipInfo.maxRMS || 0,
        rawSamples: rawSamples,
        clippedSamples: clipInfo.clipped,
        sampleRate: sr,
        clipInfo: clipInfo,
        autoDetectMeta: {
          version: 3,
          preEventSec: preSecActual,
          postEventSec: postSecActual,
          totalCaptureSec: rawSamples.length / sr,
          rearmCount: rearmCount,
          noiseFloorRms: Number(noiseFloorRms.toFixed(5)),
          sub55Ratio: bandStats ? Number(bandStats.sub55Ratio.toFixed(3)) : 0,
          b1Ratio: bandStats ? Number(bandStats.b1Ratio.toFixed(3)) : 0,
          b2Ratio: bandStats ? Number(bandStats.b2Ratio.toFixed(3)) : 0,
          b3Ratio: bandStats ? Number(bandStats.b3Ratio.toFixed(3)) : 0,
          fartSignatureScore: bandStats && typeof bandStats.fartSignatureScore === 'number' ? bandStats.fartSignatureScore : null
        }
      };
      return finalizedResult;
    }

    function processSubFrame(subSlice, trackLabel, trackMuted) {
      var n = subSlice.length;
      var rawSumSq = 0;
      var rawPeak = 0;
      var hpPow = 0;
      var lp1Pow = 0;
      var lp2Pow = 0;
      var hpPeak = 0;
      var hpZc = 0;
      var prevHp = 0;

      for (var i = 0; i < n; i++) {
        var s = subSlice[i];
        var aRaw = s < 0 ? -s : s;
        if (aRaw > rawPeak) rawPeak = aRaw;
        rawSumSq += s * s;

        hpY1 = hpAlpha * (hpY1 + s - hpPrevX1);
        hpPrevX1 = s;
        hpY2 = hpAlpha * (hpY2 + hpY1 - hpPrevX2);
        hpPrevX2 = hpY1;
        var sHp = hpY2;

        hpPow += sHp * sHp;
        var aHp = sHp < 0 ? -sHp : sHp;
        if (aHp > hpPeak) hpPeak = aHp;
        if (i > 0 && ((sHp >= 0 && prevHp < 0) || (sHp < 0 && prevHp >= 0))) hpZc++;
        prevHp = sHp;

        lpB1a += alphaB1 * (sHp - lpB1a);
        lpB1b += alphaB1 * (lpB1a - lpB1b);
        lpB2a += alphaB2 * (sHp - lpB2a);
        lpB2b += alphaB2 * (lpB2a - lpB2b);
        lp1Pow += lpB1b * lpB1b;
        lp2Pow += lpB2b * lpB2b;
      }

      var rawRms = Math.sqrt(rawSumSq / n);
      var hpRms = Math.sqrt(hpPow / n);
      var subShare = clampVal(1 - hpPow / (rawSumSq + 1e-12), 0, 1);
      var p1 = Math.min(hpPow, lp1Pow);
      var p2 = Math.min(hpPow, Math.max(p1, lp2Pow));
      var totHp = hpPow + 1e-12;
      var b1Share = p1 / totHp;
      var b2Share = (p2 - p1) / totHp;
      var b3Share = (hpPow - p2) / totHp;
      var lowRatio = hpRms > 1e-7 ? Math.sqrt(p1 / n) / hpRms : 0;
      var hpZcrHz = (hpZc * 0.5 * sr) / Math.max(1, n);
      var subCrest = hpRms > 1e-6 ? hpPeak / hpRms : 0;

      var triggeredNow = false;
      var completedNow = false;
      var rearmedNow = false;
      var rearmReason = null;
      var rearmMessage = null;

      var isSibSub = (b3Share >= 0.32 && b1Share < 0.28) || hpZcrHz >= 2300;
      var spcMinRms = Math.max(0.015, noiseFloorRms * 2.2);
      var isSpcSub = hpRms >= spcMinRms && (isSibSub || (b2Share + b3Share >= 0.58 && b3Share >= 0.12) || b2Share >= 0.58 || b3Share >= 0.24 || hpZcrHz >= 1600);

      if (phase === 'listening') {
        calSamples += n;
        var elapsedSec = calSamples / sr;

        if (elapsedSec <= settleSec) {
          // Ignore initial arming beep window so it never inflates noiseFloorRms or self-triggers
        } else if (elapsedSec <= calibrationSec) {
          pushNoiseFloorSample(hpRms, 0.032);
          pushSpeechContext(isSpcSub, isSibSub && hpRms >= 0.015, hpRms);
          writeToRing(subSlice);
        } else {
          var thresh = Math.max(0.0085, noiseFloorRms * 2.8);
          var spcCtx = getSpeechContext();
          var isThump = subShare > 0.68;
          var isPureFormantMid = (b2Share > 0.54 && b1Share < 0.12) || (b2Share > 0.72 && b1Share < 0.16);
          var isSharpCoughClap =
            (b3Share > 0.42 && b1Share < 0.12) ||
            (hpZcrHz >= 2600 && b1Share < 0.10) ||
            isPureFormantMid;

          var qualifies = false;
          if (!isThump && !isSharpCoughClap) {
            if (spcCtx.inSpeech) {
              // Ongoing TV/speech guard: require clear low-chamber fart core above speech volume
              var spThresh = Math.max(thresh * 1.35, spcCtx.activeSpeechRms * 1.30);
              qualifies = hpRms >= spThresh && b1Share >= 0.50 && b3Share < 0.18 && hpZcrHz < 1150;
            } else {
              qualifies =
                (hpRms >= thresh && subShare <= 0.65) ||
                (hpPeak >= Math.max(0.055, noiseFloorRms * 5.0) && b3Share < 0.60);
            }
          }

          var needHits = spcCtx.inSpeech ? 3 : 2;
          if (qualifies) {
            consecutiveHits++;
          } else {
            consecutiveHits = 0;
            pushNoiseFloorSample(hpRms, 0.035);
          }
          pushSpeechContext(isSpcSub, isSibSub && hpRms >= 0.015, hpRms);

          if (consecutiveHits >= needHits) {
            preSnapshot = readRecentRing(Math.round(sr * preEventSec));
            postChunks = [new Float32Array(subSlice)];
            postSamples = n;
            silentSamples = 0;
            trigAct = 1;
            trigSpc = 0;
            trigSib = 0;
            trigLow = 1;
            trigFartCore = (b1Share >= 0.65 && b3Share < 0.12 && hpZcrHz < 850) ? 1 : 0;
            trigPeakRms = hpRms;
            trigEntrySpcRms = spcCtx.activeSpeechRms;
            phase = 'triggered';
            triggeredNow = true;
          } else {
            writeToRing(subSlice);
          }
        }
      } else if (phase === 'triggered') {
        postChunks.push(new Float32Array(subSlice));
        postSamples += n;
        if (hpRms > trigPeakRms) trigPeakRms = hpRms;

        var bgSilFloor = trigEntrySpcRms > 0.015 ? Math.min(0.08, Math.max(trigEntrySpcRms * 1.15, trigPeakRms * 0.18)) : 0;
        var silThresh = Math.max(0.007, Math.min(0.028, noiseFloorRms * 2.1), bgSilFloor);
        if (hpRms <= silThresh) {
          silentSamples += n;
        } else {
          silentSamples = 0;
        }

        // Peak-gated live speech monitoring (ignores low-level TV bleed behind a loud captured fart)
        var eventGate = Math.max(spcMinRms, trigPeakRms * 0.24);
        if (hpRms >= eventGate) {
          trigAct++;
          if (isSibSub) trigSib++;
          if (isSpcSub) trigSpc++;
          if (b1Share >= 0.58 && b3Share < 0.14 && hpZcrHz < 1000) trigLow++;
          if (b1Share >= 0.44 && b3Share < 0.14 && hpZcrHz < 1150) trigFartCore++;
        }
        pushSpeechContext(isSpcSub, isSibSub && hpRms >= 0.015, hpRms);

        var lockedStrongFart = trigFartCore >= 12 && trigPeakRms >= Math.max(0.10, trigEntrySpcRms * 1.4);
        var postSec = postSamples / sr;
        var silentSec = silentSamples / sr;

        if (!lockedStrongFart && trigFartCore <= 2 && trigAct >= 48 && trigSib >= 6 && (trigSpc / trigAct) >= 0.65) {
          for (var li = 0; li < postChunks.length; li++) {
            writeToRing(postChunks[li]);
          }
          preSnapshot = null;
          postChunks = [];
          postSamples = 0;
          silentSamples = 0;
          consecutiveHits = 0;
          trigAct = 0;
          trigSpc = 0;
          trigSib = 0;
          trigLow = 0;
          trigFartCore = 0;
          trigPeakRms = 0;
          trigEntrySpcRms = 0;
          phase = 'listening';
          rearmCount++;
          rearmedNow = true;
          rearmReason = 'speech';
          rearmMessage = 'Filtered speech / TV chatter — Sentry re-armed';
        } else if ((postSec >= minPostEventSec && silentSec >= postSilenceSec) || postSec >= maxPostEventSec) {
          var built = assembleRawSamples();
          var DSP = root.TootApp && root.TootApp.DSP;
          var clipInfo =
            DSP && typeof DSP.autoClipAudio === 'function'
              ? DSP.autoClipAudio(built.rawSamples, sr)
              : { ok: built.rawSamples.length > 0, clipped: built.rawSamples, maxRMS: 0.05 };
          var verdict = autoRearm ? validateCapturedEvent(built.rawSamples, clipInfo, sr) : { valid: true, stats: null };

          if (autoRearm && !verdict.valid) {
            for (var pi = 0; pi < postChunks.length; pi++) {
              writeToRing(postChunks[pi]);
            }
            preSnapshot = null;
            postChunks = [];
            postSamples = 0;
            silentSamples = 0;
            consecutiveHits = 0;
            trigAct = 0;
            trigSpc = 0;
            trigSib = 0;
            trigLow = 0;
            trigFartCore = 0;
            trigPeakRms = 0;
            trigEntrySpcRms = 0;
            phase = 'listening';
            rearmCount++;
            rearmedNow = true;
            rearmReason = verdict.reason;
            rearmMessage = verdict.message;
          } else {
            built.clipInfo = clipInfo;
            built.bandStats = verdict.stats;
            finalize(trackLabel, trackMuted, built);
            completedNow = true;
          }
        }
      }

      return {
        rms: rawRms,
        peak: rawPeak,
        lowRatio: lowRatio,
        subShare: subShare,
        b1Share: b1Share,
        b2Share: b2Share,
        b3Share: b3Share,
        triggeredNow: triggeredNow,
        completedNow: completedNow,
        rearmedNow: rearmedNow,
        rearmReason: rearmReason,
        rearmMessage: rearmMessage
      };
    }

    function pushChunk(chunk, trackLabel, trackMuted) {
      var n = chunk ? chunk.length : 0;
      if (n === 0 || phase === 'completed') {
        return {
          phase: phase,
          rms: 0,
          peak: 0,
          lowRatio: 0,
          subShare: 0,
          b1Share: 0,
          b2Share: 0,
          b3Share: 0,
          noiseFloorRms: noiseFloorRms,
          rearmCount: rearmCount,
          inSpeechContext: getSpeechContext().inSpeech,
          bufferedSec: Math.min(ringSeconds, ringTotalWritten / sr),
          triggeredNow: false,
          completedNow: false,
          rearmedNow: false,
          rearmReason: null,
          rearmMessage: null,
          result: finalizedResult
        };
      }

      var triggeredNow = false;
      var completedNow = false;
      var rearmedNow = false;
      var rearmReason = null;
      var rearmMessage = null;
      var lastRms = 0;
      var lastPeak = 0;
      var lastLowRatio = 0;
      var lastSubShare = 0;
      var lastB1Share = 0;
      var lastB2Share = 0;
      var lastB3Share = 0;

      var pos = 0;
      while (pos < n && phase !== 'completed') {
        var end = pos + subFrameSamples;
        if (n - end < subFrameSamples * 0.4) {
          end = n;
        }
        var subSlice = pos === 0 && end === n ? chunk : chunk.subarray(pos, end);
        var subRes = processSubFrame(subSlice, trackLabel, trackMuted);
        lastRms = subRes.rms;
        lastPeak = subRes.peak;
        lastLowRatio = subRes.lowRatio;
        lastSubShare = subRes.subShare;
        lastB1Share = subRes.b1Share;
        lastB2Share = subRes.b2Share;
        lastB3Share = subRes.b3Share;
        if (subRes.triggeredNow) triggeredNow = true;
        if (subRes.completedNow) completedNow = true;
        if (subRes.rearmedNow) {
          rearmedNow = true;
          rearmReason = subRes.rearmReason;
          rearmMessage = subRes.rearmMessage;
        }
        pos = end;
      }

      return {
        phase: phase,
        rms: lastRms,
        peak: lastPeak,
        lowRatio: lastLowRatio,
        subShare: lastSubShare,
        b1Share: lastB1Share,
        b2Share: lastB2Share,
        b3Share: lastB3Share,
        noiseFloorRms: noiseFloorRms,
        rearmCount: rearmCount,
        inSpeechContext: getSpeechContext().inSpeech,
        bufferedSec: Math.min(ringSeconds, ringTotalWritten / sr),
        triggeredNow: triggeredNow,
        completedNow: completedNow,
        rearmedNow: rearmedNow,
        rearmReason: rearmReason,
        rearmMessage: rearmMessage,
        result: finalizedResult
      };
    }

    return {
      pushChunk: pushChunk,
      finalize: finalize,
      validateCapturedEvent: validateCapturedEvent,
      scoreFartSignature: function (clipped, rate, bands, feat) {
        return scoreFartSignature(clipped, rate || sr, bands, feat);
      },
      getSpeechContext: getSpeechContext,
      getPhase: function () { return phase; },
      getNoiseFloor: function () { return noiseFloorRms; },
      getRearmCount: function () { return rearmCount; },
      getRingCapacitySamples: function () { return ringCap; },
      getBufferedSec: function () { return Math.min(ringSeconds, ringTotalWritten / sr); }
    };
  }

  function startAutoDetect(opts) {
    opts = opts || {};
    if (startingRecording || startingAutoDetect || (recState && recState.active) || (autoDetectState && autoDetectState.active)) {
      return Promise.reject(new Error('Recording already in progress.'));
    }

    stopMicTest();
    stopAll();
    startingAutoDetect = true;
    configureAudioSession('play-and-record');

    var onStarted = typeof opts.onStarted === 'function' ? opts.onStarted : null;
    var onLevel = typeof opts.onLevel === 'function' ? opts.onLevel : null;
    var onDetected = typeof opts.onDetected === 'function' ? opts.onDetected : null;
    var onRearmed = typeof opts.onRearmed === 'function' ? opts.onRearmed : null;
    var onAutoStop = typeof opts.onAutoStop === 'function' ? opts.onAutoStop : null;

    return ensureContext()
      .then(function (ctx) {
        return openMicStream(selectedDeviceId).then(function (stream) {
          var track = stream.getAudioTracks()[0];
          var trackLabel = (track && track.label) || 'Default Microphone';
          var trackMuted = Boolean(track && track.muted);

          var sourceNode = getOrCreateSourceNode(ctx, stream);
          var inputGain = ctx.createGain();
          inputGain.gain.value = micBoost;

          var analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;

          var zeroGain = ctx.createGain();
          zeroGain.gain.value = 0;

          var scriptNode = null;
          if (typeof ctx.createScriptProcessor === 'function') {
            scriptNode = ctx.createScriptProcessor(2048, 1, 1);
          }

          sourceNode.connect(inputGain);
          inputGain.connect(analyser);
          if (scriptNode) {
            analyser.connect(scriptNode);
            scriptNode.connect(zeroGain);
          } else {
            analyser.connect(zeroGain);
          }
          zeroGain.connect(ctx.destination);

          var sr = ctx.sampleRate || 44100;
          var engine = createAutoDetectEngine(sr, opts);
          var timeData = new Float32Array(analyser.fftSize);
          var startPerf = performance.now();

          var state = {
            active: true,
            ctx: ctx,
            stream: stream,
            trackLabel: trackLabel,
            trackMuted: trackMuted,
            sourceNode: sourceNode,
            inputGain: inputGain,
            analyser: analyser,
            scriptNode: scriptNode,
            zeroGain: zeroGain,
            engine: engine,
            lastPhase: 'listening',
            lastBufferedSec: 0,
            noiseFloorRms: engine.getNoiseFloor(),
            rearmCount: 0,
            inSpeechContext: false,
            rafId: null,
            stopPromise: null
          };
          autoDetectState = state;
          startingAutoDetect = false;

          function disconnectAuto() {
            state.active = false;
            if (state.rafId) {
              cancelAnimationFrame(state.rafId);
              state.rafId = null;
            }
            if (state.scriptNode) {
              state.scriptNode.onaudioprocess = null;
              try { state.scriptNode.disconnect(); } catch (e) {}
            }
            try { state.sourceNode.disconnect(); } catch (e) {}
            try { state.inputGain.disconnect(); } catch (e) {}
            try { state.analyser.disconnect(); } catch (e) {}
            try { state.zeroGain.disconnect(); } catch (e) {}
            if (state.stream && state.stream !== warmStream) {
              try {
                state.stream.getTracks().forEach(function (t) { t.stop(); });
              } catch (e) {}
            }
            if (autoDetectState === state) autoDetectState = null;
            if ((hasAudioSession() || isCapacitorShell()) && !isRecordingOrStarting() && !isMicTesting() && !warmingMic) {
              releaseMicStream();
            }
          }
          state.disconnectAuto = disconnectAuto;

          if (scriptNode) {
            scriptNode.onaudioprocess = function (ev) {
              if (!state.active) return;
              var inputBuf = ev.inputBuffer.getChannelData(0);
              var info = engine.pushChunk(inputBuf, trackLabel, trackMuted);
              state.lastPhase = info.phase;
              state.lastBufferedSec = info.bufferedSec;
              state.noiseFloorRms = info.noiseFloorRms;
              state.rearmCount = info.rearmCount;
              state.inSpeechContext = Boolean(info.inSpeechContext);
              if (info.triggeredNow && onDetected) {
                try { onDetected(info); } catch (e) {}
              }
              if (info.rearmedNow && onRearmed) {
                try { onRearmed(info); } catch (e3) {}
              }
              if (info.completedNow) {
                disconnectAuto();
                if (onAutoStop) {
                  try { onAutoStop(info.result); } catch (e2) {}
                }
              }
            };
          }

          function pumpLevel() {
            if (!state.active) return;
            if (ctx && ctx.state !== 'running' && typeof ctx.resume === 'function') {
              try { ctx.resume().catch(function () {}); } catch (eRes) {}
            }
            analyser.getFloatTimeDomainData(timeData);
            var sumSq = 0;
            for (var i = 0; i < timeData.length; i++) {
              sumSq += timeData[i] * timeData[i];
            }
            var rms = Math.sqrt(sumSq / timeData.length);
            var elapsed = (performance.now() - startPerf) / 1000;
            if (!scriptNode) {
              // Fallback chunk feeding if ScriptProcessor unavailable
              var info = engine.pushChunk(timeData, trackLabel, trackMuted);
              state.lastPhase = info.phase;
              state.lastBufferedSec = info.bufferedSec;
              state.noiseFloorRms = info.noiseFloorRms;
              state.rearmCount = info.rearmCount;
              state.inSpeechContext = Boolean(info.inSpeechContext);
              if (info.triggeredNow && onDetected) onDetected(info);
              if (info.rearmedNow && onRearmed) onRearmed(info);
              if (info.completedNow) {
                disconnectAuto();
                if (onAutoStop) onAutoStop(info.result);
                return;
              }
            }
            if (onLevel) {
              onLevel(timeData, rms, {
                phase: state.lastPhase,
                bufferedSec: state.lastBufferedSec,
                elapsedSec: elapsed,
                noiseFloorRms: state.noiseFloorRms,
                rearmCount: state.rearmCount,
                inSpeechContext: state.inSpeechContext
              });
            }
            state.rafId = requestAnimationFrame(pumpLevel);
          }

          state.rafId = requestAnimationFrame(pumpLevel);
          if (onStarted) {
            onStarted({ trackLabel: trackLabel, muted: trackMuted });
          }
          return true;
        });
      })
      .catch(function (err) {
        startingAutoDetect = false;
        throw err;
      });
  }

  function stopAutoDetect(cancelOnly) {
    if (!autoDetectState) {
      return Promise.resolve({ ok: false, reason: 'not_recording' });
    }
    if (autoDetectState.stopPromise) {
      return autoDetectState.stopPromise;
    }

    var state = autoDetectState;
    var wasListening = state.engine && state.engine.getPhase() === 'listening';
    if (typeof state.disconnectAuto === 'function') {
      state.disconnectAuto();
    }

    if (cancelOnly === true) {
      state.stopPromise = Promise.resolve({
        ok: false,
        reason: 'cancelled',
        trackLabel: state.trackLabel,
        muted: state.trackMuted
      });
      return state.stopPromise;
    }

    var res = state.engine.finalize(state.trackLabel, state.trackMuted);
    if (res && res.autoDetectMeta) {
      res.autoDetectMeta.manualStop = true;
      res.autoDetectMeta.wasListening = Boolean(wasListening);
    }
    state.stopPromise = Promise.resolve(res);
    return state.stopPromise;
  }

  /**
   * Decode an uploaded audio File (.wav, .mp3, .ogg, .webm, etc.) and auto-clip it.
   */
  function decodeAudioFile(file) {
    if (!file) return Promise.reject(new Error('No file selected.'));
    return file
      .arrayBuffer()
      .then(decodeAudioBytes)
      .then(function (audioBuf) {
        var mono = audioBufferToMono(audioBuf);
        var clipInfo = TootApp.DSP.autoClipAudio(mono.samples, mono.sampleRate);
        return {
          ok: clipInfo.ok,
          reason: clipInfo.reason || null,
          rawSamples: mono.samples,
          clippedSamples: clipInfo.clipped,
          sampleRate: mono.sampleRate,
          clipInfo: clipInfo
        };
      });
  }

  /**
   * Encode mono Float32Array samples into a downloadable 16-bit PCM WAV Blob.
   */
  function encodeWavBlob(samples, sampleRate) {
    var sr = sampleRate || 44100;
    var numSamples = samples.length;
    var buffer = new ArrayBuffer(44 + numSamples * 2);
    var view = new DataView(buffer);

    function writeStr(offset, str) {
      for (var i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sr, true);
    view.setUint32(28, sr * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);

    var offset = 44;
    for (var i = 0; i < numSamples; i++) {
      var s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }

    return new Blob([buffer], { type: 'audio/wav' });
  }

  if (root && typeof root.addEventListener === 'function') {
    root.addEventListener('pagehide', releaseMicStream);
    root.addEventListener('beforeunload', releaseMicStream);
  }

  TootApp.Audio = {
    unlockAudio: unlockAudio,
    ensureContext: ensureContext,
    prepareForCapture: prepareForCapture,
    restorePlaybackSession: restorePlaybackSession,
    samplesToAudioBuffer: samplesToAudioBuffer,
    audioBufferToMono: audioBufferToMono,
    playSound: playSound,
    playSequence: playSequence,
    playSimultaneous: playSimultaneous,
    setActiveRate: setActiveRate,
    stopChannel: stopChannel,
    stopAll: stopAll,
    isPlaying: isPlaying,
    listInputDevices: listInputDevices,
    setSelectedDevice: setSelectedDevice,
    getSelectedDevice: getSelectedDevice,
    hasWarmMic: hasWarmMic,
    warmMic: warmMic,
    releaseMic: releaseMicStream,
    setMicBoost: setMicBoost,
    getMicBoost: getMicBoost,
    startMicTest: startMicTest,
    stopMicTest: stopMicTest,
    isMicTesting: isMicTesting,
    startRecording: startRecording,
    stopRecording: stopRecording,
    createAutoDetectEngine: createAutoDetectEngine,
    scoreFartSignature: scoreFartSignature,
    startAutoDetect: startAutoDetect,
    stopAutoDetect: stopAutoDetect,
    isAutoDetecting: isAutoDetecting,
    isRecording: isRecording,
    isRecordingOrStarting: isRecordingOrStarting,
    decodeAudioBytes: decodeAudioBytes,
    decodeAudioFile: decodeAudioFile,
    encodeWavBlob: encodeWavBlob
  };
})(typeof window !== 'undefined' ? window : globalThis);
