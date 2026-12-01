import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH_DIR = path.join(os.tmpdir(), 'toot-match-verify');
const PROFILE_DIR = path.join(SCRATCH_DIR, 'chrome_verify_main_about');
const TEST_PORT = 3892;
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
        '--autoplay-policy=no-user-gesture-required',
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

const STRICT_IOS_MOCK_SCRIPT = `(() => {
  window.__audioSessionTransitions = [];
  window.__gumChecks = [];
  window.__liveTracks = [];
  let curType = 'auto';
  try {
    Object.defineProperty(navigator, 'audioSession', {
      configurable: true,
      value: {
        get type() { return curType; },
        set type(v) {
          curType = String(v);
          window.__audioSessionTransitions.push(curType);
        }
      }
    });
  } catch (e) {
    navigator.audioSession = {
      get type() { return curType; },
      set type(v) {
        curType = String(v);
        window.__audioSessionTransitions.push(curType);
      }
    };
  }

  function makeSimStream() {
    const AC = window.AudioContext || window.webkitAudioContext;
    let stream = null;
    try {
      if (!window.__mockAc) window.__mockAc = new AC();
      const dest = window.__mockAc.createMediaStreamDestination();
      const osc = window.__mockAc.createOscillator();
      osc.frequency.value = 180;
      const g = window.__mockAc.createGain();
      g.gain.value = 0.01;
      osc.connect(g);
      g.connect(dest);
      osc.start();
      stream = dest.stream;
      const tracks = stream.getAudioTracks();
      tracks.forEach(t => {
        Object.defineProperty(t, 'label', { configurable: true, value: 'Sim iPhone Mic' });
        window.__liveTracks.push(t);
      });
    } catch (e) {}
    if (!stream) {
      const trk = {
        kind: 'audio',
        label: 'Sim iPhone Mic',
        readyState: 'live',
        muted: false,
        onended: null,
        stop() { this.readyState = 'ended'; if (typeof this.onended === 'function') this.onended(); }
      };
      window.__liveTracks.push(trk);
      stream = { active: true, getAudioTracks: () => [trk], getTracks: () => [trk] };
    }
    return stream;
  }

  if (!navigator.mediaDevices) {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} });
  }
  navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'sim-mic', label: 'Sim iPhone Mic' }];
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    window.__gumChecks.push({ sessionType: curType, constraints: Boolean(constraints) });
    if (curType === 'playback') {
      throw new DOMException('AudioSession category is not compatible with audio capture', 'InvalidStateError');
    }
    return makeSimStream();
  };
})()`;

