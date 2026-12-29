'use strict';
// v0.2.0 engine features: ROC, re-observation, start-bin consistency, alias note, sonification, stepwise detection.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const E = (f) => require(path.join(__dirname, '..', 'app', 'engine', f));
const G = E('generator.js'), D = E('detector.js'), X = E('experiment.js'), SN = E('sonify.js'), R = E('runner.js');

test('ROC on a hand-made example gives exact rates per threshold', () => {
  // 4 signal trials (one never found), 5 noise-only trials (three with no candidate at all)
  const roc = X.rocCurve([9, 7, 5.5, null], [6, 8, null, null, null], [5, 6, 7, 8, 10]);
  const at = (th) => roc.points.find(p => p.threshold === th);
  assert.deepStrictEqual([at(5).detectionRate, at(5).falsePositiveRate], [0.75, 0.4]);
  assert.deepStrictEqual([at(6).detectionRate, at(6).falsePositiveRate], [0.5, 0.4]);
  assert.deepStrictEqual([at(7).detectionRate, at(7).falsePositiveRate], [0.5, 0.2]);
  assert.deepStrictEqual([at(8).detectionRate, at(8).falsePositiveRate], [0.25, 0.2]);
  assert.deepStrictEqual([at(10).detectionRate, at(10).falsePositiveRate], [0, 0]);
  assert.strictEqual(roc.nSignal, 4); assert.strictEqual(roc.nNoise, 5);
  // area over covered FPR range: (0.2-0)*(0.25+0)/2 + (0.4-0.2)*(0.5+0.5)/2 = 0.025 + 0.1
  assert.ok(Math.abs(roc.partialArea - 0.125) < 1e-12, String(roc.partialArea));
  // monotone: raising the threshold never raises either rate
  for (let i = 1; i < roc.points.length; i++) {
    assert.ok(roc.points[i].detectionRate <= roc.points[i - 1].detectionRate);
    assert.ok(roc.points[i].falsePositiveRate <= roc.points[i - 1].falsePositiveRate);
  }
});

test('experiment summary includes a ROC with sample sizes and the current threshold', () => {
  const s = X.runExperiment({ amplitudes: [1], trialsPerAmp: 6, noiseTrials: 6, nBins: 64, nTime: 64, threshold: 6.5 });
  assert.strictEqual(s.roc.nSignal, 6); assert.strictEqual(s.roc.nNoise, 6);
  assert.ok(s.roc.points.some(p => p.threshold === 6.5));
  assert.strictEqual(s.roc.currentThreshold, 6.5);
});

test('noiseSeed: new noise realisation, same hidden signals; omitted noiseSeed keeps v0.1 output', () => {
  const p = { scenario: 'C', seed: 11, mode: 'direct', nBins: 64, nTime: 64 };
  const a = G.generate(p), b = G.generate(Object.assign({ noiseSeed: 99 }, p)), c = G.generate(p);
  assert.deepStrictEqual(a.truth, b.truth);
  assert.notDeepStrictEqual(Array.from(a.observation.data.slice(0, 50)), Array.from(b.observation.data.slice(0, 50)));
  assert.deepStrictEqual(Array.from(a.observation.data), Array.from(c.observation.data));
});

test('re-observation: a real injected track persists; a track fabricated on noise does not', () => {
  const p = { scenario: 'C', seed: 5, mode: 'direct', amplitude: 1.5, frequency: 60, driftRate: 0.2, nBins: 128, nTime: 128 };
  const g = G.generate(p), r = D.detect(g.observation);
  const real = r.candidates[0];
  assert.ok(real);
  const re = X.reobserve(g.observation.params, r.settings, real, [1001, 1002]);
  assert.ok(re.every(x => x.persisted), JSON.stringify(re));
  const fake = { s0: 20, driftBinsPerStep: -0.3, score: 7 };
  const re2 = X.reobserve(g.observation.params, r.settings, fake, [1001, 1002]);
  assert.ok(re2.every(x => !x.persisted), JSON.stringify(re2));
});

test('late-entering track: startBin/startStep is first in-band point; searchStartBin is the extrapolated step-0 bin', () => {
  // starts outside the band (bin -20 at step 0) drifting up at 0.4 bins/step: enters at step ~50
  const g = G.generate({ scenario: 'C', seed: 3, mode: 'direct', amplitude: 3, frequency: -20, driftRate: 0.4, nBins: 128, nTime: 128 });
  const r = D.detect(g.observation);
  const c = r.candidates.find(x => x.entersLate);
  assert.ok(c, JSON.stringify(r.candidates.slice(0, 2)));
  assert.ok(c.searchStartBin < 0 && c.startBin >= 0 && c.startStep > 0);
  assert.strictEqual(c.startBin, c.searchStartBin + Math.round(c.driftIndex * c.startStep * r.driftStep));
  assert.ok(Math.abs(c.startBin - G.binAt(g.truth.signals[0], c.startStep)) <= 2);
  assert.strictEqual(c.aliasNote, undefined); // Mode 2 (direct) data: no aliasing note
});

