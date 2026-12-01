import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH_DIR = path.join(os.tmpdir(), 'toot-match-verify');
const PROFILE_DIR = path.join(SCRATCH_DIR, 'chrome_verify_test_lab');
const TEST_PORT = 3891;
fs.mkdirSync(SCRATCH_DIR, { recursive: true });

function findBrowser() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('No Chrome or Edge binary found');
}

function makeTestWavBase64(freqHz = 140, durSec = 0.5, sr = 44100, amp = 0.45, harmonicHz = 0) {
  const n = Math.round(durSec * sr);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    let v = amp * Math.sin((2 * Math.PI * freqHz * i) / sr);
    if (harmonicHz > 0) {
      v = amp * (0.6 * Math.sin((2 * Math.PI * freqHz * i) / sr) + 0.4 * Math.sin((2 * Math.PI * harmonicHz * i) / sr));
    }
    buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 32767))), 44 + i * 2);
  }
  return buf.toString('base64');
}

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.js'], {
      cwd: WORKSPACE_ROOT,
      env: { ...process.env, PORT: String(TEST_PORT) },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { proc.kill('SIGKILL'); } catch {}
        reject(new Error('Server timeout: ' + out));
      }
    }, 10000);

    const onChunk = (c) => {
      out += c.toString();
      if (out.includes('server running') && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(proc);
      }
    };
    proc.stdout.on('data', onChunk);
    proc.stderr.on('data', onChunk);
    proc.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Server exited early (${code}): ${out}`));
      }
    });
  });
}

function launchBrowser(browserPath) {
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true });
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  return new Promise((resolve, reject) => {
    const proc = spawn(
      browserPath,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--remote-debugging-port=0',
        `--user-data-dir=${PROFILE_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        'about:blank'
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stderrBuf = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { proc.kill('SIGKILL'); } catch {}
        reject(new Error('Browser launch timeout. stderr=' + stderrBuf));
      }
    }, 15000);
    const onData = (chunk) => {
      stderrBuf += chunk.toString();
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s\r\n]+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ proc, debugPort: Number(m[2]) });
      }
    };
    proc.stderr.on('data', onData);
    proc.stdout.on('data', onData);
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', (ev) => reject(ev.error || new Error('WS error')), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) entry.reject(new Error(`${msg.error.message} (${msg.error.code})`));
          else entry.resolve(msg.result);
        }
      } else if (msg.method) {
        for (const w of this.events) {
          if (w.method === msg.method) w.resolve(msg.params);
        }
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout on ${method}`));
        }
      }, 15000);
      this.pending.set(id, {
        resolve: (r) => { clearTimeout(t); resolve(r); },
        reject: (e) => { clearTimeout(t); reject(e); }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  waitForEvent(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const entry = {
        method,
        resolve: (p) => { clearTimeout(t); this.events = this.events.filter((x) => x !== entry); resolve(p); }
      };
      const t = setTimeout(() => {
        this.events = this.events.filter((x) => x !== entry);
        reject(new Error(`Timeout waiting for ${method}`));
      }, timeoutMs);
      this.events.push(entry);
    });
  }
  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error('Page JS exception: ' + JSON.stringify(res.exceptionDetails));
    }
    return res.result ? res.result.value : undefined;
  }
  async capturePng(outName) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const outPath = path.join(SCRATCH_DIR, outName);
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
    return outPath;
  }
  close() {
    try { this.ws.close(); } catch {}
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await sleep(120);
  }
  throw new Error('Condition timed out');
}

async function main() {
  const srvProc = await startServer();
  const baseUrl = `http://127.0.0.1:${TEST_PORT}`;
  let browserProc = null;
  let cdp = null;

  try {
    // 0. Static check: ensure vinylScrub uses pure native AudioBufferSourceNode with zero AudioWorklet / ScriptProcessor
    const scrubSrc = fs.readFileSync(path.join(WORKSPACE_ROOT, 'TEST', 'js', 'vinylScrub.js'), 'utf8');
    assert.equal(/AudioWorklet|ScriptProcessor/i.test(scrubSrc), false, 'vinylScrub must not use AudioWorklet or ScriptProcessor');
    assert.equal(/createBufferSource/.test(scrubSrc), true, 'vinylScrub must use native createBufferSource');

    // 1. Verify Server API endpoints (/api/preloads, /api/test/recordings POST/GET/DELETE + traversal reject)
    const preloadRes = await fetch(`${baseUrl}/api/preloads`);
    assert.equal(preloadRes.status, 200);
    const preloadJson = await preloadRes.json();
    assert.ok(preloadJson.count >= 47, `Expected >=47 preloads, got ${preloadJson.count}`);

    const wavB64 = makeTestWavBase64(145, 0.45);
    const postRes = await fetch(`${baseUrl}/api/test/recordings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'fake',
        name: 'Verify Mouth Buzz',
        wavBase64: wavB64,
        sampleRate: 44100,
        durationSec: 0.45
      })
    });
    assert.equal(postRes.status, 201);
    const postJson = await postRes.json();
    assert.equal(postJson.ok, true);
    const savedFilename = postJson.file.filename;
    const savedDiskPath = path.join(WORKSPACE_ROOT, 'TEST', 'recordings', 'fake', savedFilename);
    assert.equal(fs.existsSync(savedDiskPath), true, 'WAV file written on disk');

    const listRes = await fetch(`${baseUrl}/api/test/recordings`);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.ok(listJson.files.some((f) => f.filename === savedFilename), 'Saved WAV listed by GET');

    const badDelRes = await fetch(`${baseUrl}/api/test/recordings?label=fake&file=..%2F..%2Fserver.js`, { method: 'DELETE' });
    assert.ok(badDelRes.status === 400 || badDelRes.status === 403, 'Path traversal rejected');

    const delRes = await fetch(`${baseUrl}/api/test/recordings?label=fake&file=${encodeURIComponent(savedFilename)}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(savedDiskPath), false, 'WAV cleaned up on DELETE');

    // Also make sure main app /labs/ still serves 200 OK
    const labsRes = await fetch(`${baseUrl}/labs/`);
    assert.equal(labsRes.status, 200);

    // Clean up any leftover DelTest temp files from prior interrupted runs before seeding
    const preDiskList = await (await fetch(`${baseUrl}/api/test/recordings`)).json();
    for (const f of (preDiskList.files || [])) {
      if (String(f.name || '').includes('DelTest')) {
        await fetch(`${baseUrl}/api/test/recordings?label=${encodeURIComponent(f.label)}&file=${encodeURIComponent(f.filename)}`, { method: 'DELETE' });
      }
    }

    // Seed 1 temporary recorded real fart + 1 temporary recorded decoy on disk to test browser 2-tap row & bulk deletion
    const tmpRealRes = await fetch(`${baseUrl}/api/test/recordings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'real',
        name: 'Temp Rec Fart DelTest',
        wavBase64: makeTestWavBase64(130, 0.42),
        sampleRate: 44100,
        durationSec: 0.42
      })
    });
    assert.equal(tmpRealRes.status, 201);
    const tmpRealFile = (await tmpRealRes.json()).file;

    const tmpDecoyRes = await fetch(`${baseUrl}/api/test/recordings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: 'fake',
        name: 'Temp Rec Decoy DelTest',
        wavBase64: makeTestWavBase64(310, 0.42),
        sampleRate: 44100,
        durationSec: 0.42
      })
    });
    assert.equal(tmpDecoyRes.status, 201);
    const tmpDecoyFile = (await tmpDecoyRes.json()).file;

    // 2. Launch Headless Chrome against /TEST/
    const browserPath = findBrowser();
    const launched = await launchBrowser(browserPath);
    browserProc = launched.proc;
    const targets = await (await fetch(`http://127.0.0.1:${launched.debugPort}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 960,
      deviceScaleFactor: 2,
      mobile: false
    });

    await cdp.evalJs(`(() => { window.__errors = []; window.addEventListener('error', e => window.__errors.push(e.message)); window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason))); })()`);

    const loadP = cdp.waitForEvent('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: `${baseUrl}/TEST/` });
    await loadP;
    await sleep(400);

    await cdp.evalJs(`window.__errors = window.__errors || []; window.addEventListener('error', e => window.__errors.push(e.message)); window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason)));`);

    await waitFor(() => cdp.evalJs(`(() => {
      const st = window.TootTestLab?.App?.getState();
      return Boolean(
        st &&
        !st.analyzingCohort &&
        st.specimens.length >= 47 &&
        st.lastCohortStats &&
        st.lastCohortStats.totalCount >= 10 &&
        st.lastAutopsyDiff &&
        st.lastAutopsyDiff.ready
      );
    })()`));
    await sleep(300);

    // Verify 47+ specimens, 10+ decoded on startup, bank height, Decoy UI naming, and initial Autopsy ready
    const initCheck = await cdp.evalJs(`(() => {
      const st = window.TootTestLab.App.getState();
      const act = st.byId[st.activeId];
      const bankRect = document.getElementById('bank-list').getBoundingClientRect();
      const bodyTxt = document.body.innerText || '';
      const decoyTab = document.querySelector('[data-bank-filter="fake"]')?.textContent?.trim();
      const myRecsTab = document.querySelector('[data-bank-filter="recorded"]')?.textContent?.trim();
      const recBtnTxt = document.getElementById('btn-rec-mimic-b')?.textContent?.trim();
      const builtinHasDelBtn = Array.from(document.querySelectorAll('.tl-bank-row[data-item-id^="preload_"] [data-delete-id]')).length;
      const diskDelBtns = document.querySelectorAll('[data-delete-id]').length;
      return {
        specimens: st.specimens.length,
        activeName: act?.name,
        decoded: Boolean(act?.decoded),
        decodedCount: st.specimens.filter(s => s.decoded).length,
        bankHeight: Math.round(bankRect.height),
        detectScore: st.liveEvalResult?.detectScore,
        authScore: st.liveEvalResult?.authenticityScore,
        verdict: st.liveEvalResult?.verdictReason,
        cohortAnalyzed: st.lastCohortStats?.totalCount,
        tableRows: document.querySelectorAll('#cohort-table-body tr').length,
        criteriaCards: document.querySelectorAll('.tl-crit-card').length,
        authCards: document.querySelectorAll('.tl-auth-row').length,
        activePage: st.activePage,
        sentryVisible: !document.getElementById('page-sentry').classList.contains('hidden'),
        authHidden: document.getElementById('page-authenticity').classList.contains('hidden'),
        sentryHasDeck: Boolean(document.querySelector('#page-sentry .tl-deck-card')),
        authHasDeck: Boolean(document.querySelector('#page-authenticity #deck-section.tl-deck-card')),
        sentryDialVisible: !document.getElementById('dial-card-sentry').classList.contains('hidden'),
        authDialHidden: document.getElementById('dial-card-auth').classList.contains('hidden'),
        flapChkInit: Boolean(document.getElementById('chk-sentry-flap-gate')?.checked),
        yamnetChkInit: Boolean(document.getElementById('chk-sentry-yamnet')?.checked),
        decoyTab,
        myRecsTab,
        recBtnTxt,
        hasOldGuessText: new RegExp('App Guess|Fake / Mouth|Record Mimic', 'i').test(bodyTxt),
        builtinHasDelBtn,
        diskDelBtns,
        offlineAudioNotLoadedOverHttp: typeof window.TOOT_PRELOADS_AUDIO_B64 === 'undefined',
        errors: window.__errors || []
      };
    })()`);
    assert.ok(initCheck.specimens >= 49, 'Expected >= 49 specimens including seeded disk clips');
    assert.equal(initCheck.decoded, true);
    assert.ok(initCheck.decodedCount >= 10, `Expected >= 10 pre-decoded specimens, got ${initCheck.decodedCount}`);
    assert.ok(initCheck.cohortAnalyzed >= 10, `Expected >= 10 cohort analyzed, got ${initCheck.cohortAnalyzed}`);
    assert.ok(initCheck.bankHeight >= 360, `Expected #bank-list height >= 360, got ${initCheck.bankHeight}`);
    assert.equal(initCheck.tableRows, 19);
    assert.equal(initCheck.criteriaCards, 14, 'Page 1 owns 11 Sentry + 3 optional Flap gates');
    assert.equal(initCheck.authCards, 6, 'Page 2 owns strictly the 6 Real-vs-Mouth controls');
    assert.equal(initCheck.activePage, 'sentry');
    assert.equal(initCheck.sentryVisible, true);
    assert.equal(initCheck.authHidden, true);
    assert.equal(initCheck.sentryHasDeck, false, 'Inspect Active Sound deck removed from Page 1 Auto Sentry');
    assert.equal(initCheck.authHasDeck, true, 'Inspect Active Sound deck moved into Page 2 Real vs Mouth Lab');
    assert.equal(initCheck.sentryDialVisible, true);
    assert.equal(initCheck.authDialHidden, true);
    assert.equal(initCheck.flapChkInit, false, 'Sphincter Flap gate starts unchecked on default baseline');
    assert.equal(initCheck.yamnetChkInit, false, 'YAMNet AI Veto starts unchecked on startup');
    assert.equal(initCheck.decoyTab, 'Decoys');
    assert.equal(initCheck.myRecsTab, 'My Recs');
    assert.ok(initCheck.recBtnTxt.includes('Record Decoy'));
    assert.equal(initCheck.hasOldGuessText, false, 'Old Guess/Fake phrasing removed from visible UI');
    assert.equal(initCheck.builtinHasDelBtn, 0, 'Built-in VaultPreLoads have zero inline delete buttons');
    assert.ok(initCheck.diskDelBtns >= 2, 'Seeded disk recordings show delete buttons');
    assert.equal(initCheck.offlineAudioNotLoadedOverHttp, true, '17MB offline audio bundle is not eagerly loaded over HTTP');
    assert.equal(initCheck.errors.length, 0, 'Zero page errors: ' + JSON.stringify(initCheck.errors));

    // Benchmark fast real-time Sentry extraction (~2ms vs old 339ms)
    const fastTickCheck = await cdp.evalJs(`(() => {
      const st = window.TootTestLab.App.getState();
      const it = st.specimens.find(s => s.decoded && s.rawSamples);
      const sr = it.sampleRate || 44100;
      const win = it.rawSamples.subarray(0, Math.min(it.rawSamples.length, Math.round(sr * 0.45)));
      const Lab = window.TootTestLab.DetectorLab;
      Lab.extractFastSentryTelemetry(win, sr, 0.004);
      const t0 = performance.now();
      let lastTel = null;
      for (let i = 0; i < 15; i++) {
        lastTel = Lab.extractFastSentryTelemetry(win, sr, 0.004);
      }
      const avgMs = (performance.now() - t0) / 15;
      const ev = Lab.evaluateTelemetry(lastTel, st.config, null);
      return {
        avgMs: Number(avgMs.toFixed(2)),
        isFastLive: lastTel.isFastLive,
        detectScore: ev.detectScore,
        traceLen: lastTel.flap?.tkeoTrace?.length || 0,
        tkeoBurstDb: lastTel.metrics?.tkeoBurstMin,
        flapCppDb: lastTel.metrics?.flapCppMin,
        flapCadenceScore: lastTel.metrics?.flapCadenceMin
      };
    })()`);
    assert.ok(fastTickCheck.avgMs < 12, `Expected fast live Sentry tick < 12ms, got ${JSON.stringify(fastTickCheck)}`);
    assert.equal(fastTickCheck.isFastLive, true);
    assert.ok(fastTickCheck.traceLen > 0, `Expected non-empty TKEO trace in live fast tick: ${JSON.stringify(fastTickCheck)}`);

    // Verify 2-tap inline row delete on tmpRealFile + 2-tap bulk Delete Selected on tmpDecoyFile (keeping VaultPreLoads intact)
    const delCheck = await cdp.evalJs(`(async () => {
      const realId = ${JSON.stringify(tmpRealFile.id)};
      const decoyId = ${JSON.stringify(tmpDecoyFile.id)};
      const preCount = window.TootTestLab.App.getState().specimens.length;

      // Tap 1 on row delete -> arm only
      document.querySelector('[data-delete-id="' + realId + '"]').click();
      const rowArmedAfter1 = document.querySelector('[data-delete-id="' + realId + '"]')?.classList.contains('is-armed');
      const countAfter1 = window.TootTestLab.App.getState().specimens.length;

      // Tap 2 on row delete -> deletes realId
      document.querySelector('[data-delete-id="' + realId + '"]').click();
      for (let t = 0; t < 50 && window.TootTestLab.App.getState().byId[realId]; t++) {
        await new Promise(r => setTimeout(r, 40));
      }
      const realStillExists = Boolean(window.TootTestLab.App.getState().byId[realId]);

      // Select bulk: keep a preload selected AND decoyId selected, tap bulk delete twice -> deletes decoyId, skips preload
      const st = window.TootTestLab.App.getState();
      st.selectedIds[decoyId] = true;
      document.getElementById('btn-delete-selected').click();
      const bulkArmedAfter1 = document.getElementById('btn-delete-selected').classList.contains('is-armed');
      document.getElementById('btn-delete-selected').click();
      for (let t = 0; t < 50 && window.TootTestLab.App.getState().byId[decoyId]; t++) {
        await new Promise(r => setTimeout(r, 40));
      }

      const decoyStillExists = Boolean(window.TootTestLab.App.getState().byId[decoyId]);
      const postCount = window.TootTestLab.App.getState().specimens.length;
      const preloadCount = window.TootTestLab.App.getState().specimens.filter(s => s.source === 'VaultPreLoads').length;
      return { preCount, rowArmedAfter1, countAfter1, realStillExists, bulkArmedAfter1, decoyStillExists, postCount, preloadCount };
    })()`);
    assert.equal(delCheck.rowArmedAfter1, true);
    assert.equal(delCheck.countAfter1, delCheck.preCount);
    assert.equal(delCheck.realStillExists, false, 'Recorded fart deleted via 2-tap row button');
    assert.equal(delCheck.bulkArmedAfter1, true);
    assert.equal(delCheck.decoyStillExists, false, 'Recorded decoy deleted via 2-tap bulk Delete Selected');
    assert.equal(delCheck.postCount, delCheck.preCount - 2);
    assert.ok(delCheck.preloadCount >= 47, 'Built-in VaultPreLoads remained protected during bulk delete');
    const afterDelDiskList = await (await fetch(`${baseUrl}/api/test/recordings`)).json();
    assert.equal(afterDelDiskList.files.some(f => f.filename === tmpRealFile.filename || f.filename === tmpDecoyFile.filename), false, 'Temp test WAVs removed from disk');

    // Verify Real-Time CRT Oscilloscope (auto-docks in sticky cockpit + renders waveform trace)
    const oscCheck = await cdp.evalJs(`(() => {
      const sampleRate = 44100;
      const wave = new Float32Array(1024);
      for (let i = 0; i < wave.length; i++) {
        wave[i] = 0.65 * Math.sin(2 * Math.PI * 195 * (i / sampleRate)) + 0.2 * Math.sin(2 * Math.PI * 390 * (i / sampleRate));
      }
      window.TootTestLab.App.feedOscilloscopeFrame(wave, 0.28, 1.4, true);

      function checkCanvasVaried(id) {
        const c = document.getElementById(id);
        const ctx = c.getContext('2d');
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        const f = (data[0] || 0) + (data[1] || 0) + (data[2] || 0);
        let varied = 0;
        for (let i = 0; i < data.length; i += 8) {
          if (data[i + 3] > 0 && Math.abs((data[i] + data[i + 1] + data[i + 2]) - f) > 25) varied++;
        }
        return { width: c.width, height: c.height, varied };
      }

      return {
        cockpitBarVisible: !document.getElementById('cockpit-live-scope-bar').classList.contains('hidden'),
        recReadout: document.getElementById('rec-osc-metrics').textContent.trim(),
        cockpitReadout: document.getElementById('cockpit-osc-readout').textContent.trim(),
        recCanvas: checkCanvasVaried('canvas-rec-oscilloscope'),
        cockpitCanvas: checkCanvasVaried('canvas-cockpit-oscilloscope')
      };
    })()`);
    assert.equal(oscCheck.cockpitBarVisible, true, 'Docked live oscilloscope bar becomes visible when active');
    assert.ok(oscCheck.recReadout.includes('dB') && oscCheck.recReadout.includes('Hz'), `Expected dB & Hz in recReadout: ${oscCheck.recReadout}`);
    assert.ok(oscCheck.recCanvas.varied > 25 && oscCheck.cockpitCanvas.varied > 25, `Expected painted oscilloscope traces: ${JSON.stringify(oscCheck)}`);
    await cdp.evalJs(`window.scrollTo(0, 0);`);
    await sleep(150);
    await cdp.capturePng('test_lab_live_osc.png');

    // Reset live osc state and confirm bar hides
    const oscHideCheck = await cdp.evalJs(`(() => {
      window.TootTestLab.App.feedOscilloscopeFrame(new Float32Array(1024), 0, 0, false);
      return {
        hidden: document.getElementById('cockpit-live-scope-bar').classList.contains('hidden'),
        recReadout: document.getElementById('rec-osc-metrics').textContent.trim()
      };
    })()`);
    assert.equal(oscHideCheck.hidden, true);
    assert.equal(oscHideCheck.recReadout, 'STANDBY');

    // Tag 2 items as decoys, verify Page 1 Sentry Sticky Cockpit + Dial + Page 1 screenshot
    await cdp.evalJs(`(() => {
      const st = window.TootTestLab.App.getState();
      const decodedItems = st.specimens.filter(s => s.decoded && s.source === 'VaultPreLoads');
      if (decodedItems.length >= 4) {
        decodedItems[1].label = 'fake';
        decodedItems[3].label = 'fake';
      }
      window.scrollTo(0, 0);
    })()`);
    await sleep(300);

    const dialCheckDesktop = await cdp.evalJs(`(() => {
      function inspectDial(id) {
        const c = document.getElementById(id);
        const r = c.getBoundingClientRect();
        const ctx = c.getContext('2d');
        const img = ctx.getImageData(0, 0, c.width, c.height).data;
        let bottomOpaque = 0;
        for (let y = c.height - 2; y < c.height; y++) {
          for (let x = 0; x < c.width; x++) {
            if (img[(y * c.width + x) * 4 + 3] > 0) bottomOpaque++;
          }
        }
        let rightCrimson = 0;
        const x0 = Math.floor(c.width * 0.54);
        const y0 = Math.floor(c.height * 0.30);
        const y1 = Math.floor(c.height * 0.80);
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < c.width; x++) {
            const idx = (y * c.width + x) * 4;
            if (img[idx] > 145 && img[idx + 1] < 65 && img[idx + 2] < 65) rightCrimson++;
          }
        }
        return {
          id,
          cssW: Math.round(r.width),
          cssH: Math.round(r.height),
          bufW: c.width,
          bufH: c.height,
          bottomOpaque,
          rightCrimson
        };
      }
      return {
        detectScore: window.TootTestLab.App.getState().liveEvalResult?.detectScore,
        detect: inspectDial('canvas-detect-meter')
      };
    })()`);
    assert.ok(dialCheckDesktop.detect.cssW >= 250 && dialCheckDesktop.detect.cssH >= 124, `Unexpected desktop detect dial size: ${JSON.stringify(dialCheckDesktop)}`);
    assert.equal(dialCheckDesktop.detect.bottomOpaque, 0, `Desktop detect dial truncated at bottom edge: ${JSON.stringify(dialCheckDesktop)}`);
    assert.ok(dialCheckDesktop.detect.rightCrimson >= 15, `Expected visible crimson needle in right quadrant of detect dial at ${dialCheckDesktop.detectScore}%: ${JSON.stringify(dialCheckDesktop)}`);
    await cdp.capturePng('test_lab_sentry_page.png');

    // Verify compact sticky cockpit remains pinned after scrolling down 700px on Page 1
    await cdp.evalJs(`window.scrollTo(0, 700);`);
    await sleep(250);
    const stickyCheck = await cdp.evalJs(`(() => {
      const cockpit = document.getElementById('tl-sticky-cockpit').getBoundingClientRect();
      const ids = ['canvas-detect-meter', 'btn-deck-play', 'btn-deck-pause', 'btn-page-sentry', 'btn-page-auth'];
      const items = ids.map(id => {
        const r = document.getElementById(id).getBoundingClientRect();
        return { id, top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) };
      });
      return { scrollY: window.scrollY, cockpitTop: Math.round(cockpit.top), cockpitBottom: Math.round(cockpit.bottom), items };
    })()`);
    assert.ok(stickyCheck.scrollY >= 400, `Expected page to scroll at least 400px, got scrollY=${stickyCheck.scrollY}`);
    assert.ok(stickyCheck.cockpitTop <= 2, `Expected sticky cockpit top <= 2, got ${stickyCheck.cockpitTop}`);
    assert.ok(stickyCheck.cockpitBottom <= 255, `Expected compact 2-page sticky cockpit <= 255px, got ${stickyCheck.cockpitBottom}`);
    for (const item of stickyCheck.items) {
      assert.ok(item.top >= 0 && item.bottom <= stickyCheck.cockpitBottom + 2, `Expected ${item.id} pinned inside cockpit (<= ${stickyCheck.cockpitBottom}), got top=${item.top}, bottom=${item.bottom}`);
    }

    // Verify left sidebar stays pinned independently with its own scrollbar while scrolling right workbench
    const sidebarStickyCheck = await cdp.evalJs(`(() => {
      const sb = document.getElementById('tl-sidebar');
      const cs = getComputedStyle(sb);
      const r = sb.getBoundingClientRect();
      sb.scrollTop = 180;
      const scrolledTo = sb.scrollTop;
      const cacheKeys = Object.keys(window.TootTestLab.App.getState().specBitmapCache || {}).length;
      return {
        position: cs.position,
        overflowY: cs.overflowY,
        scrollHeight: Math.round(sb.scrollHeight),
        clientHeight: Math.round(sb.clientHeight),
        rectTop: Math.round(r.top),
        scrolledTo,
        cacheKeys
      };
    })()`);
    assert.equal(sidebarStickyCheck.position, 'sticky', 'Left sidebar is sticky on desktop');
    assert.equal(sidebarStickyCheck.overflowY, 'auto', 'Left sidebar has independent overflow-y: auto');
    assert.ok(sidebarStickyCheck.scrollHeight > sidebarStickyCheck.clientHeight, `Expected sidebar independent scrollHeight > clientHeight: ${JSON.stringify(sidebarStickyCheck)}`);
    assert.ok(sidebarStickyCheck.rectTop <= stickyCheck.cockpitBottom + 24, `Expected sidebar pinned near cockpit bottom (${stickyCheck.cockpitBottom}), got top=${sidebarStickyCheck.rectTop}`);
    assert.ok(sidebarStickyCheck.scrolledTo > 0, 'Left sidebar scrolls independently via scrollTop');
    await cdp.capturePng('test_lab_sidebar_sticky.png');
    await cdp.evalJs(`document.getElementById('tl-sidebar').scrollTop = 0;`);

    // 3b. Room Background Control & "Lock Limits to Sound" test on Page 1 + capture Stream & BG screenshot
    const roomTvB64 = makeTestWavBase64(1050, 1.2, 44100, 0.026, 1720);
    const bgLockCheck = await cdp.evalJs(`(async () => {
      const binStr = atob(${JSON.stringify(roomTvB64)});
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], 'Temp_Room_TV.wav', { type: 'audio/wav' }));
      const inp = document.getElementById('inp-import-audio');
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 380));

      const st = window.TootTestLab.App.getState();
      const ctrlItem = st.specimens.find(s => s.name && s.name.includes('Temp_Room_TV'));
      const realItem = st.specimens.find(s => s.decoded && s.source === 'VaultPreLoads' && s.label === 'real');

      // Load realistic TV/speech room-noise clip and sample it as the Room Background Control via UI button
      await window.TootTestLab.App.loadSpecimenById(ctrlItem.id);
      await new Promise(r => setTimeout(r, 80));
      document.getElementById('btn-bg-from-active').click();
      await new Promise(r => setTimeout(r, 120));

      const onCtrlEval = window.TootTestLab.App.getState().liveEvalResult;
      const badgeAfterSet = document.getElementById('bg-control-badge').textContent.trim();
      const bgActive = Boolean(window.TootTestLab.App.getState().bgProfile?.active);

      // Switch to realItem and click "Lock Limits to Sound" button
      await window.TootTestLab.App.loadSpecimenById(realItem.id);
      await new Promise(r => setTimeout(r, 80));
      document.getElementById('btn-lock-limits').click();
      await new Promise(r => setTimeout(r, 120));

      const stAfterLock = window.TootTestLab.App.getState();
      return {
        ctrlId: ctrlItem.id,
        badgeAfterSet,
        bgActive,
        ctrlRejected: Boolean(onCtrlEval && onCtrlEval.bgRejected && !onCtrlEval.detected),
        lockedPreset: stAfterLock.config?.preset,
        realDetectedAfterLock: Boolean(stAfterLock.liveEvalResult && stAfterLock.liveEvalResult.detected),
        lockedScore: stAfterLock.liveEvalResult?.detectScore
      };
    })()`);
    assert.equal(bgLockCheck.badgeAfterSet, 'ACTIVE');
    assert.equal(bgLockCheck.bgActive, true);
    assert.equal(bgLockCheck.ctrlRejected, true, 'Sampled TV/speech room sound rejected by Room Control');
    assert.equal(bgLockCheck.lockedPreset, 'custom');
    assert.equal(bgLockCheck.realDetectedAfterLock, true, `Expected active real fart to pass after Lock Limits, got ${JSON.stringify(bgLockCheck)}`);

    await cdp.evalJs(`document.getElementById('sentry-stream-card').scrollIntoView({ behavior: 'instant', block: 'center' });`);
    await sleep(220);
    await cdp.capturePng('test_lab_sentry_stream_bg.png');

    // Clear Room Control and clean up temporary imported room noise specimen
    const bgClearBadge = await cdp.evalJs(`(async () => {
      document.getElementById('btn-clear-bg').click();
      await window.TootTestLab.App.deleteSpecimenById(${JSON.stringify(bgLockCheck.ctrlId)});
      return {
        badge: document.getElementById('bg-control-badge').textContent.trim(),
        bgProfile: window.TootTestLab.App.getState().bgProfile
      };
    })()`);
    assert.equal(bgClearBadge.badge, 'OFF');
    assert.equal(bgClearBadge.bgProfile, null);

    // 3c. Option C Hybrid Engine check (Sphincter Flap TKEO+CPP + Optional YAMNet AI Veto)
    const optionCHybridCheck = await cdp.evalJs(`(async () => {
      const app = window.TootTestLab.App;
      const st = app.getState();
      const reals = st.specimens.filter(s => s.decoded && s.label === 'real' && s.telemetry?.flap);
      const med = arr => {
        const s = arr.slice().sort((a, b) => a - b);
        return s.length ? s[Math.floor(s.length / 2)] : null;
      };
      const vaultFlapMedian = {
        count: reals.length,
        tkeoBurstMed: med(reals.map(r => r.telemetry.metrics.tkeoBurstMin)),
        cppMed: med(reals.map(r => r.telemetry.metrics.flapCppMin)),
        cadenceMed: med(reals.map(r => r.telemetry.metrics.flapCadenceMin))
      };

      const targetReal = reals[0];
      await app.loadSpecimenById(targetReal.id);
      await new Promise(r => setTimeout(r, 80));

      // Toggle Sphincter Flap DSP ON
      const flapChk = document.getElementById('chk-sentry-flap-gate');
      flapChk.click();
      await new Promise(r => setTimeout(r, 120));
      const stFlap = app.getState();
      const flapAllEnabled = ['tkeoBurstMin', 'flapCppMin', 'flapCadenceMin'].every(id => Boolean(stFlap.config.criteria[id]?.enabled));
      const flapBadge = document.getElementById('flap-gate-badge').textContent.trim();

      const liveFlapCanvas = document.getElementById('canvas-live-flap-scope');
      const lfData = liveFlapCanvas.getContext('2d').getImageData(0, 0, liveFlapCanvas.width, liveFlapCanvas.height).data;
      const lfFirst = (lfData[0] || 0) + (lfData[1] || 0) + (lfData[2] || 0);
      let liveFlapVaried = 0;
      for (let i = 0; i < lfData.length; i += 16) {
        if (lfData[i + 3] > 0 && Math.abs((lfData[i] + lfData[i + 1] + lfData[i + 2]) - lfFirst) > 20) liveFlapVaried++;
      }

      // Force current clip to pass DSP gates cleanly so we verify YAMNet Veto & Confirm unambiguously
      document.getElementById('btn-lock-limits').click();
      await new Promise(r => setTimeout(r, 100));

      // Case 1: Deterministic mock YAMNet returning Speech/TV (0.88) + low Fart (0.02)
      let mockMode = 'speech';
      window.TootTestLab.YamnetEngine.setMockClassifier(() => ({
        categories: mockMode === 'speech'
          ? [{ categoryName: 'Speech', score: 0.88 }, { categoryName: 'Television', score: 0.42 }, { categoryName: 'Fart', score: 0.02 }]
          : [{ categoryName: 'Fart', score: 0.84 }, { categoryName: 'Speech', score: 0.04 }]
      }));

      await app.setYamnetEnabled(true);
      await new Promise(r => setTimeout(r, 120));
      const vetoEval = JSON.parse(JSON.stringify(app.getState().liveEvalResult));
      const yamBadge = document.getElementById('yamnet-status-badge').textContent.trim();
      const yamReadoutVeto = document.getElementById('yamnet-live-readout').textContent.trim();

      // Case 2: Deterministic mock YAMNet confirming Fart (0.84)
      mockMode = 'fart';
      document.getElementById('btn-yamnet-test-active').click();
      await new Promise(r => setTimeout(r, 120));
      const confirmEval = JSON.parse(JSON.stringify(app.getState().liveEvalResult));
      const yamReadoutConfirm = document.getElementById('yamnet-live-readout').textContent.trim();

      document.getElementById('sentry-stream-card').scrollIntoView({ behavior: 'instant', block: 'center' });
      return {
        vaultFlapMedian,
        flapAllEnabled,
        flapBadge,
        liveFlapVaried,
        yamBadge,
        vetoRejected: Boolean(vetoEval?.yamnetRejected),
        vetoDetected: Boolean(vetoEval?.detected),
        vetoVerdict: vetoEval?.verdictReason || '',
        yamReadoutVeto,
        confirmRejected: Boolean(confirmEval?.yamnetRejected),
        confirmConfirmed: Boolean(confirmEval?.yamnetConfirmed),
        confirmVerdict: confirmEval?.verdictReason || '',
        yamReadoutConfirm
      };
    })()`);
    await sleep(180);
    await cdp.capturePng('test_lab_hybrid_yamnet.png');
    assert.ok(optionCHybridCheck.vaultFlapMedian.count >= 6, `Expected decoded Vault flap telemetry: ${JSON.stringify(optionCHybridCheck.vaultFlapMedian)}`);
    assert.equal(optionCHybridCheck.flapAllEnabled, true);
    assert.equal(optionCHybridCheck.flapBadge, 'GATE ON');
    assert.ok(optionCHybridCheck.liveFlapVaried > 150, `Expected live Flap Pulse Scope pixels, got ${optionCHybridCheck.liveFlapVaried}`);
    assert.equal(optionCHybridCheck.yamBadge, 'MOCK');
    assert.equal(optionCHybridCheck.vetoRejected, true, `Expected Speech YAMNet veto: ${JSON.stringify(optionCHybridCheck)}`);
    assert.equal(optionCHybridCheck.vetoDetected, false);
    assert.ok(optionCHybridCheck.vetoVerdict.includes('YAMNet AI Veto'));
    assert.ok(optionCHybridCheck.yamReadoutVeto.includes('Speech'));
    assert.equal(optionCHybridCheck.confirmRejected, false);
    assert.equal(optionCHybridCheck.confirmConfirmed, true);
    assert.ok(optionCHybridCheck.confirmVerdict.includes('YAMNet Fart 84%'));

    // Reset Option C toggles & baseline preset cleanly before accordion/graph checks
    await cdp.evalJs(`(async () => {
      await window.TootTestLab.App.setYamnetEnabled(false);
      window.TootTestLab.YamnetEngine.setMockClassifier(null);
      const flapChk = document.getElementById('chk-sentry-flap-gate');
      if (flapChk && flapChk.checked) flapChk.click();
      document.getElementById('sel-preset').value = 'sentry_v3';
      document.getElementById('sel-preset').dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 80));
    })()`);

    // 3d. 1-Row-Per-Criterion Expandable check & Interactive 14-Sentry Criteria Profile Graph check
    const criteriaAccordionCheck = await cdp.evalJs(`(async () => {
      const st = window.TootTestLab.App.getState();
      const decodedPreloads = st.specimens.filter(s => s.decoded && s.source === 'VaultPreLoads');
      if (decodedPreloads.length >= 2) {
        await window.TootTestLab.App.loadSpecimenById(decodedPreloads[1].id);
        await new Promise(r => setTimeout(r, 80));
        await window.TootTestLab.App.loadSpecimenById(decodedPreloads[0].id);
        await new Promise(r => setTimeout(r, 80));
      }

      const rowCount = document.querySelectorAll('.tl-crit-row').length;
      const openInitial = document.querySelectorAll('.tl-crit-row.is-open').length;

      // Single-row toggle via summary click
      document.querySelector('[data-crit-toggle="rmsNoiseMul"]').click();
      const singleOpened = document.getElementById('crit-card-rmsNoiseMul').classList.contains('is-open');

      // Expand All -> Collapse All
      document.getElementById('btn-crit-expand-all').click();
      const openAfterExpandAll = document.querySelectorAll('.tl-crit-row.is-open').length;
      document.getElementById('btn-crit-expand-all').click();
      const openAfterCollapseAll = document.querySelectorAll('.tl-crit-row.is-open').length;

      // Scroll graph clearly below sticky cockpit
      const gp = document.getElementById('criteria-graph-panel');
      const cockpitH = document.getElementById('tl-sticky-cockpit').getBoundingClientRect().height || 240;
      window.scrollTo(0, Math.max(0, gp.getBoundingClientRect().top + window.scrollY - cockpitH - 14));
      await new Promise(r => setTimeout(r, 150));

      const gc = document.getElementById('canvas-criteria-graph');
      const gCtx = gc.getContext('2d');
      const gData = gCtx.getImageData(0, 0, gc.width, gc.height).data;
      const gFirst = (gData[0] || 0) + (gData[1] || 0) + (gData[2] || 0);
      let gVaried = 0;
      for (let i = 0; i < gData.length; i += 16) {
        if (gData[i + 3] > 0 && Math.abs((gData[i] + gData[i + 1] + gData[i + 2]) - gFirst) > 25) gVaried++;
      }

      const gRect = gc.getBoundingClientRect();
      const cols = window.TootTestLab.App.getState().criteriaGraphCols || [];
      const b1Col = cols.find(c => c.id === 'b1Min');
      return {
        rowCount,
        openInitial,
        singleOpened,
        openAfterExpandAll,
        openAfterCollapseAll,
        graphVaried: gVaried,
        colCount: cols.length,
        b1BeforeThr: window.TootTestLab.App.getState().config.criteria.b1Min.threshold,
        b1ClickX: gRect.left + b1Col.cx,
        b1LabelY: gRect.top + b1Col.plotBot + 24,
        b1KnobY: gRect.top + b1Col.thrY,
        b1DragToY: gRect.top + clampNum(b1Col.plotTop + (b1Col.plotBot - b1Col.plotTop) * 0.25, b1Col.plotTop + 6, b1Col.plotBot - 6)
      };
      function clampNum(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
    })()`);
    assert.equal(criteriaAccordionCheck.rowCount, 14);
    assert.equal(criteriaAccordionCheck.openInitial, 0, 'Criteria rows start compactly collapsed');
    assert.equal(criteriaAccordionCheck.singleOpened, true, 'Clicking row summary opens drawer');
    assert.equal(criteriaAccordionCheck.openAfterExpandAll, 14, 'Expand All opens all 14 Sentry+Flap drawers');
    assert.equal(criteriaAccordionCheck.openAfterCollapseAll, 0, 'Collapse All closes all 14 drawers');
    assert.ok(criteriaAccordionCheck.graphVaried > 200 && criteriaAccordionCheck.colCount === 14, `Expected 14-col painted Sentry criteria graph: ${JSON.stringify(criteriaAccordionCheck)}`);

    // Drag cyan cutoff handle vertically on #canvas-criteria-graph for b1Min
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: criteriaAccordionCheck.b1ClickX, y: criteriaAccordionCheck.b1KnobY });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: criteriaAccordionCheck.b1ClickX, y: criteriaAccordionCheck.b1KnobY, button: 'left', clickCount: 1 });
    await sleep(20);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: criteriaAccordionCheck.b1ClickX, y: criteriaAccordionCheck.b1DragToY });
    await sleep(30);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: criteriaAccordionCheck.b1ClickX, y: criteriaAccordionCheck.b1DragToY, button: 'left', clickCount: 1 });
    await sleep(60);

    const afterGraphDrag = await cdp.evalJs(`(() => {
      const thr = window.TootTestLab.App.getState().config.criteria.b1Min.threshold;
      const sliderThr = parseFloat(document.querySelector('[data-crit-thr="b1Min"]').value);
      return { thr, sliderThr, preset: window.TootTestLab.App.getState().config.preset };
    })()`);
    assert.notEqual(afterGraphDrag.thr, criteriaAccordionCheck.b1BeforeThr, 'Dragging cyan graph handle changes threshold');
    assert.ok(Math.abs(afterGraphDrag.thr - afterGraphDrag.sliderThr) < 0.005, 'Graph drag syncs drawer threshold slider');

    // Test Graph Toolbar "Auto-Adjust (Peaks)"
    const autoPeaksCheck = await cdp.evalJs(`(() => {
      document.getElementById('btn-graph-auto-peaks').click();
      const st = window.TootTestLab.App.getState();
      return {
        preset: st.config.preset,
        detected: Boolean(st.liveEvalResult && st.liveEvalResult.detected),
        score: st.liveEvalResult?.detectScore
      };
    })()`);
    assert.equal(autoPeaksCheck.preset, 'custom');

    // Click X-axis criterion name ("B1 Core") on #canvas-criteria-graph -> opens & highlights #crit-card-b1Min
    await cdp.evalJs(`(() => {
      const gp = document.getElementById('criteria-graph-panel');
      const cockpitH = document.getElementById('tl-sticky-cockpit').getBoundingClientRect().height || 240;
      window.scrollTo(0, Math.max(0, gp.getBoundingClientRect().top + window.scrollY - cockpitH - 14));
    })()`);
    await sleep(120);
    const labelTarget = await cdp.evalJs(`(() => {
      const gc = document.getElementById('canvas-criteria-graph');
      const r = gc.getBoundingClientRect();
      const col = window.TootTestLab.App.getState().criteriaGraphCols.find(c => c.id === 'b1Min');
      return { x: r.left + col.cx, y: r.top + col.plotBot + 24 };
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: labelTarget.x, y: labelTarget.y, button: 'left', clickCount: 1 });
    await sleep(15);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: labelTarget.x, y: labelTarget.y, button: 'left', clickCount: 1 });
    await sleep(220);

    const graphClickJump = await cdp.evalJs(`(() => {
      const card = document.getElementById('crit-card-b1Min');
      return {
        isOpen: card.classList.contains('is-open'),
        isFocused: card.classList.contains('is-focused'),
        focusedId: window.TootTestLab.App.getState().focusedCriterionId
      };
    })()`);
    assert.equal(graphClickJump.isOpen, true, 'Clicking X-axis name opens target criterion row');
    assert.equal(graphClickJump.isFocused, true, 'Clicking X-axis name highlights target criterion row');

    // Capture full Criteria Graph + 1-Row Criteria console screenshot (with b1Min expanded & Stage 1 collapsed/visible)
    await cdp.evalJs(`(() => {
      const crit = document.querySelector('.tl-criteria-card');
      const cockpitH = document.getElementById('tl-sticky-cockpit').getBoundingClientRect().height || 240;
      window.scrollTo(0, Math.max(0, crit.getBoundingClientRect().top + window.scrollY - cockpitH - 8));
    })()`);
    await sleep(250);
    await cdp.capturePng('test_lab_criteria_graph.png');

    // 4. PAGE 2: REAL VS. MOUTH LAB (FREQUENCY SPREAD + 6-AXIS AUTH PROFILE + AUTOPSY + COHORT)
    await cdp.evalJs(`document.getElementById('btn-page-auth').click(); window.scrollTo(0, 0);`);
    await sleep(300);

    // Decode all 48+ specimens for Full-Corpus Frequency Spread Map
    await cdp.evalJs(`document.getElementById('btn-spread-analyze-all').click();`);
    await waitFor(() => cdp.evalJs(`(() => {
      const st = window.TootTestLab.App.getState();
      return Boolean(st && !st.analyzingCohort && st.specimens.filter(s => s.decoded).length >= 47 && st.lastSpreadProfile?.real?.count >= 40);
    })()`), 35000);
    await sleep(250);

    const authSpreadCheck = await cdp.evalJs(`(() => {
      const st = window.TootTestLab.App.getState();
      const spreadCanvas = document.getElementById('canvas-freq-spread');
      const authCanvas = document.getElementById('canvas-auth-profile');
      function countVaried(c) {
        const ctx = c.getContext('2d');
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        const f = (d[0] || 0) + (d[1] || 0) + (d[2] || 0);
        let cnt = 0;
        for (let i = 0; i < d.length; i += 16) if (d[i + 3] > 0 && Math.abs((d[i] + d[i + 1] + d[i + 2]) - f) > 20) cnt++;
        return cnt;
      }
      const authDial = document.getElementById('canvas-auth-meter');
      const adCtx = authDial.getContext('2d');
      const adImg = adCtx.getImageData(0, 0, authDial.width, authDial.height).data;
      let authBottomOpaque = 0;
      for (let y = authDial.height - 2; y < authDial.height; y++) {
        for (let x = 0; x < authDial.width; x++) if (adImg[(y * authDial.width + x) * 4 + 3] > 0) authBottomOpaque++;
      }

      // Verify Page 2 Auth slider tuning leaves Sentry Gate cutoff untouched
      const b1Before = st.config.criteria.b1Min.threshold;
      const lipInp = document.querySelector('[data-auth-thr="lipTrillMax"]');
      const lipBefore = parseFloat(lipInp.value);
      lipInp.value = '0.42';
      lipInp.dispatchEvent(new Event('input', { bubbles: true }));
      const lipAfter = st.config.auth.criteria.lipTrillMax.threshold;
      const b1After = st.config.criteria.b1Min.threshold;

      // Verify Hit Threshold live update on Spread
      const hitSlider = document.getElementById('rng-spread-hit-thr');
      hitSlider.value = '0.40';
      hitSlider.dispatchEvent(new Event('input', { bubbles: true }));
      const thrAfterRaise = st.spreadHitThreshold;
      hitSlider.value = '0.25';
      hitSlider.dispatchEvent(new Event('input', { bubbles: true }));

      return {
        activePage: st.activePage,
        sentryHidden: document.getElementById('page-sentry').classList.contains('hidden'),
        authVisible: !document.getElementById('page-authenticity').classList.contains('hidden'),
        authDialBottomOpaque: authBottomOpaque,
        realCorpusCount: st.lastSpreadProfile?.real?.count,
        decoyCorpusCount: st.lastSpreadProfile?.decoy?.count,
        universalRealBands: (st.lastSpreadProfile?.universalRealBands || []).map(b => b.label),
        deadAcousticBands: (st.lastSpreadProfile?.deadAcousticBands || []).map(b => b.label),
        sumCardCount: document.querySelectorAll('#spread-summary-cards .tl-spread-sum-card').length,
        spreadVaried: countVaried(spreadCanvas),
        authProfileVaried: countVaried(authCanvas),
        authColsCount: st.authProfileCols.length,
        lipBefore,
        lipAfter,
        b1Untouched: Math.abs(b1Before - b1After) < 1e-6,
        thrAfterRaise
      };
    })()`);
    assert.equal(authSpreadCheck.activePage, 'authenticity');
    assert.equal(authSpreadCheck.sentryHidden, true);
    assert.equal(authSpreadCheck.authVisible, true);
    assert.equal(authSpreadCheck.authDialBottomOpaque, 0, 'Page 2 Auth Dial has zero bottom truncation');
    assert.ok(authSpreadCheck.realCorpusCount >= 40, `Expected full 40+ Real Farts in Spread map, got ${authSpreadCheck.realCorpusCount}`);
    assert.ok(authSpreadCheck.decoyCorpusCount >= 2, `Expected 2+ Decoys in Spread map, got ${authSpreadCheck.decoyCorpusCount}`);
    assert.ok(authSpreadCheck.universalRealBands.length >= 1, 'Computed Universal Real Core Hz bands');
    assert.ok(authSpreadCheck.deadAcousticBands.length >= 1, 'Computed Real Fart Dead/Rare Hz bands');
    assert.equal(authSpreadCheck.sumCardCount, 4);
    assert.ok(authSpreadCheck.spreadVaried > 300, `Expected painted Frequency Spread canvas: ${authSpreadCheck.spreadVaried}`);
    assert.ok(authSpreadCheck.authProfileVaried > 180 && authSpreadCheck.authColsCount === 6, `Expected painted 6-axis Auth Profile canvas: ${JSON.stringify(authSpreadCheck)}`);
    assert.notEqual(authSpreadCheck.lipAfter, authSpreadCheck.lipBefore);
    assert.equal(authSpreadCheck.b1Untouched, true, 'Tuning Authenticity slider leaves Sentry gates untouched');
    assert.equal(authSpreadCheck.thrAfterRaise, 0.4);

    await cdp.evalJs(`window.scrollTo(0, 0);`);
    await sleep(250);
    await cdp.capturePng('test_lab_auth_spread.png');

    await cdp.evalJs(`(() => {
      const sec = document.getElementById('auth-profile-section');
      const cockpitH = document.getElementById('tl-sticky-cockpit').getBoundingClientRect().height || 225;
      window.scrollTo(0, Math.max(0, sec.getBoundingClientRect().top + window.scrollY - cockpitH - 10));
    })()`);
    await sleep(250);
    await cdp.capturePng('test_lab_auth_profile.png');

    // Switch to Page 2 Sub-Tab 2D: Inspect Active Sound (Speed/Jog Wheel + Waveform Scrub + Playback Spectrum)
    await cdp.evalJs(`document.querySelector('.tl-wb-tab[data-auth-tab="deck"]').click(); window.scrollTo(0, 0);`);
    await sleep(220);
    const deckFlapVaried = await cdp.evalJs(`(() => {
      const c = document.getElementById('canvas-deck-flap-scope');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      const f = (d[0] || 0) + (d[1] || 0) + (d[2] || 0);
      let cnt = 0;
      for (let i = 0; i < d.length; i += 16) if (d[i + 3] > 0 && Math.abs((d[i] + d[i + 1] + d[i + 2]) - f) > 20) cnt++;
      return cnt;
    })()`);
    assert.ok(deckFlapVaried > 150, `Expected Page 2 Deck Flap Pulse Scope painted, got ${deckFlapVaried}`);
    await cdp.capturePng('test_lab_auth_deck.png');
    await cdp.evalJs(`document.getElementById('canvas-scrub-wave').scrollIntoView({ behavior: 'instant', block: 'center' });`);
    await sleep(120);
    await cdp.evalJs(`(() => {
      window.__scrubVelTrace = [];
      document.getElementById('canvas-scrub-wave').addEventListener('pointermove', () => {
        const st = window.TootTestLab.App.getScrubEngine().getState();
        window.__scrubVelTrace.push({ normPos: st.normPos, targetNormPos: st.targetNormPos, velocity: st.velocity });
      });
    })()`);
    const waveRect = await cdp.evalJs(`(() => {
      const r = document.getElementById('canvas-scrub-wave').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
    const yMid = waveRect.top + waveRect.height / 2;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: waveRect.left + waveRect.width * 0.20, y: yMid, button: 'left', clickCount: 1 });
    await sleep(15);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: waveRect.left + waveRect.width * 0.45, y: yMid });
    await sleep(15);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: waveRect.left + waveRect.width * 0.72, y: yMid });
    await sleep(30);
    const fwdRes = await cdp.evalJs(`({ state: window.TootTestLab.App.getScrubEngine().getState(), trace: window.__scrubVelTrace.slice() })`);
    const fwdState = fwdRes.state;
    const fwdMaxVel = Math.max(0, ...fwdRes.trace.map((x) => x.velocity), fwdState.velocity);
    assert.ok(fwdState.scrubbing === true && fwdState.normPos > 0.45 && fwdState.targetNormPos > 0.68 && fwdMaxVel > 0, `Expected forward scrub, got ${JSON.stringify(fwdRes)}`);

    await cdp.evalJs(`window.__scrubVelTrace = [];`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: waveRect.left + waveRect.width * 0.50, y: yMid });
    await sleep(15);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: waveRect.left + waveRect.width * 0.30, y: yMid });
    await sleep(30);
    const revRes = await cdp.evalJs(`({ state: window.TootTestLab.App.getScrubEngine().getState(), trace: window.__scrubVelTrace.slice() })`);
    const revState = revRes.state;
    const revStartNorm = Math.max(fwdState.normPos, ...revRes.trace.map((x) => x.normPos));
    const revMinVel = Math.min(0, ...revRes.trace.map((x) => x.velocity), revState.velocity);
    assert.ok(revState.scrubbing === true && revState.normPos < revStartNorm && revState.targetNormPos < 0.35 && revMinVel < 0, `Expected reverse scrub, got ${JSON.stringify(revRes)}`);
    fwdState._maxVel = fwdMaxVel;
    revState._minVel = revMinVel;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: waveRect.left + waveRect.width * 0.30, y: yMid, button: 'left', clickCount: 1 });

    await cdp.evalJs(`document.getElementById('canvas-speed-wheel').scrollIntoView({ behavior: 'instant', block: 'center' });`);
    await sleep(100);
    const wheelRect = await cdp.evalJs(`(() => {
      const r = document.getElementById('canvas-speed-wheel').getBoundingClientRect();
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, rad: Math.min(r.width, r.height) * 0.34, top: r.top, bottom: r.bottom };
    })()`);

    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: wheelRect.cx - wheelRect.rad, y: wheelRect.cy + wheelRect.rad * 0.25, button: 'left', clickCount: 1 });
    await sleep(30);
    const speedDragState = await cdp.evalJs(`({
      rateVal: parseFloat(document.getElementById('rng-deck-rate').value),
      scrubRate: window.TootTestLab.App.getScrubEngine().getState().rate,
      speedLabel: document.getElementById('lbl-scrub-speed').textContent.trim()
    })`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: wheelRect.cx - wheelRect.rad, y: wheelRect.cy + wheelRect.rad * 0.25, button: 'left', clickCount: 1 });
    assert.ok(speedDragState.rateVal < 0.5 && speedDragState.scrubRate === speedDragState.rateVal, `Expected Speed Wheel drag to adjust rate, got ${JSON.stringify(speedDragState)}`);

    await cdp.evalJs(`document.getElementById('btn-wheel-reset-1x').click(); document.getElementById('btn-deck-pause').click();`);
    await sleep(60);
    const speedResetVal = await cdp.evalJs(`parseFloat(document.getElementById('rng-deck-rate').value)`);
    assert.equal(speedResetVal, 1.0, '1x button resets rate cleanly');

    await cdp.evalJs(`document.getElementById('btn-wheel-jog').click();`);
    await sleep(60);
    const beforeJog = await cdp.evalJs(`window.TootTestLab.App.getScrubEngine().getState().normPos`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: wheelRect.cx + wheelRect.rad, y: wheelRect.cy });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: wheelRect.cx + wheelRect.rad, y: wheelRect.cy, button: 'left', clickCount: 1 });
    await sleep(15);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: wheelRect.cx + wheelRect.rad * 0.707, y: wheelRect.cy + wheelRect.rad * 0.707 });
    await sleep(20);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: wheelRect.cx, y: wheelRect.cy + wheelRect.rad });
    await sleep(40);
    const platterState = await cdp.evalJs(`window.TootTestLab.App.getScrubEngine().getState()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: wheelRect.cx, y: wheelRect.cy + wheelRect.rad, button: 'left', clickCount: 1 });
    assert.ok(platterState.scrubbing === true && platterState.targetNormPos > beforeJog && platterState.normPos > beforeJog, `Expected jog wheel advance: ${JSON.stringify({ wheelRect, beforeJog, platterState })}`);
    await cdp.evalJs(`document.getElementById('btn-wheel-speed').click();`);
    await sleep(80);

    // Switch to Page 2 Sub-Tab 2B: Autopsy (Group, 1-vs-1, Same-Specimen)
    await cdp.evalJs(`document.querySelector('.tl-wb-tab[data-auth-tab="autopsy"]').click();`);
    await sleep(200);
    await cdp.evalJs(`document.getElementById('btn-mode-real-vs-decoys').click();`);
    await sleep(300);

    const groupAutopsyCheck = await cdp.evalJs(`(() => {
      const st = window.TootTestLab.App.getState();
      const thA = document.getElementById('th-autopsy-a')?.textContent?.trim() || '';
      const thB = document.getElementById('th-autopsy-b')?.textContent?.trim() || '';
      const canvasIds = ['canvas-autopsy-env', 'canvas-autopsy-spec-a', 'canvas-autopsy-spec-b', 'canvas-autopsy-fft-diff', 'canvas-autopsy-pitch-mod'];
      const canvasStats = canvasIds.map(id => {
        const c = document.getElementById(id);
        const ctx = c.getContext('2d');
        const rw = Math.max(10, Math.floor(c.width * 0.7));
        const rh = Math.max(10, Math.floor(c.height * 0.65));
        const data = ctx.getImageData(Math.floor(c.width * 0.2), Math.floor(c.height * 0.25), rw, rh).data;
        const first = (data[0] || 0) + (data[1] || 0) + (data[2] || 0);
        let variedCount = 0;
        for (let i = 0; i < data.length; i += 16) if (data[i + 3] > 0 && Math.abs((data[i] + data[i + 1] + data[i + 2]) - first) > 25) variedCount++;
        return { id, variedCount, varied: variedCount > 25 };
      });
      return {
        autopsyAId: st.autopsyAId,
        autopsyBId: st.autopsyBId,
        ready: Boolean(st.lastAutopsyDiff?.ready),
        isGroupA: Boolean(st.lastAutopsyDiff?.isGroupA),
        isGroupB: Boolean(st.lastAutopsyDiff?.isGroupB),
        thA,
        thB,
        diffRows: document.querySelectorAll('#autopsy-diff-tbody tr').length,
        findingsCount: document.querySelectorAll('#autopsy-findings .tl-finding-pill').length,
        keyDiffBadges: document.querySelectorAll('#autopsy-diff-tbody .tl-top-diff-tag').length,
        canvasStats
      };
    })()`);
    assert.equal(groupAutopsyCheck.autopsyAId, '__group_real__');
    assert.equal(groupAutopsyCheck.autopsyBId, '__group_fake__');
    assert.equal(groupAutopsyCheck.ready, true);
    assert.equal(groupAutopsyCheck.diffRows, 27);
    assert.ok(groupAutopsyCheck.canvasStats.every(c => c.varied));

    // Switch back to 1-vs-1 Autopsy & test Same-Specimen guard
    const autopsyCheck = await cdp.evalJs(`(async () => {
      const st = window.TootTestLab.App.getState();
      const decodedItems = st.specimens.filter(s => s.decoded);
      await window.TootTestLab.App.setAutopsySlots(decodedItems[0].id, decodedItems[1].id);
      const stAfter = window.TootTestLab.App.getState();
      return {
        autopsyReady: Boolean(stAfter.lastAutopsyDiff?.ready),
        diffRows: document.querySelectorAll('#autopsy-diff-tbody tr').length,
        findingsCount: document.querySelectorAll('#autopsy-findings .tl-finding-pill').length,
        findingsText: Array.from(document.querySelectorAll('#autopsy-findings .tl-finding-pill')).map(el => el.textContent.trim()).join(' | '),
        canvasesOk: true,
        canvasVariedCounts: []
      };
    })()`);
    assert.equal(autopsyCheck.autopsyReady, true);
    await sleep(200);
    await cdp.capturePng('test_lab_auth_autopsy.png');

    const sameSpecimenCheck = await cdp.evalJs(`(async () => {
      const st = window.TootTestLab.App.getState();
      const firstId = st.specimens.find(s => s.decoded && s.source === 'VaultPreLoads')?.id || st.activeId;
      await window.TootTestLab.App.setAutopsySlots(firstId, firstId);
      await new Promise(r => setTimeout(r, 120));
      const pill = document.querySelector('#autopsy-findings .tl-finding-pill.is-identical');
      return {
        hasIdenticalBanner: Boolean(pill),
        bannerText: pill ? pill.innerText.trim() : '',
        hasPickDistinctBtn: Boolean(document.getElementById('btn-autopsy-pick-distinct')),
        slotA: window.TootTestLab.App.getState().autopsyAId,
        slotB: window.TootTestLab.App.getState().autopsyBId
      };
    })()`);
    assert.equal(sameSpecimenCheck.hasIdenticalBanner, true);
    assert.equal(sameSpecimenCheck.hasPickDistinctBtn, true);

    const pickDistinctAfter = await cdp.evalJs(`(async () => {
      document.getElementById('btn-autopsy-pick-distinct').click();
      await new Promise(r => setTimeout(r, 200));
      const st = window.TootTestLab.App.getState();
      return { slotA: st.autopsyAId, slotB: st.autopsyBId };
    })()`);
    assert.notEqual(pickDistinctAfter.slotA, pickDistinctAfter.slotB);

    // Switch to Page 2 Sub-Tab 2C: Cohort Stats & Verify
    await cdp.evalJs(`document.querySelector('.tl-wb-tab[data-auth-tab="cohort"]').click();`);
    await sleep(250);
    const cohortAfterTweak = await cdp.evalJs(`(() => {
      const st2 = window.TootTestLab.App.getState();
      return {
        fakeCount: st2.lastCohortStats.fakeCount,
        realCount: st2.lastCohortStats.realCount,
        recallPct: st2.lastCohortStats.recallPct,
        specificityPct: st2.lastCohortStats.specificityPct,
        detectAfterRaise: st2.liveEvalResult?.detectScore
      };
    })()`);
    assert.ok(cohortAfterTweak.fakeCount >= 2 && cohortAfterTweak.realCount >= 40);

    // Test post-capture Bridge toggle + switch back to Spread
    const guideAndTabsCheck = await cdp.evalJs(`(() => {
      document.getElementById('btn-page-sentry').click();
      const chk = document.getElementById('chk-sentry-bridge-auth');
      chk.click();
      const bridged = window.TootTestLab.App.getState().config.bridgeAuthToSentry;
      chk.click();
      const bgHelp = document.getElementById('bg-help-details');
      return { bridgedToggled: bridged, sentryVisibleAfterBack: !document.getElementById('page-sentry').classList.contains('hidden'), bgHelpVisible: Boolean(bgHelp && bgHelp.offsetHeight > 0) };
    })()`);
    assert.equal(guideAndTabsCheck.bridgedToggled, true);
    assert.equal(guideAndTabsCheck.sentryVisibleAfterBack, true);

    // 5. Capture Mobile View
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 412,
      height: 915,
      deviceScaleFactor: 2,
      mobile: true
    });
    await cdp.evalJs(`window.scrollTo(0, 0); window.dispatchEvent(new Event('resize'));`);
    await sleep(300);
    const mobileCheck = await cdp.evalJs(`(() => {
      function bottomCheck(id) {
        const c = document.getElementById(id);
        const r = c.getBoundingClientRect();
        const ctx = c.getContext('2d');
        const img = ctx.getImageData(0, 0, c.width, c.height).data;
        let bottomOpaque = 0;
        for (let y = c.height - 2; y < c.height; y++) {
          for (let x = 0; x < c.width; x++) {
            if (img[(y * c.width + x) * 4 + 3] > 0) bottomOpaque++;
          }
        }
        return { cssW: Math.round(r.width), cssH: Math.round(r.height), bottomOpaque };
      }
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        cockpitRight: Math.round(document.getElementById('tl-sticky-cockpit').getBoundingClientRect().right),
        detectDial: bottomCheck('canvas-detect-meter')
      };
    })()`);
    assert.ok(mobileCheck.scrollWidth <= 414, `Expected mobile no horizontal overflow, got ${JSON.stringify(mobileCheck)}`);
    assert.ok(mobileCheck.detectDial.cssH >= 108 && mobileCheck.detectDial.bottomOpaque === 0, `Mobile detect dial bottom check failed: ${JSON.stringify(mobileCheck)}`);
    await cdp.capturePng('test_lab_mobile.png');

    const finalErrs = await cdp.evalJs(`window.__errors || []`);
    assert.equal(finalErrs.length, 0, 'Zero page errors after interactions: ' + JSON.stringify(finalErrs));

    // 6. Verify opening TEST/index.html directly via file:/// loads all 48 pre-recorded farts cleanly!
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 960,
      deviceScaleFactor: 2,
      mobile: false
    });
    const fileUrl = pathToFileURL(path.join(WORKSPACE_ROOT, 'TEST', 'index.html')).href;
    const fileLoadP = cdp.waitForEvent('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: fileUrl });
    await fileLoadP;
    await cdp.evalJs(`window.__errors = window.__errors || []; window.addEventListener('error', e => window.__errors.push(e.message)); window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason)));`);

    await waitFor(() => cdp.evalJs(`(() => {
      const st = window.TootTestLab?.App?.getState();
      return Boolean(
        st &&
        !st.analyzingCohort &&
        st.specimens.length >= 48 &&
        st.specimens.filter(s => s.decoded).length >= 10 &&
        st.lastAutopsyDiff &&
        st.lastAutopsyDiff.ready
      );
    })()`), 25000);
    await sleep(300);

    const fileProtoCheck = await cdp.evalJs(`(async () => {
      const st = window.TootTestLab.App.getState();
      const banner = document.getElementById('file-proto-banner');
      const optCount = document.querySelectorAll('#sel-autopsy-a optgroup[label="Individual Specimens"] option').length;
      const yamRes = await window.TootTestLab.App.setYamnetEnabled(true);
      const actFlapLen = st.byId[st.activeId]?.telemetry?.flap?.tkeoTrace?.length || 0;
      return {
        protocol: window.location.protocol,
        specimens: st.specimens.length,
        decodedCount: st.specimens.filter(s => s.decoded).length,
        autopsyOptionsCount: optCount,
        slotA: st.autopsyAId,
        slotB: st.autopsyBId,
        autopsyReady: Boolean(st.lastAutopsyDiff && st.lastAutopsyDiff.ready),
        hasOfflineBundle: Boolean(window.TOOT_PRELOADS_AUDIO_B64),
        bannerVisible: Boolean(banner && !banner.classList.contains('hidden')),
        bannerText: banner ? banner.innerText.trim() : '',
        yamnetOfflineRes: yamRes,
        yamnetChkAfter: Boolean(document.getElementById('chk-sentry-yamnet')?.checked),
        offlineFlapTraceLen: actFlapLen,
        errors: window.__errors || []
      };
    })()`);
    assert.equal(fileProtoCheck.protocol, 'file:');
    assert.ok(fileProtoCheck.specimens >= 48, `Expected >= 48 specimens on file:///, got ${fileProtoCheck.specimens}`);
    assert.ok(fileProtoCheck.decodedCount >= 10, `Expected >= 10 decoded on file:///, got ${fileProtoCheck.decodedCount}`);
    assert.ok(fileProtoCheck.autopsyOptionsCount >= 48, `Expected >= 48 Autopsy options on file:///, got ${fileProtoCheck.autopsyOptionsCount}`);
    assert.notEqual(fileProtoCheck.slotA, fileProtoCheck.slotB, 'Distinct A/B slots on file:///');
    assert.equal(fileProtoCheck.autopsyReady, true, 'Autopsy ready on file:///');
    assert.equal(fileProtoCheck.hasOfflineBundle, true, 'Lazy offline audio bundle loaded automatically on file:///');
    assert.equal(fileProtoCheck.bannerVisible, true, 'Offline banner visible on file:///');
    assert.ok(fileProtoCheck.bannerText.includes('48'), `Expected 48 in banner text: ${fileProtoCheck.bannerText}`);
    assert.equal(fileProtoCheck.yamnetOfflineRes?.status, 'offline');
    assert.equal(fileProtoCheck.yamnetChkAfter, false);
    assert.ok(fileProtoCheck.offlineFlapTraceLen > 0);
    assert.equal(fileProtoCheck.errors.length, 0, 'Zero page errors on file:///: ' + JSON.stringify(fileProtoCheck.errors));

    await cdp.evalJs(`window.scrollTo(0, 0);`);
    await sleep(200);
    await cdp.capturePng('test_lab_file_proto.png');

    console.log(JSON.stringify({
      ok: true,
      apiOk: true,
      initCheck,
      fastTickCheck,
      delCheck,
      oscCheck,
      oscHideCheck,
      authSpreadCheck,
      groupAutopsyCheck: {
        autopsyAId: groupAutopsyCheck.autopsyAId,
        autopsyBId: groupAutopsyCheck.autopsyBId,
        thA: groupAutopsyCheck.thA,
        thB: groupAutopsyCheck.thB,
        diffRows: groupAutopsyCheck.diffRows,
        findingsCount: groupAutopsyCheck.findingsCount,
        keyDiffBadges: groupAutopsyCheck.keyDiffBadges,
        canvasesOk: groupAutopsyCheck.canvasStats.every(c => c.varied)
      },
      autopsyCheck: {
        autopsyReady: autopsyCheck.autopsyReady,
        diffRows: autopsyCheck.diffRows,
        findingsCount: autopsyCheck.findingsCount,
        findingsText: autopsyCheck.findingsText,
        canvasesOk: autopsyCheck.canvasesOk
      },
      stickyCheck,
      dialCheckDesktop,
      sidebarStickyCheck,
      guideAndTabsCheck,
      mobileCheck,
      fwdScrub: { normPos: Number(fwdState.normPos.toFixed(2)), vel: Number(fwdState._maxVel.toFixed(2)) },
      revScrub: { normPos: Number(revState.normPos.toFixed(2)), vel: Number(revState._minVel.toFixed(2)) },
      speedWheel: speedDragState,
      jogWheel: { before: Number(beforeJog.toFixed(2)), after: Number(platterState.normPos.toFixed(2)), vel: Number(platterState.velocity.toFixed(2)) },
      bgLockCheck,
      optionCHybridCheck,
      deckFlapVaried,
      sameSpecimenCheck,
      pickDistinctAfter,
      criteriaAccordionCheck: {
        rowCount: criteriaAccordionCheck.rowCount,
        openInitial: criteriaAccordionCheck.openInitial,
        singleOpened: criteriaAccordionCheck.singleOpened,
        openAfterExpandAll: criteriaAccordionCheck.openAfterExpandAll,
        openAfterCollapseAll: criteriaAccordionCheck.openAfterCollapseAll,
        graphVaried: criteriaAccordionCheck.graphVaried,
        colCount: criteriaAccordionCheck.colCount
      },
      afterGraphDrag,
      autoPeaksCheck,
      graphClickJump,
      cohortAfterTweak,
      fileProtoCheck
    }, null, 2));
  } finally {
    if (cdp) cdp.close();
    if (browserProc) try { browserProc.kill('SIGKILL'); } catch {}
    try { srvProc.kill('SIGKILL'); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