async function main() {
  const srvProc = await startServer();
  let browserProc = null;
  let cdp = null;
  try {
    const browserPath = findBrowser();
    const launched = await launchBrowser(browserPath);
    browserProc = launched.proc;

    const listRes = await fetch(`http://127.0.0.1:${launched.debugPort}/json/list`);
    const targets = await listRes.json();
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

    const baseUrl = `http://127.0.0.1:${TEST_PORT}`;

    // 1. Load Main App (/labs/) and test strict iOS WebKit AudioSession compatibility
    const loadP = cdp.waitForEvent('Page.loadEventFired');
    await cdp.send('Page.navigate', { url: `${baseUrl}/labs/` });
    await loadP;
    await cdp.evalJs(`window.__errors = []; window.addEventListener('error', e => window.__errors.push(e.message)); window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason)));`);
    await waitFor(() => cdp.evalJs(`Boolean(window.TootApp && window.TootApp.Audio)`), 15000);
    await cdp.evalJs(STRICT_IOS_MOCK_SCRIPT);

    const iosAudioCheck = await cdp.evalJs(`(async () => {
      const A = window.TootApp.Audio;
      const wave = new Float32Array(2205);
      for (let i = 0; i < wave.length; i++) wave[i] = 0.25 * Math.sin((2 * Math.PI * 160 * i) / 44100);

      await A.playSound(wave, 44100, { channel: 'test_play_1' });
      const afterPlay1 = navigator.audioSession.type;

      // Immediately startRecording after playback (this previously threw InvalidStateError)
      await A.startRecording({ maxDurationSec: 2 });
      const duringRec = navigator.audioSession.type;
      const stopRecRes = await A.stopRecording();
      const afterStopRec = navigator.audioSession.type;

      // Play immediately after recording stops -> must be back in playback & no live tracks open
      await A.playSound(wave, 44100, { channel: 'test_play_2' });
      const afterPlay2 = navigator.audioSession.type;
      const warmWhilePlaying = A.hasWarmMic();

      // warmMic right after playback -> must switch to play-and-record BEFORE getUserMedia
      await A.warmMic();
      const afterWarm = navigator.audioSession.type;

      // playSound while warmMic was sitting idle -> must release idle mic & switch back to playback
      await A.playSound(wave, 44100, { channel: 'test_play_3' });
      const afterPlay3 = navigator.audioSession.type;
      const warmAfterPlay3 = A.hasWarmMic();

      // Auto-Detect immediately after playback
      await A.startAutoDetect({ noiseMul: 2.8 });
      const duringAuto = navigator.audioSession.type;
      await A.stopAutoDetect(true);
      const afterAutoStop = navigator.audioSession.type;

      // Mic test immediately after playback
      await A.startMicTest(() => {});
      const duringMicTest = navigator.audioSession.type;
      A.stopMicTest();
      const afterMicTest = navigator.audioSession.type;

      A.stopAll();
      return {
        afterPlay1,
        duringRec,
        afterStopRec,
        afterPlay2,
        warmWhilePlaying,
        afterWarm,
        afterPlay3,
        warmAfterPlay3,
        duringAuto,
        afterAutoStop,
        duringMicTest,
        afterMicTest,
        stopRecTrack: stopRecRes.trackLabel || 'ok',
        gumChecks: window.__gumChecks,
        transitions: window.__audioSessionTransitions
      };
    })()`);

    assert.equal(iosAudioCheck.afterPlay1, 'playback');
    assert.equal(iosAudioCheck.duringRec, 'play-and-record');
    assert.equal(iosAudioCheck.afterStopRec, 'playback');
    assert.equal(iosAudioCheck.afterPlay2, 'playback');
    assert.equal(iosAudioCheck.warmWhilePlaying, false);
    assert.equal(iosAudioCheck.afterWarm, 'play-and-record');
    assert.equal(iosAudioCheck.afterPlay3, 'playback');
    assert.equal(iosAudioCheck.warmAfterPlay3, false);
    assert.equal(iosAudioCheck.duringAuto, 'play-and-record');
    assert.equal(iosAudioCheck.afterAutoStop, 'playback');
    assert.equal(iosAudioCheck.duringMicTest, 'play-and-record');
    assert.equal(iosAudioCheck.afterMicTest, 'playback');
    assert.ok(iosAudioCheck.gumChecks.length >= 4 && iosAudioCheck.gumChecks.every((g) => g.sessionType === 'play-and-record'), `Every getUserMedia saw play-and-record: ${JSON.stringify(iosAudioCheck)}`);

    // 2. Open About modal in /labs/, verify TEST Lab link and WCAG contrast ratios
    await sleep(300);
    const aboutCheck = await cdp.evalJs(`(async () => {
      document.getElementById('btn-splash-start')?.click();
      document.getElementById('btn-labs-settings').click();
      await new Promise(r => setTimeout(r, 80));
      document.getElementById('btn-menu-about').click();
      await new Promise(r => setTimeout(r, 150));

      function parseColor(str) {
        const m = String(str || '').match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)(?:\\s*,\\s*([\\d.]+))?\\s*\\)/i);
        if (!m) return null;
        return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
      }
      function blendOver(fg, bg) {
        const a = fg.a;
        return {
          r: Math.round(fg.r * a + bg.r * (1 - a)),
          g: Math.round(fg.g * a + bg.g * (1 - a)),
          b: Math.round(fg.b * a + bg.b * (1 - a)),
          a: 1
        };
      }
      function effectiveBg(el) {
        const chain = [];
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const c = parseColor(getComputedStyle(cur).backgroundColor);
          if (c && c.a > 0) chain.unshift(c);
          cur = cur.parentElement;
        }
        let acc = { r: 243, g: 236, b: 220, a: 1 };
        for (const layer of chain) acc = blendOver(layer, acc);
        return acc;
      }
      function lum(c) {
        const ch = [c.r, c.g, c.b].map(v => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        });
        return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
      }
      function contrast(el) {
        const fg = parseColor(getComputedStyle(el).color);
        const bg = effectiveBg(el);
        const l1 = lum(fg);
        const l2 = lum(bg);
        const hi = Math.max(l1, l2);
        const lo = Math.min(l1, l2);
        return {
          ratio: Number(((hi + 0.05) / (lo + 0.05)).toFixed(2)),
          fg: getComputedStyle(el).color,
          bg: 'rgb(' + bg.r + ',' + bg.g + ',' + bg.b + ')'
        };
      }

      const modal = document.getElementById('labs-about-modal');
      const link = document.getElementById('link-about-test-lab');
      const blockP = document.querySelector('#labs-about-modal .labs-about-block p');
      const blockStrong = document.querySelector('#labs-about-modal .labs-about-block strong');
      const modalCopy = document.querySelector('#labs-about-modal .labs-modal-copy');
      const linkResp = link ? await fetch(link.href) : null;

      return {
        modalOpen: Boolean(modal && !modal.classList.contains('hidden')),
        linkVisible: Boolean(link && link.offsetWidth > 0 && link.offsetHeight > 0),
        linkHrefAttr: link ? link.getAttribute('href') : '',
        linkResolved: link ? link.href : '',
        linkText: link ? link.textContent.trim() : '',
        linkHttpStatus: linkResp ? linkResp.status : 0,
        bodyContrast: blockP ? contrast(blockP) : null,
        titleContrast: blockStrong ? contrast(blockStrong) : null,
        copyContrast: modalCopy ? contrast(modalCopy) : null,
        ctaContrast: link ? contrast(link) : null
      };
    })()`);

    assert.equal(aboutCheck.modalOpen, true);
    assert.equal(aboutCheck.linkVisible, true);
    assert.equal(aboutCheck.linkHrefAttr, '../TEST/index.html');
    assert.ok(aboutCheck.linkResolved.endsWith('/TEST/index.html'));
    assert.equal(aboutCheck.linkHttpStatus, 200);
    assert.ok(aboutCheck.bodyContrast.ratio >= 7.0, `Expected About paragraph contrast >= 7.0: ${JSON.stringify(aboutCheck.bodyContrast)}`);
    assert.ok(aboutCheck.titleContrast.ratio >= 7.0, `Expected About heading contrast >= 7.0: ${JSON.stringify(aboutCheck.titleContrast)}`);
    assert.ok(aboutCheck.copyContrast.ratio >= 7.0, `Expected About intro contrast >= 7.0: ${JSON.stringify(aboutCheck.copyContrast)}`);
    assert.ok(aboutCheck.ctaContrast.ratio >= 4.5, `Expected CTA contrast >= 4.5: ${JSON.stringify(aboutCheck.ctaContrast)}`);
    await cdp.capturePng('labs_about_desktop.png');

    // Mobile screenshot & overflow check for About modal
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 412,
      height: 915,
      deviceScaleFactor: 2,
      mobile: true
    });
    await sleep(220);
    const mobileAbout = await cdp.evalJs(`(() => {
      const sheet = document.querySelector('#labs-about-modal .labs-about-sheet');
      const r = sheet.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        sheetWidth: Math.round(r.width),
        sheetRight: Math.round(r.right),
        ctaVisible: document.getElementById('link-about-test-lab').offsetHeight > 0
      };
    })()`);
    assert.ok(mobileAbout.scrollWidth <= 414, `Expected no mobile overflow: ${JSON.stringify(mobileAbout)}`);
    assert.equal(mobileAbout.ctaVisible, true);
    await cdp.capturePng('labs_about_mobile.png');

    // 3. Verify clicking About link navigates into TEST Lab & Live Mic Monitor toggles AudioSession properly
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 960,
      deviceScaleFactor: 2,
      mobile: false
    });
    const navTestP = cdp.waitForEvent('Page.loadEventFired');
    await cdp.evalJs(`document.getElementById('link-about-test-lab').click();`);
    await navTestP;
    await cdp.evalJs(`window.__errors = []; window.addEventListener('error', e => window.__errors.push(e.message)); window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason)));`);
    await waitFor(() => cdp.evalJs(`Boolean(window.TootTestLab && window.TootTestLab.App && window.TootApp && window.TootApp.Audio)`), 15000);
    await cdp.evalJs(STRICT_IOS_MOCK_SCRIPT);

    const testMicSessionCheck = await cdp.evalJs(`(async () => {
      navigator.audioSession.type = 'playback';
      document.getElementById('btn-live-monitor').click();
      await new Promise(r => setTimeout(r, 250));
      const activeDuring = window.TootTestLab.App.getState().liveMonitorActive;
      const typeDuring = navigator.audioSession.type;

      document.getElementById('btn-live-monitor').click();
      await new Promise(r => setTimeout(r, 150));
      const activeAfter = window.TootTestLab.App.getState().liveMonitorActive;
      const typeAfter = navigator.audioSession.type;
      return {
        url: window.location.pathname,
        activeDuring,
        typeDuring,
        activeAfter,
        typeAfter,
        gumChecks: window.__gumChecks,
        errors: window.__errors || []
      };
    })()`);

    assert.ok(testMicSessionCheck.url.endsWith('/TEST/index.html'));
    assert.equal(testMicSessionCheck.activeDuring, true);
    assert.equal(testMicSessionCheck.typeDuring, 'play-and-record');
    assert.equal(testMicSessionCheck.activeAfter, false);
    assert.equal(testMicSessionCheck.typeAfter, 'playback');
    assert.ok(testMicSessionCheck.gumChecks.every((g) => g.sessionType === 'play-and-record'));
    assert.equal(testMicSessionCheck.errors.length, 0, JSON.stringify(testMicSessionCheck.errors));

    console.log(JSON.stringify({
      ok: true,
      iosAudioCheck,
      aboutCheck,
      mobileAbout,
      testMicSessionCheck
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
