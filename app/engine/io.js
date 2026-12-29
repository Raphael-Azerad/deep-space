/* Deep Space — import validation and export formatting (pure functions, no DOM). */
(function (root) {
  'use strict';
  var MAX_DIM = 2048, MAX_BYTES = 20 * 1024 * 1024;

  function fail(msg) { throw new Error(msg); }

  function monotonic(a) { for (var i = 1; i < a.length; i++) if (!(a[i] > a[i - 1])) return false; return true; }

  // rows = time steps, columns = frequency channels.
  function fromRows(rows, freqs, times, sourceName) {
    if (!Array.isArray(rows) || !rows.length) fail('No data rows found');
    var T = rows.length, B = rows[0].length;
    if (!B) fail('First row is empty');
    if (T > MAX_DIM || B > MAX_DIM) fail('Matrix ' + T + 'x' + B + ' exceeds the ' + MAX_DIM + 'x' + MAX_DIM + ' cap');
    if (T < 8 || B < 8) fail('Need at least 8 time steps and 8 channels (got ' + T + 'x' + B + ')');
    var data = new Float32Array(T * B);
    for (var t = 0; t < T; t++) {
      if (!Array.isArray(rows[t]) || rows[t].length !== B) fail('Row ' + (t + 1) + ' has ' + (rows[t] ? rows[t].length : 0) + ' values; expected ' + B);
      for (var c = 0; c < B; c++) {
        var v = Number(rows[t][c]);
        if (!isFinite(v)) fail('Non-finite value at row ' + (t + 1) + ', column ' + (c + 1));
        data[t * B + c] = v;
      }
    }
    var axis = { unitsValid: false, freqUnit: 'bin', timeUnit: 'step', df: 1, f0: 0, dt: 1, t0: 0 };
    if (Array.isArray(freqs) && freqs.length === B && freqs.every(isFinite) && monotonic(freqs) &&
        Array.isArray(times) && times.length === T && times.every(isFinite) && monotonic(times)) {
      var df = (freqs[B - 1] - freqs[0]) / (B - 1), dt = (times[T - 1] - times[0]) / (T - 1);
      axis = { unitsValid: true, freqUnit: 'Hz', freqRef: 'as supplied', df: df, f0: freqs[0], timeUnit: 's', dt: dt, t0: times[0], assumedUniform: true };
    }
    return { classification: 'IMPORTED', data: data, nBins: B, nTime: T, axis: axis, params: { source: sourceName || 'import' } };
  }

  function parseCSV(text, name) {
    if (text.length > MAX_BYTES) fail('File larger than 20 MB');
    var lines = text.split(/\r?\n/).filter(function (l) { return l.trim() && l.trim()[0] !== '#'; });
    var rows = lines.map(function (l) { return l.split(/[,;\t]/).map(function (x) { return x.trim(); }); });
    if (rows.length && rows[0].some(function (x) { return x !== '' && isNaN(Number(x)); })) rows.shift(); // header
    return fromRows(rows, null, null, name);
  }

  function parseJSON(text, name) {
    if (text.length > MAX_BYTES) fail('File larger than 20 MB');
    var o;
    try { o = JSON.parse(text); } catch (e) { fail('Invalid JSON: ' + e.message); }
    if (!o || !Array.isArray(o.data)) fail('JSON must look like {"data": [[...], ...], "freqs"?: [...], "times"?: [...]}');
    // Accept our own export format (flat data + dims) too.
    if (o.data.length && !Array.isArray(o.data[0]) && o.nBins && o.nTime) {
      if (o.data.length !== o.nBins * o.nTime) fail('Flat data length does not match nBins x nTime');
      var rows = [];
      for (var t = 0; t < o.nTime; t++) rows.push(o.data.slice(t * o.nBins, (t + 1) * o.nBins));
      var r = fromRows(rows, null, null, name);
      if (o.axis && o.axis.unitsValid) r.axis = o.axis;
      return r;
    }
    return fromRows(o.data, o.freqs, o.times, name);
  }

  function parseFile(text, name) {
    return /\.json$/i.test(name || '') || /^\s*[{\[]/.test(text) ? parseJSON(text, name) : parseCSV(text, name);
  }

  function round(x, d) { return x == null ? '' : +(+x).toFixed(d); }

  function observationJSON(obs) {
    return JSON.stringify({
      classification: obs.classification || 'SIMULATED', params: obs.params, nBins: obs.nBins, nTime: obs.nTime, axis: obs.axis,
      layout: 'row-major: data[t * nBins + bin]', data: Array.prototype.map.call(obs.data, function (v) { return +v.toPrecision(6); })
    });
  }

  function candidatesCSV(cands, obs) {
    var u = obs.axis && obs.axis.unitsValid;
    var head = ['id', 'classification', 'start_bin', 'end_bin', 'start_step', 'end_step', 'drift_bins_per_step', 'score_approx_snr', 'coverage', 'mean_z', 'persistence', 'search_start_bin_at_step0', 'enters_late', 'alias_note'];
    if (u) head.push('start_freq_hz', 'end_freq_hz', 'drift_hz_per_s', 'duration_s');
    var lines = [head.join(',')];
    cands.forEach(function (c) {
      var r = [c.id, '"' + c.classification + '"', c.startBin, c.endBin, c.startStep, c.endStep, round(c.driftBinsPerStep, 5), round(c.score, 3), round(c.coverage, 3), round(c.meanZ, 3), round(c.persistence, 3), c.searchStartBin, c.entersLate ? 1 : 0, c.aliasNote ? '"' + c.aliasNote.replace(/"/g, "'") + '"' : ''];
      if (u) r.push(round(c.startFreqHz, 3), round(c.endFreqHz, 3), round(c.driftHzPerSec, 4), round(c.durationSec, 3));
      lines.push(r.join(','));
    });
    return lines.join('\n') + '\n';
  }

  function experimentCSV(summary) {
    var lines = ['amplitude_per_pixel_snr,n_trials,detection_rate,false_negative_rate,mean_abs_freq_error_bins,mean_abs_drift_error_bins_per_step'];
    summary.byAmplitude.forEach(function (r) {
      lines.push([r.amplitude, r.n, round(r.detectionRate, 4), round(r.falseNegativeRate, 4), round(r.meanAbsFreqErrorBins, 3), round(r.meanAbsDriftError, 5)].join(','));
    });
    lines.push('', 'threshold,detection_rate_all_signal_trials,noise_only_false_positive_rate');
    summary.thresholdSensitivity.forEach(function (r) { lines.push([r.threshold, round(r.detectionRate, 4), round(r.noiseFalsePositiveRate, 4)].join(',')); });
    lines.push('', '# noise-only trials: ' + summary.noiseTrials + '; ' + summary.note);
    return lines.join('\n') + '\n';
  }

  function report(obs, result) {
    var s = result.settings, ax = obs.axis || {}, p = obs.params || {};
    var L = [];
    L.push('# Deep Space observation report', '');
    L.push('Classification: ' + (obs.classification || 'SIMULATED') + (obs.classification === 'IMPORTED' ? ' (user-supplied data)' : ' (synthetic data; not a real sky observation)'));
    L.push('Dimensions: ' + obs.nBins + ' channels x ' + obs.nTime + ' time steps');
    if (p.scenario) L.push('Generator: scenario ' + p.scenario + ', mode ' + p.mode + ', seed ' + p.seed);
    L.push('Units: ' + (ax.unitsValid ? 'frequency in Hz (' + (ax.freqRef || '') + '), channel width ' + round(ax.df, 4) + ' Hz; time step ' + round(ax.dt, 5) + ' s' : 'bin index and time-step index (no valid physical units supplied)'));
    L.push('', '## Detector settings');
    L.push('- threshold: ' + s.threshold + ' (score = sum of normalised power / sqrt(n_valid); approx. SNR only under an independent Gaussian-like noise assumption; not a probability)');
    L.push('- drift search: +-' + s.maxDrift + ' bins/step in steps of ' + round(result.driftStep, 5) + ' bins/step; min coverage ' + s.minCoverage);
    L.push('- interference mitigation: ' + (s.mitigation ? 'ON (' + result.flaggedChannels.length + ' channels masked)' : 'OFF') + '; flagged persistent channels: ' + (result.flaggedChannels.join(', ') || 'none'));
    L.push('- tracks tested: ' + result.nTracksTested + '; raw hits above threshold: ' + result.nHitsAboveThreshold);
    L.push('', '## Candidates (' + result.candidates.length + ')');
    if (!result.candidates.length) L.push('No candidates above threshold.');
    result.candidates.forEach(function (c) {
      L.push('- #' + c.id + ' ' + c.classification + ': bins ' + c.startBin + '->' + c.endBin + ', drift ' + round(c.driftBinsPerStep, 4) + ' bins/step' +
        (c.driftHzPerSec != null ? ' (' + round(c.driftHzPerSec, 3) + ' Hz/s)' : '') + ', score ' + round(c.score, 2) + ', coverage ' + Math.round(c.coverage * 100) + '%');
    });
    if (result.bursts && result.bursts.length) {
      L.push('', '## Time-localised (burst-like) candidates (32-step windows, threshold 7.5)');
      result.bursts.forEach(function (b, i) { L.push('- B' + (i + 1) + ': steps ' + b.windowStart + '-' + b.windowEnd + ', bins ' + b.startBin + '->' + b.endBin + ', score ' + round(b.score, 2)); });
    }
    L.push('', '## Limitations');
    L.push('- Linear drift only, nearest-bin tracks, no Doppler model for real telescopes.');
    L.push('- Scores assume independent noise samples; correlated or non-Gaussian noise inflates false positives.');
    L.push('- Mitigation masks persistent channels and can remove genuine slowly drifting signals.');
    L.push('- A candidate is a statistical outlier worth re-observing, not evidence of any particular origin.');
    return L.join('\n') + '\n';
  }

  var API = { parseCSV: parseCSV, parseJSON: parseJSON, parseFile: parseFile, fromRows: fromRows, observationJSON: observationJSON,
    candidatesCSV: candidatesCSV, experimentCSV: experimentCSV, report: report, MAX_DIM: MAX_DIM, MAX_BYTES: MAX_BYTES };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.DeepSpaceIO = API;
})(this);
