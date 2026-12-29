'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const E = (f) => require(path.join(__dirname, '..', 'app', 'engine', f));
const DSP = E('dsp.js'), G = E('generator.js'), D = E('detector.js'), X = E('experiment.js'), IO = E('io.js'), V = E('display.js');

function argmax(a) { let m = 0; for (let i = 1; i < a.length; i++) if (a[i] > a[m]) m = i; return m; }
function near(cands, bin, drift, driftStep, tolBins = 1, tolDrift = 1) {
  return cands.find(c => Math.abs(c.s0 - bin) <= tolBins && Math.abs(c.driftBinsPerStep - drift) <= tolDrift * driftStep + 1e-9);
}

test('same seed => identical observation; different seed differs', () => {
  for (const mode of ['stft', 'direct']) {
    const a = G.generate({ scenario: 'D', seed: 123, mode }).observation.data;
    const b = G.generate({ scenario: 'D', seed: 123, mode }).observation.data;
    const c = G.generate({ scenario: 'D', seed: 124, mode }).observation.data;
    assert.deepStrictEqual(Array.from(a), Array.from(b));
    assert.notDeepStrictEqual(Array.from(a.slice(0, 50)), Array.from(c.slice(0, 50)));
  }
});

test('FFT of a known complex sinusoid peaks at the expected bin', () => {
  const N = 64, k0 = 11, re = new Float64Array(N), im = new Float64Array(N);
  for (let n = 0; n < N; n++) { re[n] = Math.cos(2 * Math.PI * k0 * n / N); im[n] = Math.sin(2 * Math.PI * k0 * n / N); }
  DSP.fft(re, im);
  const p = re.map((r, i) => r * r + im[i] * im[i]);
  assert.strictEqual(argmax(p), k0);
  assert.ok(Math.abs(p[k0] - N * N) < 1e-6);
  // real cosine => peaks at k0 and N-k0
  const r2 = new Float64Array(N), i2 = new Float64Array(N);
  for (let n = 0; n < N; n++) r2[n] = Math.cos(2 * Math.PI * 5 * n / N);
  DSP.fft(r2, i2);
  assert.ok(Math.abs(r2[5] - N / 2) < 1e-9 && Math.abs(r2[N - 5] - N / 2) < 1e-9);
});

test('STFT of a constant tone has a constant dominant bin (fft-shifted)', () => {
  const N = 128, hop = 64, T = 20, L = hop * (T - 1) + N, k0 = 30;
  const re = new Float64Array(L), im = new Float64Array(L);
  for (let n = 0; n < L; n++) { re[n] = Math.cos(2 * Math.PI * k0 * n / N); im[n] = Math.sin(2 * Math.PI * k0 * n / N); }
  const S = DSP.stftPower(re, im, N, hop, T);
  for (let t = 0; t < T; t++) assert.strictEqual(argmax(S.subarray(t * N, (t + 1) * N)), k0 + N / 2);
});

test('known positive-drift signal detected within +-1 bin and +-1 drift step', () => {
  const g = G.generate({ scenario: 'C', seed: 5, mode: 'stft', amplitude: 1.5, frequency: 80, driftRate: 40 / 255 });
  const r = D.detect(g.observation);
  assert.ok(near(r.candidates, 80, 40 / 255, r.driftStep), JSON.stringify(r.candidates.slice(0, 3)));
});

test('negative drift detected', () => {
  const g = G.generate({ scenario: 'C', seed: 9, mode: 'direct', amplitude: 1.5, frequency: 180, driftRate: -60 / 255 });
  const r = D.detect(g.observation);
  const c = near(r.candidates, 180, -60 / 255, r.driftStep);
  assert.ok(c && c.driftBinsPerStep < 0);
});

test('zero matrix => no candidates and no NaN (MAD = 0 handled)', () => {
  const obs = { nBins: 64, nTime: 64, data: new Float32Array(64 * 64), axis: { unitsValid: false } };
  const r = D.detect(obs);
  assert.strictEqual(r.candidates.length, 0);
  assert.ok(Array.from(r.z).every(Number.isFinite));
  const c = { nBins: 64, nTime: 64, data: new Float32Array(64 * 64).fill(3), axis: {} };
  assert.strictEqual(D.detect(c).candidates.length, 0);
});

