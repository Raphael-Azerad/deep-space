/* Deep Space — sonification (pure functions; the app plays the result through WebAudio).
   This is a SONIFICATION: a documented mapping of the data to sound, not what a radio telescope "sounds like".

   Mode 1 (waveform available): the real part of the simulated complex baseband waveform is resampled by
   linear interpolation so the whole observation lasts `durationSec`. Speed-up factor
   k = (nSamples / sampleRate) / durationSec; every baseband frequency |f| is heard at k·|f| Hz (negative and
   positive offsets fold together because only the real part is played). Peak-normalised to 0.9.

   Spectrogram data (Mode 2, imports): each time row drives an additive oscillator bank. Channels are grouped
   into `nOsc` bands (max power in the group); band i plays a sine at fLo·(fHi/fLo)^(i/(nOsc-1)) Hz (log spacing,
   low channel -> low pitch). Its amplitude is max(0, P - median(P)) / (P99 - median(P)), clipped to [0, 1],
   using the actual matrix values P; amplitudes are linearly interpolated between rows. Row t sounds at
   time t/nTime · durationSec, so the playhead maps directly to a waterfall row. */
(function (root) {
  'use strict';
  var node = typeof module !== 'undefined' && module.exports;

  function normalizePeak(out, peak) {
    var m = 0, i;
    for (i = 0; i < out.length; i++) { var a = Math.abs(out[i]); if (a > m) m = a; }
    if (m > 0) for (i = 0; i < out.length; i++) out[i] *= peak / m;
    return out;
  }

  function waveformToAudio(re, srcRate, outRate, durationSec) {
    var n = Math.max(1, Math.round(outRate * durationSec)), out = new Float32Array(n), L = re.length;
    var step = (L - 1) / Math.max(1, n - 1);
    for (var i = 0; i < n; i++) {
      var x = i * step, j = Math.floor(x), f = x - j;
      out[i] = j + 1 < L ? re[j] * (1 - f) + re[j + 1] * f : re[L - 1];
    }
    // short fade in/out to avoid clicks
    var fade = Math.min(n >> 1, Math.round(outRate * 0.02));
    for (i = 0; i < fade; i++) { var g = i / fade; out[i] *= g; out[n - 1 - i] *= g; }
    return { samples: normalizePeak(out, 0.9), speedUp: (L / srcRate) / durationSec };
  }

  function quantile(sorted, q) { return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]; }

  // Returns per-row band amplitudes (nTime x nOsc, row-major) in [0, 1] and band frequencies.
  function spectrogramBands(data, nBins, nTime, nOsc, fLo, fHi) {
    nOsc = Math.max(2, Math.min(nOsc, nBins));
    var sorted = Float64Array.from(data).sort();
    var med = quantile(sorted, 0.5), hi = quantile(sorted, 0.99), span = hi - med > 0 ? hi - med : 1;
    var amps = new Float32Array(nTime * nOsc), freqs = new Float64Array(nOsc);
    for (var k = 0; k < nOsc; k++) freqs[k] = fLo * Math.pow(fHi / fLo, k / (nOsc - 1));
    for (var t = 0; t < nTime; t++) for (k = 0; k < nOsc; k++) {
      var b0 = Math.floor(k * nBins / nOsc), b1 = Math.max(b0 + 1, Math.floor((k + 1) * nBins / nOsc)), m = -Infinity;
      for (var b = b0; b < b1; b++) { var v = data[t * nBins + b]; if (v > m) m = v; }
      amps[t * nOsc + k] = Math.max(0, Math.min(1, (m - med) / span));
    }
    return { amps: amps, freqs: freqs, nOsc: nOsc, median: med, p99: hi };
  }

  function spectrogramToAudio(data, nBins, nTime, outRate, durationSec, opts) {
    opts = opts || {};
    var bands = spectrogramBands(data, nBins, nTime, opts.nOsc || 48, opts.fLo || 200, opts.fHi || 3200);
    var n = Math.max(1, Math.round(outRate * durationSec)), out = new Float32Array(n), K = bands.nOsc;
    var phase = new Float64Array(K), inc = new Float64Array(K);
    for (var k = 0; k < K; k++) inc[k] = 2 * Math.PI * bands.freqs[k] / outRate;
    for (var i = 0; i < n; i++) {
      var r = i / n * nTime - 0.5, t0 = Math.max(0, Math.floor(r)), t1 = Math.min(nTime - 1, t0 + 1), f = Math.max(0, Math.min(1, r - t0));
      var s = 0, a0 = t0 * K, a1 = t1 * K;
      for (k = 0; k < K; k++) {
        var a = bands.amps[a0 + k] * (1 - f) + bands.amps[a1 + k] * f;
        if (a > 0) s += a * Math.sin(phase[k]);
        phase[k] += inc[k];
      }
      out[i] = s;
    }
    var fade = Math.min(n >> 1, Math.round(outRate * 0.02));
    for (i = 0; i < fade; i++) { var g = i / fade; out[i] *= g; out[n - 1 - i] *= g; }
    return { samples: normalizePeak(out, 0.9), bands: bands };
  }

  // Playhead: elapsed seconds -> waterfall row (time step).
  function rowAt(elapsedSec, durationSec, nTime) { return Math.max(0, Math.min(nTime, elapsedSec / durationSec * nTime)); }

  var API = { waveformToAudio: waveformToAudio, spectrogramBands: spectrogramBands, spectrogramToAudio: spectrogramToAudio, rowAt: rowAt };
  if (node) module.exports = API; else root.DeepSpaceSonify = API;
})(this);
