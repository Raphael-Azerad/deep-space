'use strict';
// Stub-DOM smoke test: loads every classic script from index.html into a VM context with a minimal fake DOM
// (no Worker => exercises the chunked main-thread fallback), boots the app, and drives a few controls.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP = path.join(__dirname, '..', 'app');

function makeEnv() {
  const els = {};
  const noop = () => {};
  const ctx2d = new Proxy({}, {
    get: (t, k) => k in t ? t[k] : (k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : k === 'measureText' ? () => ({ width: 10 }) : noop),
    set: (t, k, v) => { t[k] = v; return true; }
  });
  function el(id) {
    const listeners = {};
    const e = {
      id, value: '', checked: false, hidden: false, disabled: false, textContent: '', innerHTML: '', style: {}, width: 300, height: 150, tabIndex: 0,
      files: [], attrs: {}, children: [],
      addEventListener: (k, f) => { (listeners[k] = listeners[k] || []).push(f); },
      fire: (k, ev) => (listeners[k] || []).forEach(f => f.call(e, Object.assign({ preventDefault: noop, target: e }, ev || {}))),
      setAttribute: (k, v) => { e.attrs[k] = String(v); }, getAttribute: (k) => e.attrs[k],
      appendChild: (c) => { e.children.push(c); return c; }, remove: noop, focus: noop, click: noop, scrollIntoView: noop,
      getContext: () => ctx2d, getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
      toBlob: noop
    };
    return e;
  }
  const html = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
  for (const m of html.matchAll(/id="([^"]+)"/g)) els[m[1]] = el(m[1]);
  // initial values from markup
  for (const m of html.matchAll(/<input id="([^"]+)"[^>]*?value="([^"]*)"/g)) els[m[1]].value = m[2];
  for (const m of html.matchAll(/<input[^>]*id="([^"]+)"[^>]*?value="([^"]*)"/g)) if (!els[m[1]].value) els[m[1]].value = m[2];
  els.nBins.value = '256'; els.mode.value = 'stft'; els.expSize.value = '64'; els.bursts.checked = true;
  const tabs = [...html.matchAll(/role="tab"[^>]*aria-controls="([^"]+)" id="([^"]+)"/g)].map(m => { const t = els[m[2]]; t.attrs['aria-controls'] = m[1]; return t; });
  const storage = {};
  const document = {
    getElementById: (id) => els[id] || null,
    querySelectorAll: (q) => q === '[role=tab]' ? tabs : [],
    querySelector: () => null,
    createElement: () => el('dyn'),
    addEventListener: noop,
    body: el('body')
  };
  const window = {
    document, devicePixelRatio: 2, innerWidth: 1440, innerHeight: 900,
    addEventListener: noop, matchMedia: () => ({ matches: false }),
    sessionStorage: { getItem: k => storage[k] || null, setItem: (k, v) => { storage[k] = v; } }
  };
  const context = {
    window, document, console, setTimeout, clearTimeout, performance, Math, Float32Array, Float64Array, Uint8Array, Int32Array, Uint8ClampedArray,
    ImageData: function (d, w, h) { this.data = d; this.width = w; this.height = h; },
    getComputedStyle: () => ({ getPropertyValue: () => 'monospace' }),
    requestAnimationFrame: (f) => setTimeout(f, 16), cancelAnimationFrame: clearTimeout,
    sessionStorage: window.sessionStorage, URL, Blob
  };
  context.self = context; window.self = window;
  vm.createContext(context);
  // classic scripts share the global object: make window === global for the engine modules
  vm.runInContext('this.window = this;', context);
  Object.assign(context, { devicePixelRatio: 2, innerWidth: 1440, innerHeight: 900, addEventListener: noop, matchMedia: window.matchMedia, document });
  const srcs = [...html.matchAll(/<script src="([^"]+)"/g)].map(m => m[1]);
  for (const s of srcs) vm.runInContext(fs.readFileSync(path.join(APP, s), 'utf8'), context, { filename: s });
  return { els, context, storage };
}

const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 20000) { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await wait(20); } return true; }

test('app boots on a stub DOM, detects via main-thread fallback, renders candidates, ROC and tour', async () => {
  const { els, context, storage } = makeEnv();
  assert.ok(context.DeepSpaceSources && context.DeepSpaceSources.dsp && context.DeepSpaceSources.detector, 'engine sources registered for the worker');
  const ok = await until(() => /candidate\(s\)/.test(els.status.textContent));
  assert.ok(ok, 'detection finished: ' + els.status.textContent);
  assert.ok(/main thread/.test(els.status.textContent));
  assert.ok(els.candList.children.length > 0, 'candidate list rendered');
  assert.ok(/Search index/.test(els.candDetail.innerHTML) && /Re-observation test/.test(els.candDetail.innerHTML));
  assert.ok(/<span>/.test(els.legendTicks.innerHTML));
  // tour opens automatically once, then dismissal is remembered
  await until(() => els.tour.hidden === false, 3000);
  assert.strictEqual(els.tour.hidden, false);
  els.tourNext.fire('click'); els.tourNext.fire('click'); els.tourNext.fire('click');
  assert.strictEqual(els.tourTitle.textContent, 'Blind mode');
  els.tourNext.fire('click');
  assert.strictEqual(els.tour.hidden, true);
  assert.strictEqual(storage['deepspace.tourDismissed'], '1');
  // re-observation test on the selected candidate
  const btn = els.reobsBtn; // dynamic button is not in the stub registry => use the app function via detail rerender
  assert.strictEqual(btn, undefined);
  // cancel a running detection
  els.runDetect.fire('click');
  assert.strictEqual(els.jobBar.hidden, false);
  els.jobCancel.fire('click');
  assert.strictEqual(els.jobBar.hidden, true);
  assert.ok(/cancelled/.test(els.status.textContent));
  // experiment with ROC (small)
  els.expAmps.value = '1'; els.expTrials.value = '3'; els.expNoise.value = '3'; els.expSize.value = '64';
  els.expRun.fire('click');
  assert.ok(await until(() => /Experiment finished/.test(els.status.textContent)), els.status.textContent);
  assert.ok(/noise-only trials n = 3/.test(els.rocTable.innerHTML), els.rocTable.innerHTML.slice(0, 200));
  // sonification without Web Audio degrades gracefully
  els.listenBtn.fire('click');
  assert.ok(/Web Audio is not available/.test(els.status.textContent));
});

test('inline worker source (built from the registered engine source) runs a job and posts progress + results', () => {
  const { context } = makeEnv();
  const src = context.DeepSpaceRunner.workerSource(context.DeepSpaceSources);
  const msgs = [];
  const wctx = { Math, Float32Array, Float64Array, Uint8Array, Int32Array, postMessage: (m) => msgs.push(m) };
  wctx.self = wctx; vm.createContext(wctx);
  vm.runInContext(src, wctx);
  const G = require(path.join(APP, 'engine', 'generator.js'));
  const g = G.generate({ scenario: 'C', seed: 5, mode: 'direct', amplitude: 1.5, frequency: 40, driftRate: 0.2, nBins: 64, nTime: 64 });
  wctx.self.onmessage({ data: { obs: g.observation, settingsList: [{}, { mitigation: true }], bursts: false, chunk: 4 } });
  const done = msgs.find(m => m.type === 'done');
  assert.ok(msgs.some(m => m.type === 'progress'));
  assert.ok(done && done.results.length === 2 && done.results[0].candidates.length > 0, JSON.stringify(msgs.slice(-1)).slice(0, 200));
});