test('Mode 1 track hitting the band edge gets an aliased-continuation note with the opposite-edge bin', () => {
  const g = G.generate({ scenario: 'C', seed: 4, mode: 'stft', amplitude: 3, frequency: 90, driftRate: 0.4, nBins: 128, nTime: 128 });
  const r = D.detect(g.observation);
  const c = r.candidates.find(x => x.leavesEarly);
  assert.ok(c && /alias/.test(c.aliasNote), JSON.stringify(r.candidates.slice(0, 2)));
  assert.ok(c.endBin >= 125 && /bin [0-2]\b/.test(c.aliasNote), c.aliasNote);
});

test('stepwise createDetection gives identical results to detect() and reports progress', () => {
  const g = G.generate({ scenario: 'D', seed: 8, mode: 'direct', nBins: 64, nTime: 64 });
  const d = D.createDetection(g.observation, {}); let last = 0, steps = 0;
  while (!d.step(3)) { assert.ok(d.progress() >= last); last = d.progress(); steps++; }
  assert.ok(steps > 3);
  const a = d.result(), b = D.detect(g.observation, {});
  assert.deepStrictEqual(a.candidates.map(c => [c.s0, c.driftIndex, c.score]), b.candidates.map(c => [c.s0, c.driftIndex, c.score]));
});

test('runner falls back to the chunked main thread without Worker and returns both results', async () => {
  const g = G.generate({ scenario: 'B', seed: 2, mode: 'direct', nBins: 64, nTime: 64 });
  const prog = [];
  const res = await new Promise((ok, bad) => R.run(g.observation, [{ mitigation: false }, { mitigation: true }],
    { bursts: false, chunk: 2, onProgress: p => prog.push(p), onDone: (r, mode) => ok({ r, mode }), onError: bad }));
  assert.strictEqual(res.mode, 'main'); assert.strictEqual(res.r.length, 2);
  assert.ok(prog.length >= 1 && prog[prog.length - 1] === 1);
  assert.deepStrictEqual(res.r[0].candidates.map(c => c.s0), D.detect(g.observation, { mitigation: false }).candidates.map(c => c.s0));
  // cancel stops before completion
  let called = false;
  const job = R.run(g.observation, [{}], { chunk: 1, onDone: () => { called = true; } });
  job.cancel();
  await new Promise(r => setTimeout(r, 50));
  assert.strictEqual(called, false);
  // worker source is assembled from the same engine source plus the shared job body
  const src = R.workerSource({ dsp: '/*dsp*/', detector: '/*det*/' });
  assert.ok(/jobBody/.test(src) && /onmessage/.test(src));
});

test('sonification mappings: waveform resample and spectrogram oscillator bank follow the documented rules', () => {
  const re = new Float32Array(1000).map((_, i) => Math.sin(2 * Math.PI * 10 * i / 1000)); // 10 Hz at 1 kHz, 1 s
  const w = SN.waveformToAudio(re, 1000, 8000, 0.5);
  assert.strictEqual(w.samples.length, 4000);
  assert.ok(Math.abs(w.speedUp - 2) < 1e-9); // 1 s of data in 0.5 s => 10 Hz heard at 20 Hz
  assert.ok(Math.max(...w.samples.map(Math.abs)) <= 0.9 + 1e-6);
  // spectrogram: one bright pixel in row 3, channel 7 of 16 -> only that band, only that row is loud
  const B = 16, T = 8, data = new Float32Array(B * T).fill(1); data[3 * B + 7] = 11;
  const bands = SN.spectrogramBands(data, B, T, 8, 200, 3200);
  assert.strictEqual(bands.amps[3 * 8 + 3], 1); // channel 7 -> band 3 of 8
  assert.strictEqual(bands.amps.reduce((s, v) => s + (v > 0 ? 1 : 0), 0), 1);
  assert.ok(Math.abs(bands.freqs[0] - 200) < 1e-9 && Math.abs(bands.freqs[7] - 3200) < 1e-9);
  assert.strictEqual(SN.rowAt(5, 10, 256), 128);
  const audio = SN.spectrogramToAudio(data, B, T, 8000, 1, { nOsc: 8 });
  const rms = (a, b) => Math.sqrt(audio.samples.slice(a, b).reduce((s, v) => s + v * v, 0) / (b - a));
  assert.ok(rms(3500, 4000) > 10 * (rms(7000, 7900) + 1e-9)); // loud near row 3 (t = 3.5/8 s), silent at the end
});