test('display settings do not change detection or data', () => {
  const g = G.generate({ scenario: 'D', seed: 42 });
  const before = Array.from(g.observation.data.slice(0, 1000));
  const r1 = D.detect(g.observation);
  const vals = V.displayValues(g.observation);
  for (const disp of [{ palette: 'grayscale', brightness: 0.4, contrast: 3, minDb: -10, maxDb: 2 }, { palette: 'viridis', brightness: -0.3, contrast: 0.2, minDb: 0, maxDb: 30 }]) {
    V.renderRGBA(vals.values, disp);
  }
  const r2 = D.detect(g.observation);
  assert.deepStrictEqual(Array.from(g.observation.data.slice(0, 1000)), before);
  assert.deepStrictEqual(r2.candidates.map(c => [c.s0, c.driftIndex, c.score]), r1.candidates.map(c => [c.s0, c.driftIndex, c.score]));
});

test('tracks near edges do not wrap around the band', () => {
  // Strong signal starting near the top edge and drifting up: leaves the band after ~12 steps.
  const g = G.generate({ scenario: 'C', seed: 3, mode: 'direct', amplitude: 30, frequency: 250, driftRate: 0.5 });
  const r = D.detect(g.observation, { minCoverage: 0.02 });
  for (const c of r.candidates) {
    for (const [, b] of D.trackBins(c, 256, 256, r.driftStep)) assert.ok(b >= 0 && b < 256);
    assert.ok(!(c.startBin < 20 && c.driftBinsPerStep > 0), 'wrapped track found at bin ' + c.startBin);
  }
  // With the default 50% coverage requirement the short edge track is not reported.
  assert.ok(!D.detect(g.observation).candidates.some(c => c.startBin > 240 && c.driftBinsPerStep > 0.3));
});

test('stationary interference is zero-drift, flagged, and distinguished from a drifting signal', () => {
  const g = G.generate({ scenario: 'D', seed: 42 }); // tone at bin 218 (zero drift) + drifting signals
  const r = D.detect(g.observation);
  const tone = r.candidates.find(c => Math.abs(c.startBin - 218) <= 1);
  assert.ok(tone && tone.zeroDrift && /interference/.test(tone.classification));
  const drifting = r.candidates.find(c => Math.abs(c.s0 - 46) <= 1);
  assert.ok(drifting && !drifting.zeroDrift && /drifting/.test(drifting.classification));
  assert.ok(r.flaggedChannels.includes(218));
  const m = D.detect(g.observation, { mitigation: true });
  assert.ok(!m.candidates.some(c => Math.abs(c.startBin - 218) <= 1 && c.zeroDrift));
  assert.ok(m.candidates.some(c => Math.abs(c.s0 - 46) <= 1), 'drifting signal survives mitigation');
});

test('noise-only false-positive rate at default threshold is below 5% of observations', () => {
  let withFp = 0; const n = 30;
  for (let s = 0; s < n; s++) {
    const g = G.generate({ scenario: 'A', seed: 5000 + s, mode: s % 2 ? 'direct' : 'stft', nBins: 128, nTime: 128 });
    if (D.detect(g.observation).candidates.length) withFp++;
  }
  assert.ok(withFp / n < 0.05, 'fp observations ' + withFp + '/' + n);
});

test('detector receives only the observation: frozen object without truth, truth access throws', () => {
  const g = G.generate({ scenario: 'F', seed: 11 });
  assert.ok(!('truth' in g.observation));
  const guarded = new Proxy(Object.freeze(Object.assign({}, g.observation)), {
    get(t, k) { if (k === 'truth' || k === 'signals') throw new Error('detector read hidden truth'); return t[k]; },
    has(t, k) { if (k === 'truth') throw new Error('detector probed truth'); return k in t; }
  });
  const r = D.detect(guarded);
  assert.ok(Array.isArray(r.candidates));
  assert.strictEqual(D.detect.length <= 2, true);
});

