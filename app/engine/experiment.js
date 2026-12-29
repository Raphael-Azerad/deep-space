/* Deep Space — Monte-Carlo experiment runner and truth comparison.
   The detector still only sees observations; truth is used afterwards, here, for scoring. */
(function (root) {
  'use strict';
  var node = typeof module !== 'undefined' && module.exports;
  var DSP = node ? require('./dsp.js') : root.DeepSpaceDSP;
  var G = node ? require('./generator.js') : root.DeepSpaceGenerator;
  var Det = node ? require('./detector.js') : root.DeepSpaceDetector;

  var MAX_TRIALS = 2000;

  // Match a candidate to an injected component: start bin within tolBins (evaluated at the candidate's
  // first valid step) and drift within tolDriftSteps drift-grid steps.
  function matches(c, sig, driftStep, tolBins, tolDriftSteps) {
    var trueBin = G.binAt(sig, c.startStep);
    return Math.abs(c.startBin - trueBin) <= tolBins &&
      Math.abs(c.driftBinsPerStep - sig.drift) <= tolDriftSteps * driftStep + 1e-9;
  }

  function compare(candidates, truth, driftStep, tol) {
    tol = tol || { bins: 2, drift: 3 };
    var used = {}, rows = [];
    truth.signals.forEach(function (sig, i) {
      var best = null;
      candidates.forEach(function (c, j) {
        if (used[j] || !matches(c, sig, driftStep, tol.bins, tol.drift)) return;
        if (!best || c.score > best.c.score) best = { c: c, j: j };
      });
      if (best) used[best.j] = true;
      rows.push({ truthIndex: i, kind: sig.kind, injectedBin: sig.startBin, injectedDrift: sig.drift, snr: sig.snr,
        detected: !!best, candidateId: best ? best.c.id : null,
        freqErrorBins: best ? best.c.startBin - G.binAt(sig, best.c.startStep) : null,
        driftErrorBinsPerStep: best ? best.c.driftBinsPerStep - sig.drift : null });
    });
    var falsePositives = candidates.filter(function (c, j) { return !used[j]; });
    return { rows: rows, misses: rows.filter(function (r) { return !r.detected; }).length, falsePositives: falsePositives };
  }

  // ROC-style curve. signalScores: one entry per signal trial = score of the candidate matched to the injected
  // tone (null if none found at the search threshold). noiseScores: one entry per noise-only trial = highest
  // candidate score (null if none). At threshold th: detection rate = P(signal score >= th),
  // false-positive rate = P(noise-only trial has any candidate >= th). Rates are empirical fractions, with n.
  function rocCurve(signalScores, noiseScores, thresholds) {
    var nS = signalScores.length, nN = noiseScores.length;
    var pts = thresholds.slice().sort(function (a, b) { return a - b; }).map(function (th) {
      var d = 0, f = 0, i;
      for (i = 0; i < nS; i++) if (signalScores[i] != null && signalScores[i] >= th) d++;
      for (i = 0; i < nN; i++) if (noiseScores[i] != null && noiseScores[i] >= th) f++;
      return { threshold: th, detectionRate: nS ? d / nS : null, falsePositiveRate: nN ? f / nN : null, detections: d, falseAlarms: f };
    });
    // Trapezoid area over the covered FPR range only (thresholds below the search threshold are unobserved).
    var area = 0;
    for (var i = 1; i < pts.length; i++) {
      var a = pts[i - 1], b = pts[i];
      if (a.falsePositiveRate == null || b.falsePositiveRate == null) continue;
      area += Math.abs(a.falsePositiveRate - b.falsePositiveRate) * (a.detectionRate + b.detectionRate) / 2;
    }
    return { points: pts, nSignal: nS, nNoise: nN, partialArea: area };
  }

  // Re-observation test: ask the generator for a NEW noise realisation of the same observation config
  // (same hidden signal parameters, different noiseSeed), run the detector blind on it, and check whether a
  // track consistent with `cand` appears again. Truth is never consulted; the generator is the "sky".
  function persists(cand, candidates, driftStep, T, tolBins, tolDriftSteps) {
    tolBins = tolBins == null ? 3 : tolBins; tolDriftSteps = tolDriftSteps == null ? 3 : tolDriftSteps;
    var mid = (T - 1) / 2, b0 = cand.s0 + cand.driftBinsPerStep * mid, best = null;
    candidates.forEach(function (c) {
      var b1 = c.s0 + c.driftBinsPerStep * mid;
      if (Math.abs(b1 - b0) <= tolBins && Math.abs(c.driftBinsPerStep - cand.driftBinsPerStep) <= tolDriftSteps * driftStep + 1e-9)
        if (!best || c.score > best.score) best = c;
    });
    return best;
  }

  function reobserve(obsParams, settings, cand, noiseSeeds) {
    return noiseSeeds.map(function (ns) {
      var p = {}; for (var k in obsParams) p[k] = obsParams[k];
      p.noiseSeed = ns;
      var g = G.generate(p);
      var r = Det.detect(g.observation, settings); // detector sees only the new observation
      var m = persists(cand, r.candidates, r.driftStep, g.observation.nTime);
      return { noiseSeed: ns, persisted: !!m, score: m ? m.score : null, candidateCount: r.candidates.length };
    });
  }

  function makeTrial(cfg, seed, amp) {
    var rng = DSP.makeRng(seed * 7919 + 17);
    var B = cfg.nBins, T = cfg.nTime;
    var p = { scenario: amp == null ? 'A' : 'C', seed: seed, mode: cfg.mode, nBins: B, nTime: T };
    if (amp != null) {
      p.amplitude = amp;
      p.driftRate = Math.round((rng.next() * 0.6 - 0.3) * (T - 1)) / (T - 1);
      p.frequency = Math.round(B * (0.3 + 0.4 * rng.next()));
    }
    return G.generate(p);
  }

  // Returns a stepper so the UI can run trials in chunks with progress. step(n) runs up to n trials.
  function createExperiment(cfg) {
    var c = {
      amplitudes: [0.2, 0.4, 0.6, 0.8, 1.0, 1.5], trialsPerAmp: 20, noiseTrials: 40, threshold: 6.5,
      thresholds: [5, 6, 6.5, 7, 8, 10], seed: 1, mode: 'direct', nBins: 128, nTime: 128, maxDrift: 0.5
    };
    for (var k in cfg) if (cfg[k] !== undefined) c[k] = cfg[k];
    var total = c.amplitudes.length * c.trialsPerAmp + c.noiseTrials;
    if (total > MAX_TRIALS) throw new Error('Too many trials (' + total + ' > ' + MAX_TRIALS + ')');
    var minT = Math.min.apply(null, c.thresholds.concat([c.threshold]));
    var jobs = [];
    c.amplitudes.forEach(function (a) { for (var i = 0; i < c.trialsPerAmp; i++) jobs.push(a); });
    for (var i = 0; i < c.noiseTrials; i++) jobs.push(null);
    var trials = [], idx = 0;

    function runOne(j) {
      var amp = jobs[j], seed = c.seed * 100003 + j;
      var g = makeTrial(c, seed, amp);
      var res = Det.detect(g.observation, { threshold: minT, maxDrift: c.maxDrift });
      var cmp = compare(res.candidates, g.truth, res.driftStep);
      var matched = cmp.rows[0] && cmp.rows[0].detected ? res.candidates.filter(function (x) { return x.id === cmp.rows[0].candidateId; })[0] : null;
      return {
        amplitude: amp, seed: seed,
        matchedScore: matched ? matched.score : null,
        freqErrorBins: matched ? cmp.rows[0].freqErrorBins : null,
        driftErrorBinsPerStep: matched ? cmp.rows[0].driftErrorBinsPerStep : null,
        fpScores: cmp.falsePositives.map(function (x) { return x.score; })
      };
    }

    function summarize() {
      function rate(list, th) {
        var det = list.filter(function (t) { return t.matchedScore != null && t.matchedScore >= th; }).length;
        return list.length ? det / list.length : null;
      }
      var byAmp = c.amplitudes.map(function (a) {
        var list = trials.filter(function (t) { return t.amplitude === a; });
        var hit = list.filter(function (t) { return t.matchedScore != null && t.matchedScore >= c.threshold; });
        function meanAbs(key) { return hit.length ? hit.reduce(function (s, t) { return s + Math.abs(t[key]); }, 0) / hit.length : null; }
        return { amplitude: a, n: list.length, detectionRate: rate(list, c.threshold), falseNegativeRate: list.length ? 1 - rate(list, c.threshold) : null,
          meanAbsFreqErrorBins: meanAbs('freqErrorBins'), meanAbsDriftError: meanAbs('driftErrorBinsPerStep') };
      });
      var noise = trials.filter(function (t) { return t.amplitude == null; });
      var sigTrials = trials.filter(function (t) { return t.amplitude != null; });
      function fpRate(th) { return noise.length ? noise.filter(function (t) { return t.fpScores.some(function (s) { return s >= th; }); }).length / noise.length : null; }
      var sensitivity = c.thresholds.map(function (th) { return { threshold: th, detectionRate: rate(sigTrials, th), noiseFalsePositiveRate: fpRate(th) }; });
      function roc() {
        var grid = [];
        for (var th = Math.ceil(minT * 4) / 4; th <= Math.max(14, minT + 6) + 1e-9; th += 0.25) grid.push(+th.toFixed(2));
        if (grid.indexOf(c.threshold) < 0) grid.push(c.threshold);
        var r = rocCurve(sigTrials.map(function (t) { return t.matchedScore; }),
          noise.map(function (t) { return t.fpScores.length ? Math.max.apply(null, t.fpScores) : null; }), grid);
        r.searchThreshold = minT; r.currentThreshold = c.threshold;
        r.note = 'Covers thresholds >= ' + minT + ' (the lowest threshold searched). Signal trials count only the candidate matched to the injected tone.';
        return r;
      }
      return { config: c, completed: trials.length, total: total, byAmplitude: byAmp,
        noiseTrials: noise.length, falsePositiveRate: fpRate(c.threshold),
        falsePositivesPerSignalObservation: sigTrials.length ? sigTrials.reduce(function (s, t) { return s + t.fpScores.filter(function (x) { return x >= c.threshold; }).length; }, 0) / sigTrials.length : null,
        thresholdSensitivity: sensitivity,
        roc: roc(),
        note: 'Synthetic noise and injected signals only; real-world performance (non-Gaussian noise, real interference) will differ.' };
    }

    return {
      total: total,
      step: function (n) { var end = Math.min(jobs.length, idx + (n || 1)); for (; idx < end; idx++) trials.push(runOne(idx)); return idx >= jobs.length; },
      done: function () { return idx >= jobs.length; },
      progress: function () { return idx / jobs.length; },
      summary: summarize,
      trials: function () { return trials.slice(); }
    };
  }

  function runExperiment(cfg) { var e = createExperiment(cfg); while (!e.step(50)); return e.summary(); }

  var API = { rocCurve: rocCurve, reobserve: reobserve, persists: persists, createExperiment: createExperiment, runExperiment: runExperiment, compare: compare, MAX_TRIALS: MAX_TRIALS };
  if (node) module.exports = API; else root.DeepSpaceExperiment = API;
})(this);
