/* Deep Space — detector. detect(observation, settings) only ever sees the observation matrix + axis metadata.
   Steps: robust per-channel baseline/noise -> z-scores -> optional interference mask -> drift search
   -> threshold -> explanation-based non-maximum suppression -> ranked candidates. */
(function deepSpaceModule(root) {
  'use strict';
  var DSP = (typeof module !== 'undefined' && module.exports) ? require('./dsp.js') : root.DeepSpaceDSP;
  var median = DSP.median;

  function defaultSettings() {
    return {
      threshold: 6.5,        // score threshold (approx. integrated SNR, see docs)
      maxDrift: 0.5,         // bins per time step searched in [-maxDrift, +maxDrift]
      minCoverage: 0.5,      // fraction of time steps a track must stay inside the band
      mitigation: false,     // mask persistent stationary channels
      occupancyThreshold: 0.3, // channel flagged if > this fraction of samples have z > 3
      baselineWindow: 8,     // running-median half width (channels) for the bandpass baseline
      claimWidth: 2,         // NMS: pixels within +-claimWidth bins of a stronger track are "explained"
      maxCandidates: 30
    };
  }

  function runningMedian(arr, half) {
    var n = arr.length, out = new Float64Array(n);
    for (var i = 0; i < n; i++) {
      var lo = Math.max(0, i - half), hi = Math.min(n, i + half + 1);
      out[i] = median(Array.prototype.slice.call(arr, lo, hi));
    }
    return out;
  }

  // Robust normalisation. Baseline per channel = median over time, smoothed across neighbouring channels
  // with a running median so a single persistent tone is NOT absorbed into its own baseline.
  // Noise scale = 1.4826 * MAD (also smoothed). Then a global null calibration (mean/sd of z in
  // unflagged channels) corrects the skew of chi-squared power so integrated sums are ~N(0, n).
  function normalize(obs, s) {
    var B = obs.nBins, T = obs.nTime, X = obs.data;
    var med = new Float64Array(B), mad = new Float64Array(B), col = new Float64Array(T);
    for (var c = 0; c < B; c++) {
      for (var t = 0; t < T; t++) col[t] = X[t * B + c];
      var m = median(col); med[c] = m;
      for (t = 0; t < T; t++) col[t] = Math.abs(col[t] - m);
      mad[c] = median(col);
    }
    var base = runningMedian(med, s.baselineWindow), scaleMad = runningMedian(mad, s.baselineWindow);
    var globalMad = median(mad);
    var z = new Float32Array(B * T);
    var scale = new Float64Array(B);
    for (c = 0; c < B; c++) {
      var sc = 1.4826 * (scaleMad[c] > 0 ? scaleMad[c] : globalMad);
      scale[c] = sc > 0 && isFinite(sc) ? sc : 0; // 0 => degenerate (e.g. constant data)
    }
    for (t = 0; t < T; t++) for (c = 0; c < B; c++) {
      var i = t * B + c;
      z[i] = scale[c] > 0 ? (X[i] - base[c]) / scale[c] : 0;
    }
    // Channel occupancy: fraction of samples well above the baseline (persistent narrowband power).
    var occ = new Float64Array(B), flagged = new Uint8Array(B);
    for (c = 0; c < B; c++) {
      var k = 0;
      for (t = 0; t < T; t++) if (z[t * B + c] > 3) k++;
      occ[c] = k / T;
    }
    for (c = 0; c < B; c++) if (occ[c] > s.occupancyThreshold) {
      for (var d = -1; d <= 1; d++) if (c + d >= 0 && c + d < B) flagged[c + d] = 1; // dilate by one channel
    }
    // Null calibration over unflagged channels.
    var sum = 0, sum2 = 0, cnt = 0;
    for (t = 0; t < T; t++) for (c = 0; c < B; c++) if (!flagged[c]) {
      var v = z[t * B + c]; if (v > 8) v = 8; // winsorise so rare strong pixels don't dominate
      sum += v; sum2 += v * v; cnt++;
    }
    var mu = cnt ? sum / cnt : 0, sd = cnt ? Math.sqrt(Math.max(0, sum2 / cnt - mu * mu)) : 1;
    if (!(sd > 1e-12)) { sd = 1; mu = 0; }
    for (i = 0; i < z.length; i++) z[i] = (z[i] - mu) / sd;
    if (!(scale.some(function (x) { return x > 0; }))) z.fill(0);
    return { z: z, baseline: base, scale: scale, occupancy: occ, flagged: flagged, calib: { mean: mu, sd: sd } };
  }

  function mergeSettings(settings) {
    var s = defaultSettings();
    if (settings) for (var key in settings) if (settings[key] !== undefined) s[key] = settings[key];
    return s;
  }

  // Stepwise drift search so callers (Web Worker or chunked main thread) can report progress and cancel.
  // createDetection(obs, settings).step(n) searches up to n drift rates; result() finishes NMS + description.
  function createDetection(observation, settings) {
    var s = mergeSettings(settings);
    var B = observation.nBins, T = observation.nTime;
    var norm = normalize(observation, s);
    var z = norm.z;
    var masked = new Uint8Array(B);
    if (s.mitigation) masked.set(norm.flagged);
    var K = Math.max(0, Math.floor(s.maxDrift * (T - 1) + 1e-9));
    var driftStep = 1 / (T - 1);
    var ext = B + 2 * K; // start bins from -K .. B-1+K so tracks entering the band later are searched
    var acc = new Float64Array(ext), cnt = new Int32Array(ext);
    var minValid = Math.ceil(s.minCoverage * T);
    var hits = [], k = -K, out = null;

    function searchOne(k) {
      acc.fill(0); cnt.fill(0);
      for (var t = 0; t < T; t++) {
        var off = Math.round(k * t * driftStep), row = t * B;
        // bin = (j - K) + off must lie in [0, B): j in [K - off, K - off + B)
        var jlo = Math.max(0, K - off), jhi = Math.min(ext, K - off + B);
        for (var j = jlo; j < jhi; j++) {
          var b = j - K + off;
          if (masked[b]) continue; // masked pixels are invalid; tracks are never wrapped
          acc[j] += z[row + b]; cnt[j]++;
        }
      }
      for (j = 0; j < ext; j++) {
        if (cnt[j] < minValid || cnt[j] === 0) continue;
        var score = acc[j] / Math.sqrt(cnt[j]);
        if (score >= s.threshold) hits.push({ s0: j - K, k: k, score: score, n: cnt[j] });
      }
    }

    function finish() {
      hits.sort(function (a, b) { return b.score - a.score; });
      if (hits.length > 20000) hits.length = 20000;
      // Explanation-based NMS: a hit is kept only if the evidence NOT already explained by
      // stronger kept tracks (pixels within +-claimWidth bins of them) still passes the threshold.
      var claimed = new Uint8Array(B * T), kept = [], t, b;
      for (var h = 0; h < hits.length && kept.length < s.maxCandidates; h++) {
        var c = hits[h], r = 0, nv = 0;
        for (t = 0; t < T; t++) {
          b = c.s0 + Math.round(c.k * t * driftStep);
          if (b < 0 || b >= B || masked[b]) continue;
          nv++;
          if (!claimed[t * B + b]) r += z[t * B + b];
        }
        if (!nv || r / Math.sqrt(nv) < s.threshold) continue;
        for (t = 0; t < T; t++) {
          b = c.s0 + Math.round(c.k * t * driftStep);
          for (var d = -s.claimWidth; d <= s.claimWidth; d++) if (b + d >= 0 && b + d < B) claimed[t * B + b + d] = 1;
        }
        kept.push(describe(observation, z, masked, norm, c, driftStep));
      }
      kept.forEach(function (c, i) { c.id = i + 1; });
      var flaggedList = [];
      for (var i = 0; i < B; i++) if (norm.flagged[i]) flaggedList.push(i);
      return {
        candidates: kept,
        z: z, masked: masked, flaggedChannels: flaggedList,
        norm: { baseline: norm.baseline, scale: norm.scale, occupancy: norm.occupancy, calib: norm.calib },
        settings: s, driftStep: driftStep, nTracksTested: (2 * K + 1) * ext, nHitsAboveThreshold: hits.length
      };
    }

    return {
      total: 2 * K + 1,
      step: function (n) { var end = Math.min(K, k + (n || 1) - 1); for (; k <= end; k++) searchOne(k); return k > K; },
      progress: function () { return (k + K) / (2 * K + 1); },
      done: function () { return k > K; },
      result: function () { if (!out) { while (k <= K) searchOne(k++); out = finish(); } return out; }
    };
  }

  function detect(observation, settings) { return createDetection(observation, settings).result(); }

  function trackBins(c, T, B, driftStep) {
    var out = [];
    for (var t = 0; t < T; t++) { var b = c.s0 + Math.round(c.k * t * driftStep); if (b >= 0 && b < B) out.push([t, b]); }
    return out;
  }

  function describe(obs, z, masked, norm, c, driftStep) {
    var B = obs.nBins, T = obs.nTime, ax = obs.axis || {};
    var pts = trackBins(c, T, B, driftStep).filter(function (p) { return !masked[p[1]]; });
    var sum = 0, pos = 0;
    pts.forEach(function (p) { var v = z[p[0] * B + p[1]]; sum += v; if (v > 2) pos++; });
    var first = pts[0], last = pts[pts.length - 1];
    var drift = c.k * driftStep;
    var persistence = pts.length ? pos / pts.length : 0;
    var stationary = c.k === 0;
    var occ = norm.occupancy[first[1]];
    var cand = {
      startBin: first[1], endBin: last[1], startStep: first[0], endStep: last[0],
      driftBinsPerStep: drift, driftIndex: c.k,
      score: c.score, nValid: pts.length, coverage: pts.length / T,
      meanZ: pts.length ? sum / pts.length : 0, persistence: persistence,
      zeroDrift: stationary, channelOccupancy: occ,
      classification: stationary && (persistence > 0.6 || occ > 0.3)
        ? 'stationary - potential interference'
        : (stationary ? 'zero-drift candidate' : 'drifting narrowband candidate'),
      s0: c.s0,
      // The drift search indexes tracks by their (extrapolated) bin at step 0. For a track that enters
      // the band late this lies outside [0, nBins); startBin/startStep is where it is first observed.
      searchStartBin: c.s0, searchStartStep: 0,
      entersLate: first[0] > 0 && (c.s0 < 0 || c.s0 >= B),
      leavesEarly: last[0] < T - 1 && (c.s0 + Math.round(c.k * (T - 1) * driftStep) < 0 || c.s0 + Math.round(c.k * (T - 1) * driftStep) >= B)
    };
    // Complex-sampled (Mode 1 waveform) data: a tone drifting past +-fs/2 aliases to the opposite band edge.
    if (obs.params && obs.params.mode === 'stft' && (cand.entersLate || cand.leavesEarly)) {
      var notes = [];
      if (cand.leavesEarly) notes.push('leaves the band after step ' + cand.endStep + '; in complex-sampled data it would continue (aliased) near bin ' + (((cand.endBin + Math.sign(drift) * 1) % B + B) % B) + ' at the opposite edge');
      if (cand.entersLate) notes.push('enters the band at step ' + cand.startStep + '; before that it may be visible (aliased) near bin ' + (((c.s0 % B) + B) % B) + ' at the opposite edge');
      cand.aliasNote = 'Track ' + notes.join(' and ') + '. The detector does not wrap tracks across the band edge.';
    }
    if (ax.unitsValid) {
      cand.startFreqHz = ax.f0 + cand.startBin * ax.df;
      cand.endFreqHz = ax.f0 + cand.endBin * ax.df;
      cand.driftHzPerSec = drift * ax.df / ax.dt;
      cand.durationSec = (cand.endStep - cand.startStep + 1) * ax.dt;
    }
    return cand;
  }

  // Intensity along a candidate track vs. nearby off-track background (mean z of bins +-3..6 away).
  function trackProfile(result, obs, cand) {
    var B = obs.nBins, T = obs.nTime, z = result.z, on = [], off = [];
    for (var t = 0; t < T; t++) {
      var b = cand.s0 + Math.round(cand.driftIndex * t * result.driftStep);
      if (b < 0 || b >= B) { on.push(null); off.push(null); continue; }
      on.push(z[t * B + b]);
      var s = 0, n = 0;
      for (var d = 3; d <= 6; d++) {
        if (b - d >= 0) { s += z[t * B + b - d]; n++; }
        if (b + d < B) { s += z[t * B + b + d]; n++; }
      }
      off.push(n ? s / n : null);
    }
    return { on: on, off: off };
  }

  function plainEnglish(c, units) {
    var dr = units && c.driftHzPerSec != null ? c.driftHzPerSec.toFixed(2) + ' Hz/s' : c.driftBinsPerStep.toFixed(4) + ' bins/step';
    var txt = 'A narrowband track ' + (c.zeroDrift ? 'that stays in one channel' : 'drifting at ' + dr) +
      ', integrated score ' + c.score.toFixed(1) + ' (approx. SNR assuming independent Gaussian-like noise) over ' +
      c.nValid + ' time steps (' + Math.round(c.coverage * 100) + '% coverage). ';
    if (c.classification.indexOf('interference') >= 0) txt += 'It is persistent and does not drift, which is typical of local interference rather than a distant moving source. ';
    else if (c.score < 9) txt += 'It is close to the threshold, so it may be a statistical outlier. ';
    txt += 'This is a candidate in simulated or imported data, not a confirmed signal of any particular origin; confirmation would need re-observation and independent checks.';
    return txt;
  }

  // Optional time-localised search: run the same detector on overlapping time windows so a signal that
  // is only "on" briefly is not diluted by the full observation length. Uses a stricter threshold
  // (more windows searched => more chances for noise outliers). Hits overlapping a full-length
  // candidate (within 3 bins at the window's midpoint) are dropped.
  function detectBursts(observation, settings, fullCandidates) {
    var s = mergeSettings(settings);
    var B = observation.nBins, T = observation.nTime, W = Math.min(T, s.burstWindow || 32), hop = W >> 1;
    var thr = s.burstThreshold || 7.5, out = [];
    if (T < 2 * W) return out;
    for (var t0 = 0; t0 + W <= T; t0 += hop) {
      var sub = { nBins: B, nTime: W, data: observation.data.subarray(t0 * B, (t0 + W) * B), axis: { unitsValid: false } };
      var r = detect(sub, { threshold: thr, maxDrift: s.maxDrift, minCoverage: 0.8, mitigation: s.mitigation, occupancyThreshold: s.occupancyThreshold, maxCandidates: 5 });
      r.candidates.forEach(function (c) {
        var mid = t0 + W / 2, bMid = c.s0 + c.driftBinsPerStep * (W / 2);
        var explained = (fullCandidates || []).concat(out).some(function (f) {
          var fs = f.windowStart != null ? f : null;
          if (fs) return Math.abs(fs.windowStart - t0) <= hop && Math.abs(fs.midBin - bMid) <= 3;
          return Math.abs(f.s0 + f.driftIndex * mid / (T - 1) - bMid) <= 3;
        });
        if (!explained) out.push({ windowStart: t0, windowEnd: t0 + W - 1, midBin: bMid, startBin: c.startBin, endBin: c.endBin,
          driftBinsPerStep: c.driftBinsPerStep, score: c.score, classification: 'time-localised (burst-like) candidate' });
      });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    return out.slice(0, 10);
  }

  var API = { detect: detect, createDetection: createDetection, mergeSettings: mergeSettings, detectBursts: detectBursts, defaultSettings: defaultSettings, normalize: normalize, trackProfile: trackProfile, plainEnglish: plainEnglish, trackBins: trackBins };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.DeepSpaceDetector = API;
  // Keep this module's own source so the app can build an inline-Blob Web Worker from it (file:// safe).
  if (!(typeof module !== 'undefined' && module.exports)) (root.DeepSpaceSources = root.DeepSpaceSources || {}).detector = '(' + deepSpaceModule.toString() + ')(self);';
})(this);