test('weak scenario F: track detectable by integration although per-pixel SNR < 1', () => {
  const g = G.generate({ scenario: 'F', seed: 11 });
  const s = g.truth.signals[0];
  assert.ok(s.snr < 1);
  const r = D.detect(g.observation);
  assert.ok(near(r.candidates, s.startBin, s.drift, r.driftStep, 1, 2));
});

test('experiment runner produces rates with sample sizes and compare() counts misses/FPs', () => {
  const sum = X.runExperiment({ amplitudes: [0.3, 2], trialsPerAmp: 6, noiseTrials: 6, nBins: 64, nTime: 64 });
  assert.strictEqual(sum.completed, 18);
  assert.strictEqual(sum.byAmplitude[1].n, 6);
  assert.ok(sum.byAmplitude[1].detectionRate >= sum.byAmplitude[0].detectionRate);
  assert.ok(sum.falsePositiveRate >= 0 && sum.falsePositiveRate <= 1);
  const g = G.generate({ scenario: 'D', seed: 42 });
  const r = D.detect(g.observation);
  const cmp = X.compare(r.candidates, g.truth, r.driftStep);
  assert.strictEqual(cmp.rows.length, 4);
  assert.ok(cmp.misses <= 1);
});

test('import validation: CSV/JSON parse, bad values and oversize rejected', () => {
  const fs = require('node:fs');
  const csv = fs.readFileSync(path.join(__dirname, '..', 'data', 'example-import.csv'), 'utf8');
  const obs = IO.parseCSV(csv, 'example-import.csv');
  assert.ok(obs.nBins >= 8 && obs.nTime >= 8);
  assert.ok(Array.isArray(D.detect(obs).candidates));
  assert.throws(() => IO.parseCSV('1,2,3\n4,x,6\n'.repeat(5), 'bad.csv'));
  const rows = Array.from({ length: 10 }, () => Array(10).fill(1));
  rows[3][4] = 'NaN';
  assert.throws(() => IO.parseJSON(JSON.stringify({ data: rows })), /Non-finite/);
  assert.throws(() => IO.fromRows(Array.from({ length: 2049 }, () => [1, 2, 3, 4, 5, 6, 7, 8])), /cap/);
  const j = IO.parseJSON(JSON.stringify({ data: Array.from({ length: 10 }, () => Array(12).fill(2)), freqs: Array.from({ length: 12 }, (_, i) => 100 + i), times: Array.from({ length: 10 }, (_, i) => i * 0.5) }));
  assert.ok(j.axis.unitsValid && j.nBins === 12);
  // round trip of our own export
  const g = G.generate({ scenario: 'B', seed: 2, nBins: 64, nTime: 64 });
  const back = IO.parseJSON(IO.observationJSON(g.observation));
  assert.strictEqual(back.nBins, 64);
  assert.ok(/SIMULATED/.test(IO.observationJSON(g.observation)));
});

test('time-localised burst search adds recall on intermittent signals without noise-only hits', () => {
  let full = 0, combined = 0;
  for (let s = 1; s <= 12; s++) {
    const g = G.generate({ scenario: 'E', seed: s, amplitude: 2, burstProb: 0.2 });
    const r = D.detect(g.observation), b = D.detectBursts(g.observation, {}, r.candidates), sg = g.truth.signals[0];
    const fh = r.candidates.some(c => Math.abs(c.s0 - sg.startBin) <= 3);
    const bh = b.some(x => Math.abs(x.midBin - G.binAt(sg, x.windowStart + 16)) <= 3);
    full += fh; combined += (fh || bh);
  }
  assert.ok(combined > full, `combined ${combined} vs full ${full}`);
  let fp = 0;
  for (let s = 0; s < 10; s++) {
    const g = G.generate({ scenario: 'A', seed: 7000 + s, nBins: 128, nTime: 128, mode: 'direct' });
    if (D.detectBursts(g.observation, {}, []).length) fp++;
  }
  assert.ok(fp <= 1, 'noise-only burst hits in ' + fp + '/10');
});
