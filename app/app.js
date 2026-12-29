/* Deep Space — UI controller. Classic script; uses the engine globals loaded before it. */
(function () {
  'use strict';
  var DSP = window.DeepSpaceDSP, G = window.DeepSpaceGenerator, Det = window.DeepSpaceDetector,
    V = window.DeepSpaceDisplay, X = window.DeepSpaceExperiment, IO = window.DeepSpaceIO,
    Run = window.DeepSpaceRunner, SN = window.DeepSpaceSonify;
  window.DeepSpace = { DSP: DSP, Generator: G, Detector: Det, Display: V, Experiment: X, IO: IO, Runner: Run, Sonify: SN };

  var $ = function (id) { return document.getElementById(id); };
  var MAX_OPS = 3e8;

  var S = {
    obs: null, truth: null,          // truth is kept apart from obs; the detector is never given it
    result: null, resultOff: null, resultOn: null,
    disp: V.defaultDisplay(), dispVals: null, img: null,
    view: null, selectedId: null, region: null,
    showCands: true, showTruth: false,
    blind: null, exp: null, expSummary: null, effMaxDrift: null,
    job: null, wave: null, play: null, reobs: {}, lastJobMode: null
  };
  var canvas = $('waterfall'), ctx = canvas.getContext('2d');
  var M = { l: 58, r: 10, t: 8, b: 34 };

  function status(msg) { $('status').textContent = msg; }
  function fmt(x, d) { return x == null || !isFinite(x) ? '—' : (+x).toFixed(d == null ? 2 : d); }
  function num(id) { var v = $(id).value; return v === '' ? null : +v; }

  // ---------- tabs ----------
  var tabs = Array.prototype.slice.call(document.querySelectorAll('[role=tab]'));
  function showTab(id) {
    tabs.forEach(function (t) {
      var on = t.id === id; t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    });
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { showTab(t.id); });
    t.addEventListener('keydown', function (e) {
      var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (d) { var n = tabs[(i + d + tabs.length) % tabs.length]; showTab(n.id); n.focus(); }
    });
  });

  // ---------- scenario select ----------
  Object.keys(G.SCENARIOS).forEach(function (k) {
    var o = document.createElement('option'); o.value = k; o.textContent = G.SCENARIOS[k].name; $('scenario').appendChild(o);
  });
  $('scenario').value = 'D';
  function blurb() { $('scenarioBlurb').textContent = G.SCENARIOS[$('scenario').value].blurb; }
  $('scenario').addEventListener('change', blurb); blurb();

  // ---------- observation lifecycle ----------
  function genParams() {
    return {
      scenario: $('scenario').value, mode: $('mode').value, seed: num('seed') | 0, sampleRate: num('sampleRate') || 2560,
      nBins: +$('nBins').value, nTime: Math.max(16, Math.min(2048, num('nTime') | 0)), noiseLevel: num('noiseLevel') || 1,
      burstProb: num('burstProb'), amplitude: num('amplitude'), frequency: num('frequency'), driftRate: num('driftRate'),
      signalStart: num('signalStart') || 0, signalDuration: num('signalDuration')
    };
  }

  function setObservation(obs, truth, title) {
    stopAudio(); if (S.job) { S.job.cancel(); S.job = null; $('jobBar').hidden = true; }
    S.obs = obs; S.truth = truth; S.selectedId = null; S.region = null; S.reobs = {};
    S.result = S.resultOn = S.resultOff = null; // never show the previous observation's candidates on new data
    $('candList').innerHTML = ''; $('candDetail').innerHTML = ''; $('candCount').textContent = ''; $('burstList').innerHTML = ''; $('sonNote').hidden = true;
    S.view = { f0: 0, f1: obs.nBins, t0: 0, t1: obs.nTime };
    S.dispVals = V.displayValues(obs);
    $('classBadge').textContent = obs.classification;
    $('obsTitle').textContent = title;
    $('showTruth').disabled = !truth || !!S.blind;
    if (!truth || S.blind) { $('showTruth').checked = false; S.showTruth = false; }
    rebuildImage(); syncRangeInputs();
  }

  function detectorSettings(mitigation) {
    var s = { threshold: num('threshold') || 6.5, maxDrift: Math.max(0, num('maxDrift') || 0), minCoverage: num('minCoverage') || 0.5,
      occupancyThreshold: num('occupancyThreshold') || 0.3, mitigation: mitigation };
    var B = S.obs.nBins, T = S.obs.nTime;
    var K = Math.floor(s.maxDrift * (T - 1)), ops = (2 * K + 1) * (B + 2 * K) * T;
    S.effMaxDrift = null;
    while (ops > MAX_OPS && K > 1) { K = Math.floor(K * 0.8); ops = (2 * K + 1) * (B + 2 * K) * T; S.effMaxDrift = K / (T - 1); }
    if (S.effMaxDrift != null) s.maxDrift = S.effMaxDrift;
    return s;
  }

  // Drift search runs in an inline-Blob Web Worker (progress + cancel), or chunked on the main thread if
  // Workers are unavailable. Two searches: mitigation off and on.
  function runDetection(done) {
    if (!S.obs) return;
    if (S.job) S.job.cancel();
    var obs = S.obs, t0 = performance.now();
    var list = [detectorSettings(false), detectorSettings(true)];
    $('jobBar').hidden = false; $('jobProgress').value = 0; $('jobText').textContent = 'drift search 0%';
    status('Running drift search…');
    var job = Run.run(obs, list, {
      bursts: $('bursts').checked,
      onProgress: function (p) { if (S.job !== job) return; $('jobProgress').value = p; $('jobText').textContent = 'drift search ' + Math.round(p * 100) + '% (' + job.mode + ' thread)'; },
      onFallback: function (why) { status('Web Worker unavailable (' + why + '); continuing on the main thread in small chunks…'); },
      onError: function (e) { if (S.job !== job) return; S.job = null; $('jobBar').hidden = true; status('Detector error: ' + e.message); },
      onDone: function (res, mode) {
        if (S.job !== job || S.obs !== obs) return;
        S.job = null; $('jobBar').hidden = true; S.lastJobMode = mode;
        S.resultOff = res[0]; S.resultOn = res[1];
        S.result = $('mitigation').checked ? S.resultOn : S.resultOff;
        var ms = Math.round(performance.now() - t0);
        if (S.result.candidates.length && !S.blind) S.selectedId = S.result.candidates[0].id; else S.selectedId = null;
        renderCandidates(); draw();
        status(S.result.candidates.length + ' candidate(s) · ' + S.result.nTracksTested.toLocaleString() + ' tracks searched ×2 (mitigation off/on) in ' + ms + ' ms (' + mode + ' thread)' +
          (S.effMaxDrift != null ? ' · drift range limited to ±' + fmt(S.effMaxDrift, 3) + ' bins/step for this matrix size' : ''));
        if (done) done();
      }
    });
    S.job = job;
  }
  $('jobCancel').addEventListener('click', function () {
    if (!S.job) return;
    S.job.cancel(); S.job = null; $('jobBar').hidden = true;
    status('Drift search cancelled. Previous results (if any) are kept; press "Run detector" to search again.');
  });

  function generateAndDetect() {
    var p = genParams();
    status('Synthesising ' + (p.mode === 'stft' ? 'waveform + STFT' : 'spectrogram') + '…');
    setTimeout(function () {
      try {
        S.blind = null; $('blindLive').hidden = true; $('blindResult').innerHTML = '';
        var g = G.generate(p);
        S.wave = g.waveform || null;
        setObservation(g.observation, g.truth, G.SCENARIOS[p.scenario].name + ' · seed ' + p.seed + ' · ' + (p.mode === 'stft' ? 'Mode 1 waveform→STFT' : 'Mode 2 direct synthesis') + ' · ' + p.nBins + '×' + p.nTime);
        runDetection();
      } catch (e) { status('Error: ' + e.message); }
    }, 20);
  }

  // ---------- rendering ----------
  function rebuildImage() {
    if (!S.obs) return;
    var B = S.obs.nBins, T = S.obs.nTime;
    var rgba = V.renderRGBA(S.dispVals.values, S.disp);
    var off = S.img || document.createElement('canvas');
    off.width = B; off.height = T;
    off.getContext('2d').putImageData(new ImageData(rgba, B, T), 0, 0);
    S.img = off;
    // legend
    var lg = $('legend'), lc = lg.getContext('2d'), lv = new Float32Array(256);
    for (var i = 0; i < 256; i++) lv[i] = S.disp.minDb + (S.disp.maxDb - S.disp.minDb) * i / 255;
    var lr = V.renderRGBA(lv, S.disp), id = lc.createImageData(256, 10);
    for (var y = 0; y < 10; y++) id.data.set(lr, y * 256 * 4);
    lc.putImageData(id, 0, 0);
    var tk = '';
    for (i = 0; i <= 4; i++) tk += '<span>' + (+(S.disp.minDb + (S.disp.maxDb - S.disp.minDb) * i / 4).toFixed(1)) + '</span>';
    $('legendTicks').innerHTML = tk;
    $('legendUnit').textContent = S.dispVals.unit;
    draw();
  }

  function plotRect() {
    var w = canvas.width / dpr(), h = canvas.height / dpr();
    return { x: M.l, y: M.t, w: Math.max(10, w - M.l - M.r), h: Math.max(10, h - M.t - M.b), W: w, H: h };
  }
  function dpr() { return window.devicePixelRatio || 1; }
  function resize() {
    var r = $('canvasWrap').getBoundingClientRect(), d = dpr();
    canvas.width = Math.max(50, Math.round(r.width * d)); canvas.height = Math.max(50, Math.round(r.height * d));
    draw();
  }
  function toPx(bin, t, P) {
    var v = S.view;
    return [P.x + (bin - v.f0) / (v.f1 - v.f0) * P.w, P.y + (t - v.t0) / (v.t1 - v.t0) * P.h];
  }
  function fromPx(x, y, P) {
    var v = S.view;
    return [v.f0 + (x - P.x) / P.w * (v.f1 - v.f0), v.t0 + (y - P.y) / P.h * (v.t1 - v.t0)];
  }
  function niceStep(span, n) {
    var raw = span / n, p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
    return p * (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10);
  }

  function trackPoints(c, driftStep) {
    var pts = [], B = S.obs.nBins, T = S.obs.nTime;
    for (var t = 0; t < T; t++) {
      var b = c.s0 + c.driftIndex * t * driftStep;
      if (b >= -0.5 && b < B - 0.5) pts.push([b + 0.5, t + 0.5]);
    }
    return pts;
  }

  function draw() {
    var d = dpr();
    ctx.setTransform(d, 0, 0, d, 0, 0);
    var P = plotRect();
    ctx.fillStyle = '#020409'; ctx.fillRect(0, 0, P.W, P.H);
    if (!S.obs || !S.img) return;
    var v = S.view, ax = S.obs.axis;
    ctx.save();
    ctx.beginPath(); ctx.rect(P.x, P.y, P.w, P.h); ctx.clip();
    ctx.imageSmoothingEnabled = false;
    // draw the visible sub-rectangle of the matrix, scaled to the plot
    var a = toPx(0, 0, P), b = toPx(S.obs.nBins, S.obs.nTime, P);
    ctx.drawImage(S.img, a[0], a[1], b[0] - a[0], b[1] - a[1]);

    // masked channels (mitigation)
    if (S.result && S.result.settings.mitigation) {
      ctx.fillStyle = 'rgba(255,107,107,0.22)';
      S.result.flaggedChannels.forEach(function (c) { var p0 = toPx(c, 0, P), p1 = toPx(c + 1, 0, P); ctx.fillRect(p0[0], P.y, Math.max(1, p1[0] - p0[0]), P.h); });
    }
    // grid
    var fs = niceStep(v.f1 - v.f0, 8), ts = niceStep(v.t1 - v.t0, 6);
    if (S.disp.grid) {
      ctx.strokeStyle = 'rgba(52,214,232,0.12)'; ctx.lineWidth = 1; ctx.beginPath();
      for (var f = Math.ceil(v.f0 / fs) * fs; f <= v.f1; f += fs) { var x = toPx(f, 0, P)[0]; ctx.moveTo(x, P.y); ctx.lineTo(x, P.y + P.h); }
      for (var t = Math.ceil(v.t0 / ts) * ts; t <= v.t1; t += ts) { var y = toPx(0, t, P)[1]; ctx.moveTo(P.x, y); ctx.lineTo(P.x + P.w, y); }
      ctx.stroke();
    }
    // truth overlay
    if (S.showTruth && S.truth) {
      ctx.setLineDash([2, 5]); ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 1.5;
      S.truth.signals.forEach(function (sg) {
        ctx.beginPath(); var first = true;
        for (var t = sg.startStep; t <= sg.endStep; t++) {
          var bb = G.binAt(sg, t); if (bb < 0 || bb >= S.obs.nBins) { first = true; continue; }
          var p = toPx(bb + 0.5, t + 0.5, P); if (first) ctx.moveTo(p[0] - 8, p[1]); else ctx.lineTo(p[0] - 8, p[1]); first = false;
        }
        ctx.stroke();
      });
      ctx.setLineDash([]);
    }
    // candidates: draw bracket lines either side of the track so the data stays visible
    if (S.showCands && S.result) {
      var ds = S.result.driftStep;
      S.result.candidates.forEach(function (c) {
        var sel = c.id === S.selectedId, pts = trackPoints(c, ds), off = sel ? 7 : 5;
        ctx.strokeStyle = sel ? '#f2b544' : (/interference/.test(c.classification) ? 'rgba(255,107,107,0.8)' : 'rgba(52,214,232,0.85)');
        ctx.lineWidth = sel ? 2 : 1.2;
        [-off, off].forEach(function (o) {
          ctx.beginPath();
          pts.forEach(function (q, i) { var p = toPx(q[0], q[1], P); if (i) ctx.lineTo(p[0] + o, p[1]); else ctx.moveTo(p[0] + o, p[1]); });
          ctx.stroke();
        });
        if (pts.length) {
          var p0 = toPx(pts[0][0], pts[0][1], P);
          ctx.fillStyle = ctx.strokeStyle; ctx.font = '11px ' + getComputedStyle(document.body).getPropertyValue('--mono');
          ctx.fillText('#' + c.id, p0[0] + off + 3, p0[1] + 12);
        }
      });
    }
    // time-localised (burst-like) candidates: dashed gold box around the window segment
    if (S.showCands && S.result && S.result.bursts) {
      ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(242,181,68,0.9)'; ctx.lineWidth = 1;
      S.result.bursts.forEach(function (bc) {
        var lo = Math.min(bc.startBin, bc.endBin) - 2, hi = Math.max(bc.startBin, bc.endBin) + 3;
        var p0 = toPx(lo, bc.windowStart, P), p1 = toPx(hi, bc.windowEnd + 1, P);
        ctx.strokeRect(p0[0], p0[1], p1[0] - p0[0], p1[1] - p0[1]);
      });
      ctx.setLineDash([]);
    }
    // blind marks
    if (S.blind) {
      ctx.strokeStyle = '#f2b544'; ctx.lineWidth = 1.5;
      S.blind.marks.forEach(function (m) { var p = toPx(m.bin + 0.5, m.t + 0.5, P); ctx.beginPath(); ctx.arc(p[0], p[1], 7, 0, 7); ctx.moveTo(p[0] - 11, p[1]); ctx.lineTo(p[0] + 11, p[1]); ctx.stroke(); });
    }
    // selected region
    if (S.region) {
      var r0 = toPx(S.region.f0, S.region.t0, P), r1 = toPx(S.region.f1, S.region.t1, P);
      ctx.setLineDash([4, 3]); ctx.strokeStyle = '#34d6e8'; ctx.strokeRect(r0[0], r0[1], r1[0] - r0[0], r1[1] - r0[1]); ctx.setLineDash([]);
    }
    // sonification playhead (row currently heard)
    if (S.play && S.play.row != null) {
      var py = toPx(0, S.play.row, P)[1];
      ctx.strokeStyle = '#f2b544'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(P.x, py); ctx.lineTo(P.x + P.w, py); ctx.stroke();
    }
    ctx.restore();
    // axes & ticks
    ctx.strokeStyle = '#2a3a50'; ctx.strokeRect(P.x + 0.5, P.y + 0.5, P.w, P.h);
    ctx.fillStyle = '#9aa7b8'; ctx.font = '11px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.beginPath(); ctx.strokeStyle = '#5a6a80';
    for (f = Math.ceil(v.f0 / fs) * fs; f <= v.f1; f += fs) {
      x = toPx(f, 0, P)[0]; ctx.moveTo(x, P.y + P.h); ctx.lineTo(x, P.y + P.h + 4);
      ctx.fillText(ax.unitsValid ? fmtHz(ax.f0 + f * ax.df) : String(Math.round(f)), Math.round(x), Math.round(P.y + P.h + 14));
    }
    ctx.textAlign = 'right';
    for (t = Math.ceil(v.t0 / ts) * ts; t <= v.t1; t += ts) {
      y = toPx(0, t, P)[1]; ctx.moveTo(P.x - 4, y); ctx.lineTo(P.x, y);
      ctx.fillText(ax.unitsValid ? fmt(ax.t0 + t * ax.dt, ax.dt * ts < 1 ? 1 : 0) : String(Math.round(t)), Math.round(P.x - 6), Math.round(y + 3));
    }
    ctx.stroke();
    ctx.textAlign = 'center'; ctx.fillStyle = '#34d6e8';
    ctx.fillText(ax.unitsValid ? 'frequency (Hz, ' + (ax.freqRef || '') + ')' : 'frequency channel (bin index; no physical units)', P.x + P.w / 2, P.y + P.h + 28);
    ctx.save(); ctx.translate(12, P.y + P.h / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillText(ax.unitsValid ? 'time (s) ↓' : 'time step ↓', 0, 0); ctx.restore();
  }
  function fmtHz(h) { return Math.abs(h) >= 1000 ? (h / 1000).toFixed(2) + 'k' : Math.round(h).toString(); }

  // ---------- interaction ----------
  var drag = null;
  canvas.addEventListener('mousedown', function (e) {
    if (!S.obs) return;
    drag = { x: e.offsetX, y: e.offsetY, view: Object.assign({}, S.view), shift: e.shiftKey, moved: false };
  });
  window.addEventListener('mouseup', function (e) {
    if (!drag) return;
    var P = plotRect(), d = drag; drag = null;
    if (!d.moved && e.target === canvas) clickAt(e.offsetX, e.offsetY, P);
    else if (d.shift && S.region) describeRegion();
  });
  canvas.addEventListener('mousemove', function (e) {
    if (!S.obs) return;
    var P = plotRect();
    if (drag) {
      var dx = e.offsetX - drag.x, dy = e.offsetY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.moved && drag.shift) {
        var a = fromPx(drag.x, drag.y, P), b = fromPx(e.offsetX, e.offsetY, P);
        S.region = { f0: Math.min(a[0], b[0]), f1: Math.max(a[0], b[0]), t0: Math.min(a[1], b[1]), t1: Math.max(a[1], b[1]) };
        draw();
      } else if (drag.moved) {
        var v = drag.view, fw = v.f1 - v.f0, tw = v.t1 - v.t0;
        setView(v.f0 - dx / P.w * fw, v.t0 - dy / P.h * tw, fw, tw);
      }
    }
    readout(e.offsetX, e.offsetY, P);
  });
  canvas.addEventListener('mouseleave', function () { $('readout').textContent = 'cursor: —'; });
  canvas.addEventListener('wheel', function (e) {
    if (!S.obs) return;
    e.preventDefault();
    var P = plotRect(), c = fromPx(e.offsetX, e.offsetY, P), k = e.deltaY > 0 ? 1.2 : 1 / 1.2;
    zoomAt(c[0], c[1], k);
  }, { passive: false });
  canvas.addEventListener('keydown', function (e) {
    if (!S.obs) return;
    var v = S.view, fw = v.f1 - v.f0, tw = v.t1 - v.t0, h = true;
    if (e.key === 'ArrowLeft') setView(v.f0 - fw * 0.1, v.t0, fw, tw);
    else if (e.key === 'ArrowRight') setView(v.f0 + fw * 0.1, v.t0, fw, tw);
    else if (e.key === 'ArrowUp') setView(v.f0, v.t0 - tw * 0.1, fw, tw);
    else if (e.key === 'ArrowDown') setView(v.f0, v.t0 + tw * 0.1, fw, tw);
    else if (e.key === '+' || e.key === '=') zoomAt(v.f0 + fw / 2, v.t0 + tw / 2, 1 / 1.25);
    else if (e.key === '-') zoomAt(v.f0 + fw / 2, v.t0 + tw / 2, 1.25);
    else if (e.key === '0') resetView();
    else if ((e.key === 'n' || e.key === 'p') && S.result && S.result.candidates.length) {
      var cs = S.result.candidates, i = cs.findIndex(function (c) { return c.id === S.selectedId; });
      i = (i + (e.key === 'n' ? 1 : cs.length - 1)) % cs.length; selectCandidate(cs[i].id);
    } else h = false;
    if (h) e.preventDefault();
  });

  function zoomAt(fc, tc, k) {
    var v = S.view, fw = Math.max(4, Math.min(S.obs.nBins, (v.f1 - v.f0) * k)), tw = Math.max(4, Math.min(S.obs.nTime, (v.t1 - v.t0) * k));
    setView(fc - (fc - v.f0) * fw / (v.f1 - v.f0), tc - (tc - v.t0) * tw / (v.t1 - v.t0), fw, tw);
  }
  function setView(f0, t0, fw, tw) {
    var B = S.obs.nBins, T = S.obs.nTime;
    fw = Math.min(B, fw); tw = Math.min(T, tw);
    f0 = Math.max(0, Math.min(B - fw, f0)); t0 = Math.max(0, Math.min(T - tw, t0));
    S.view = { f0: f0, f1: f0 + fw, t0: t0, t1: t0 + tw };
    syncRangeInputs(); draw();
  }
  function resetView() { if (S.obs) { S.region = null; setView(0, 0, S.obs.nBins, S.obs.nTime); } }
  function syncRangeInputs() {
    var v = S.view; if (!v) return;
    $('vf0').value = Math.round(v.f0); $('vf1').value = Math.round(v.f1); $('vt0').value = Math.round(v.t0); $('vt1').value = Math.round(v.t1);
  }

  function readout(x, y, P) {
    var c = fromPx(x, y, P), b = Math.floor(c[0]), t = Math.floor(c[1]), ax = S.obs.axis;
    if (b < 0 || b >= S.obs.nBins || t < 0 || t >= S.obs.nTime || x < P.x || y < P.y) { $('readout').textContent = 'cursor: —'; return; }
    var i = t * S.obs.nBins + b;
    var fs = ax.unitsValid ? fmt(ax.f0 + b * ax.df, 1) + ' Hz (bin ' + b + ')' : 'bin ' + b;
    var ts = ax.unitsValid ? fmt(ax.t0 + t * ax.dt, 2) + ' s (step ' + t + ')' : 'step ' + t;
    var z = S.result ? ' · z ' + fmt(S.result.z[i], 2) : '';
    $('readout').textContent = fs + ' · ' + ts + ' · ' + fmt(S.dispVals.values[i], 2) + ' ' + S.dispVals.unit + z;
  }

  function describeRegion() {
    var r = S.region, B = S.obs.nBins, s = 0, n = 0, mx = -Infinity;
    for (var t = Math.max(0, Math.floor(r.t0)); t < Math.min(S.obs.nTime, Math.ceil(r.t1)); t++)
      for (var b = Math.max(0, Math.floor(r.f0)); b < Math.min(B, Math.ceil(r.f1)); b++) { var v = S.dispVals.values[t * B + b]; s += v; n++; if (v > mx) mx = v; }
    status('Region bins ' + Math.floor(r.f0) + '–' + Math.ceil(r.f1) + ', steps ' + Math.floor(r.t0) + '–' + Math.ceil(r.t1) + ': ' + n + ' pixels, mean ' + fmt(s / n, 2) + ', max ' + fmt(mx, 2) + ' ' + S.dispVals.unit + '. Press "Apply range" in Display after editing the range fields to zoom.');
    $('vf0').value = Math.floor(r.f0); $('vf1').value = Math.ceil(r.f1); $('vt0').value = Math.floor(r.t0); $('vt1').value = Math.ceil(r.t1);
  }

  function clickAt(x, y, P) {
    var c = fromPx(x, y, P), b = Math.floor(c[0]), t = Math.floor(c[1]);
    if (b < 0 || b >= S.obs.nBins || t < 0 || t >= S.obs.nTime) return;
    if (S.blind && !S.blind.revealed) {
      S.blind.marks.push({ bin: b, t: t }); $('blindMarks').textContent = 'Marks: ' + S.blind.marks.length + ' (click the waterfall)'; draw(); return;
    }
    if (!S.result) return;
    var best = null, bestD = 10;
    S.result.candidates.forEach(function (cd) {
      trackPoints(cd, S.result.driftStep).forEach(function (q) {
        var p = toPx(q[0], q[1], P), d = Math.hypot(p[0] - x, p[1] - y);
        if (d < bestD) { bestD = d; best = cd; }
      });
    });
    if (best) { selectCandidate(best.id); showTab('t-cand'); }
  }

  // ---------- candidates ----------
  function renderCandidates() {
    var list = $('candList'), r = S.result; list.innerHTML = '';
    $('candCount').textContent = r ? '(' + r.candidates.length + ')' : '';
    r.candidates.forEach(function (c) {
      var li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.setAttribute('aria-pressed', c.id === S.selectedId);
      b.innerHTML = '<span>#' + c.id + '</span><span>' + (c.startFreqHz != null ? fmt(c.startFreqHz, 0) + ' Hz' : 'bin ' + c.startBin) +
        ' · ' + fmt(c.driftBinsPerStep, 3) + ' b/s<br><span class="tag ' + (/interference/.test(c.classification) ? 'rfi' : '') + '">' + c.classification + '</span></span><span>' + fmt(c.score, 1) + '</span>';
      b.addEventListener('click', function () { selectCandidate(c.id); });
      li.appendChild(b); list.appendChild(li);
    });
    if (!r.candidates.length) list.innerHTML = '<li class="small dim" style="padding:8px">No candidates above threshold ' + r.settings.threshold + '.</li>';
    // mitigation comparison
    var off = S.resultOff.candidates, on = S.resultOn.candidates;
    function key(c) { return c.s0 + ':' + c.driftIndex; }
    var onKeys = {}; on.forEach(function (c) { onKeys[key(c)] = 1; });
    var removed = off.filter(function (c) { return !onKeys[key(c)]; });
    $('mitigationCompare').innerHTML = 'Mitigation OFF: ' + off.length + ' · ON: ' + on.length + ' (' + S.resultOn.flaggedChannels.length + ' channels masked)' +
      (removed.length ? '<br>Removed by mitigation: ' + removed.map(function (c) { return 'bin ' + c.startBin + ' (' + c.classification + ')'; }).join('; ') : '') +
      '<br>Showing: mitigation ' + (r.settings.mitigation ? 'ON' : 'OFF');
    $('detStats').innerHTML = 'Tracks tested: ' + r.nTracksTested.toLocaleString() + '<br>Raw hits ≥ threshold: ' + r.nHitsAboveThreshold +
      '<br>Drift grid step: ' + fmt(r.driftStep, 5) + ' bins/step<br>Null calibration: mean ' + fmt(r.norm.calib.mean, 3) + ', sd ' + fmt(r.norm.calib.sd, 3);
    var bl = r.bursts || [];
    $('burstList').innerHTML = bl.length ? '<p class="dim">Time-localised (burst-like) candidates not explained by the list above (dashed gold boxes):</p>' +
      bl.map(function (b, i) { return 'B' + (i + 1) + ' · steps ' + b.windowStart + '–' + b.windowEnd + ' · bin ' + b.startBin + '→' + b.endBin + ' · drift ' + fmt(b.driftBinsPerStep, 3) + ' · score ' + fmt(b.score, 1); }).join('<br>') : '';
    renderDetail();
  }

  function selectCandidate(id) { S.selectedId = id; renderCandidates(); draw(); }

  function renderDetail() {
    var el = $('candDetail'), c = S.result && S.result.candidates.find(function (x) { return x.id === S.selectedId; });
    var pc = $('profile'), g = pc.getContext('2d');
    g.clearRect(0, 0, pc.width, pc.height);
    if (!c) { el.innerHTML = '<p class="small dim">Select a candidate in the list or click a track on the waterfall.</p>'; return; }
    var u = S.obs.axis.unitsValid;
    var rows = [
      ['Start', (u ? fmt(c.startFreqHz, 1) + ' Hz · ' : '') + 'bin ' + c.startBin + ' @ step ' + c.startStep + ' (first in-band step)'],
      ['Search index', 'bin ' + c.searchStartBin + ' @ step 0 (extrapolated)' + (c.entersLate ? ' · enters the band late' : '')],
      ['End', (u ? fmt(c.endFreqHz, 1) + ' Hz · ' : '') + 'bin ' + c.endBin + ' @ step ' + c.endStep],
      ['Drift', fmt(c.driftBinsPerStep, 4) + ' bins/step' + (u ? ' · ' + fmt(c.driftHzPerSec, 3) + ' Hz/s' : '')],
      ['Duration', (u ? fmt(c.durationSec, 2) + ' s · ' : '') + c.nValid + ' steps'],
      ['Score', fmt(c.score, 2) + ' (≈ integrated SNR; not a probability)'],
      ['Mean z on track', fmt(c.meanZ, 2) + ' σ per pixel (relative strength)'],
      ['Coverage', Math.round(c.coverage * 100) + '%'],
      ['Persistence', Math.round(c.persistence * 100) + '% of samples > 2σ'],
      ['Class', c.classification]
    ];
    el.innerHTML = '<table>' + rows.map(function (r) { return '<tr><td class="dim">' + r[0] + '</td><td>' + r[1] + '</td></tr>'; }).join('') + '</table>' +
      (c.aliasNote ? '<p class="small alias">Aliased continuation: ' + c.aliasNote + '</p>' : '') + '<p>' + Det.plainEnglish(c, u) + '</p>' + reobsHTML(c);
    var rb = $('reobsBtn'); if (rb) rb.addEventListener('click', function () { reobserveCandidate(c); });
    // profile chart
    var prof = Det.trackProfile(S.result, S.obs, c), W = pc.width, H = pc.height, all = prof.on.concat(prof.off).filter(function (v) { return v != null; });
    var lo = Math.min(-2, Math.min.apply(null, all)), hi = Math.max(4, Math.max.apply(null, all));
    function line(arr, col) {
      g.strokeStyle = col; g.lineWidth = 1; g.beginPath(); var st = false;
      arr.forEach(function (v, i) { if (v == null) { st = false; return; } var x = 26 + i / (arr.length - 1) * (W - 30), y = H - 14 - (v - lo) / (hi - lo) * (H - 22); if (st) g.lineTo(x, y); else g.moveTo(x, y); st = true; });
      g.stroke();
    }
    g.strokeStyle = '#1b2636'; g.beginPath(); var y0 = H - 14 - (0 - lo) / (hi - lo) * (H - 22); g.moveTo(26, y0); g.lineTo(W, y0); g.stroke();
    line(prof.off, '#34d6e8'); line(prof.on, '#f2b544');
    g.fillStyle = '#7a8798'; g.font = '10px monospace'; g.fillText(fmt(hi, 0) + 'σ', 2, 12); g.fillText(fmt(lo, 0) + 'σ', 2, H - 14); g.fillText('time step →', W - 70, H - 2);
  }

  // ---------- display controls (separate state; never touches detector settings) ----------
  ['palette', 'brightness', 'contrast', 'minDb', 'maxDb'].forEach(function (id) {
    $(id).addEventListener('input', function () {
      S.disp[id] = id === 'palette' ? $(id).value : +$(id).value;
      if (S.obs) rebuildImage();
    });
  });
  $('grid').addEventListener('change', function () { S.disp.grid = $('grid').checked; draw(); });
  $('showCands').addEventListener('change', function () { S.showCands = $('showCands').checked; draw(); });
  $('showTruth').addEventListener('change', function () { S.showTruth = $('showTruth').checked; draw(); });
  $('applyRange').addEventListener('click', function () {
    if (!S.obs) return;
    var f0 = num('vf0') || 0, f1 = num('vf1') || S.obs.nBins, t0 = num('vt0') || 0, t1 = num('vt1') || S.obs.nTime;
    if (f1 - f0 < 2 || t1 - t0 < 2) { status('Range too small'); return; }
    setView(f0, t0, f1 - f0, t1 - t0);
  });
  $('resetView').addEventListener('click', resetView);
  $('generate').addEventListener('click', generateAndDetect);
  $('runDetect').addEventListener('click', function () { runDetection(); });
  $('mitigation').addEventListener('change', function () {
    if (!S.resultOn) return;
    S.result = $('mitigation').checked ? S.resultOn : S.resultOff;
    if (!S.result.candidates.some(function (c) { return c.id === S.selectedId; })) S.selectedId = S.result.candidates[0] ? S.result.candidates[0].id : null;
    renderCandidates(); draw();
  });

  // ---------- blind discovery ----------
  $('blindStart').addEventListener('click', function () {
    var seed = num('blindSeed') | 0, rng = DSP.makeRng(seed ^ 0x5bd1e995);
    var sc = 'ABCDEF'[Math.floor(rng.next() * 6)];
    var g = G.generate({ scenario: sc, seed: seed, mode: 'stft' });
    S.blind = { seed: seed, marks: [], revealed: false };
    S.wave = g.waveform || null;
    setObservation(g.observation, g.truth, 'BLIND OBSERVATION · seed ' + seed + ' · scenario hidden');
    S.result = null; S.resultOn = S.resultOff = null; S.selectedId = null;
    $('candList').innerHTML = '<li class="small dim" style="padding:8px">Run the detector (Detector tab) when ready.</li>';
    $('candDetail').innerHTML = ''; $('mitigationCompare').innerHTML = ''; $('candCount').textContent = '';
    $('blindLive').hidden = false; $('blindResult').innerHTML = ''; $('blindMarks').textContent = 'Marks: 0 (click the waterfall)';
    Array.prototype.forEach.call(document.querySelectorAll('input[name=verdict]'), function (r) { r.checked = false; });
    draw();
    status('Blind observation loaded. Inspect, run the detector, click to mark, then declare a verdict.');
  });
  $('blindClear').addEventListener('click', function () { if (S.blind) { S.blind.marks = []; $('blindMarks').textContent = 'Marks: 0'; draw(); } });
  $('blindReveal').addEventListener('click', function () {
    if (!S.blind) return;
    var verdictEl = document.querySelector('input[name=verdict]:checked');
    if (!verdictEl) { $('blindResult').innerHTML = '<p class="bad">Choose a verdict first.</p>'; return; }
    function finish() {
      S.blind.revealed = true; S.showTruth = true; $('showTruth').checked = true; $('showTruth').disabled = false;
      var truth = S.truth, cmp = X.compare(S.result.candidates, truth, S.result.driftStep);
      var present = truth.signals.length > 0, said = verdictEl.value === 'present';
      var markHits = S.blind.marks.filter(function (m) {
        return truth.signals.some(function (sg) { return m.t >= sg.startStep - 2 && m.t <= sg.endStep + 2 && Math.abs(G.binAt(sg, m.t) - m.bin) <= 4; });
      }).length;
      var h = '<p>Scenario: <strong>' + G.SCENARIOS[truth.scenario].name + '</strong>. Your verdict "' + verdictEl.value + '" is ' +
        (said === present ? '<span class="ok">correct</span>' : '<span class="bad">incorrect</span>') + '.</p>';
      h += '<table class="tbl"><tr><th>injected</th><th>bin/drift</th><th>SNR</th><th>detected</th><th>Δbin</th><th>Δdrift</th></tr>';
      cmp.rows.forEach(function (r) {
        h += '<tr><td>' + r.kind + '</td><td>' + r.injectedBin + ' / ' + fmt(r.injectedDrift, 3) + '</td><td>' + r.snr + '</td><td>' +
          (r.detected ? '<span class="ok">#' + r.candidateId + '</span>' : '<span class="bad">missed</span>') + '</td><td>' + fmt(r.freqErrorBins, 1) + '</td><td>' + fmt(r.driftErrorBinsPerStep, 4) + '</td></tr>';
      });
      h += '</table><p class="mono">Detector misses: ' + cmp.misses + ' · false positives: ' + cmp.falsePositives.length +
        (cmp.falsePositives.length ? ' (#' + cmp.falsePositives.map(function (c) { return c.id; }).join(', #') + ')' : '') +
        '<br>Your marks: ' + S.blind.marks.length + ', on an injected track: ' + markHits + ', off-track: ' + (S.blind.marks.length - markHits) + '</p>';
      $('blindResult').innerHTML = h; draw();
      status('Truth revealed: dashed white lines show injected tracks.');
    }
    if (!S.result) runDetection(finish); else finish();
  });

  // ---------- experiment ----------
  $('expRun').addEventListener('click', function () {
    var amps = $('expAmps').value.split(',').map(Number).filter(function (x) { return isFinite(x) && x >= 0; });
    var size = +$('expSize').value, exp;
    try {
      exp = X.createExperiment({ amplitudes: amps, trialsPerAmp: Math.max(1, num('expTrials') | 0), noiseTrials: Math.max(0, num('expNoise') | 0),
        threshold: num('expThreshold') || 6.5, seed: num('expSeed') | 0, nBins: size, nTime: size });
    } catch (e) { status('Experiment error: ' + e.message); return; }
    S.exp = exp; $('expRun').disabled = true; $('expStop').disabled = false; $('expCSV').disabled = $('expJSON').disabled = true;
    var t0 = performance.now();
    (function tick() {
      if (S.exp !== exp) return;
      var done = exp.step(size > 128 ? 1 : 4);
      $('expProgress').value = exp.progress();
      status('Experiment: ' + Math.round(exp.progress() * exp.total) + ' / ' + exp.total + ' trials');
      if (done) {
        S.expSummary = exp.summary(); S.exp = null; renderExperiment();
        $('expRun').disabled = false; $('expStop').disabled = true; $('expCSV').disabled = $('expJSON').disabled = false;
        status('Experiment finished: ' + exp.total + ' trials in ' + ((performance.now() - t0) / 1000).toFixed(1) + ' s');
      } else setTimeout(tick, 0);
    })();
  });
  $('expStop').addEventListener('click', function () {
    var e = S.exp; S.exp = null; $('expRun').disabled = false; $('expStop').disabled = true;
    if (e && e.progress() > 0) { S.expSummary = e.summary(); renderExperiment(); $('expCSV').disabled = $('expJSON').disabled = false; }
    status('Experiment stopped (partial results shown).');
  });

  function renderExperiment() {
    var s = S.expSummary, c = $('expChart'), g = c.getContext('2d'), W = c.width, H = c.height, P = { x: 34, y: 10, w: W - 44, h: H - 40 };
    g.clearRect(0, 0, W, H);
    g.strokeStyle = '#1b2636'; g.fillStyle = '#7a8798'; g.font = '10px monospace';
    for (var k = 0; k <= 4; k++) { var y = P.y + P.h * (1 - k / 4); g.beginPath(); g.moveTo(P.x, y); g.lineTo(P.x + P.w, y); g.stroke(); g.fillText((k * 25) + '%', 2, y + 3); }
    var amps = s.byAmplitude.filter(function (r) { return r.n; }), maxA = Math.max.apply(null, amps.map(function (r) { return r.amplitude; }).concat([1e-9]));
    function px(a) { return P.x + a / maxA * P.w; }
    g.strokeStyle = '#f2b544'; g.fillStyle = '#f2b544'; g.beginPath();
    amps.forEach(function (r, i) { var x = px(r.amplitude), y = P.y + P.h * (1 - r.detectionRate); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.stroke();
    amps.forEach(function (r) {
      var x = px(r.amplitude), p = r.detectionRate, se = Math.sqrt(p * (1 - p) / r.n), y = P.y + P.h * (1 - p);
      g.beginPath(); g.arc(x, y, 3, 0, 7); g.fill();
      g.strokeStyle = 'rgba(242,181,68,.5)'; g.beginPath(); g.moveTo(x, P.y + P.h * (1 - Math.min(1, p + se))); g.lineTo(x, P.y + P.h * (1 - Math.max(0, p - se))); g.stroke(); g.strokeStyle = '#f2b544';
      g.fillStyle = '#7a8798'; g.fillText(String(r.amplitude), x - 8, P.y + P.h + 14); g.fillStyle = '#f2b544';
    });
    if (s.falsePositiveRate != null) { var fy = P.y + P.h * (1 - s.falsePositiveRate); g.strokeStyle = '#34d6e8'; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(P.x, fy); g.lineTo(P.x + P.w, fy); g.stroke(); g.setLineDash([]); }
    g.fillStyle = '#7a8798'; g.fillText('per-pixel SNR (amplitude) →  gold: detection rate ±1 s.e. · cyan: noise-only FP rate', 2, H - 4);
    var h = '<table class="tbl"><tr><th>SNR</th><th>n</th><th>det.</th><th>FN</th><th>|Δbin|</th><th>|Δdrift|</th></tr>';
    s.byAmplitude.forEach(function (r) { h += '<tr><td>' + r.amplitude + '</td><td>' + r.n + '</td><td>' + fmt(r.detectionRate, 2) + '</td><td>' + fmt(r.falseNegativeRate, 2) + '</td><td>' + fmt(r.meanAbsFreqErrorBins, 2) + '</td><td>' + fmt(r.meanAbsDriftError, 4) + '</td></tr>'; });
    h += '</table><p>Noise-only trials: ' + s.noiseTrials + ' · FP rate (obs. with ≥1 FP): ' + fmt(s.falsePositiveRate, 3) + ' · extra FPs per signal obs.: ' + fmt(s.falsePositivesPerSignalObservation, 3) + '</p>';
    h += '<table class="tbl"><tr><th>threshold</th><th>detection</th><th>noise FP rate</th></tr>';
    s.thresholdSensitivity.forEach(function (r) { h += '<tr><td>' + r.threshold + '</td><td>' + fmt(r.detectionRate, 3) + '</td><td>' + fmt(r.noiseFalsePositiveRate, 3) + '</td></tr>'; });
    h += '</table><p class="dim">' + s.note + '</p>';
    $('expTable').innerHTML = h;
    renderROC();
  }

  // ---------- import / export ----------
  function download(name, content, type) {
    var blob = content instanceof Blob ? content : new Blob([content], { type: type || 'text/plain' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  function baseName() { var p = S.obs && S.obs.params || {}; return 'deep-space-' + (p.scenario ? p.scenario + '-seed' + p.seed : 'import'); }
  $('importFile').addEventListener('change', function () {
    var f = this.files[0]; if (!f) return;
    if (f.size > IO.MAX_BYTES) { $('importMsg').innerHTML = '<span class="bad">File exceeds 20 MB.</span>'; return; }
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var obs = IO.parseFile(String(rd.result), f.name);
        S.blind = null; $('blindLive').hidden = true; S.wave = null;
        setObservation(obs, null, 'IMPORTED · ' + f.name + ' · ' + obs.nBins + '×' + obs.nTime);
        $('importMsg').innerHTML = '<span class="ok">Imported ' + obs.nTime + ' time steps × ' + obs.nBins + ' channels. Units: ' + (obs.axis.unitsValid ? 'Hz / s from file' : 'bin & step indices (none supplied)') + '.</span>';
        runDetection();
      } catch (e) { $('importMsg').innerHTML = '<span class="bad">Import rejected: ' + e.message + '</span>'; }
    };
    rd.readAsText(f);
  });
  $('exObs').addEventListener('click', function () { if (S.obs) download(baseName() + '.json', IO.observationJSON(S.obs), 'application/json'); });
  $('exCands').addEventListener('click', function () { if (S.result) download(baseName() + '-candidates.csv', IO.candidatesCSV(S.result.candidates, S.obs), 'text/csv'); });
  $('exReport').addEventListener('click', function () { if (S.result) download(baseName() + '-report.md', IO.report(S.obs, S.result), 'text/markdown'); });
  $('exPNG').addEventListener('click', function () { canvas.toBlob(function (b) { if (b) download(baseName() + '-waterfall.png', b); }, 'image/png'); });
  $('expCSV').addEventListener('click', function () { if (S.expSummary) download('deep-space-experiment.csv', IO.experimentCSV(S.expSummary), 'text/csv'); });
  $('expJSON').addEventListener('click', function () { if (S.expSummary) download('deep-space-experiment.json', JSON.stringify({ summary: S.expSummary }, null, 2), 'application/json'); });

  // ---------- re-observation test (synthetic observations only) ----------
  function reobsKey(c) { return c.s0 + ':' + c.driftIndex + ':' + (S.result.settings.mitigation ? 1 : 0); }
  function reobsHTML(c) {
    if (!S.obs.params) return '<p class="small dim">Re-observation test: only available for synthetic observations (an imported file cannot be re-observed).</p>';
    var r = S.reobs[reobsKey(c)];
    var h = '<div class="reobs"><button type="button" id="reobsBtn"' + (r === 'running' ? ' disabled' : '') + '>Re-observation test (3 new noise realisations)</button>';
    if (r === 'running') h += '<p class="small dim">Re-observing…</p>';
    else if (r) {
      var k = r.filter(function (x) { return x.persisted; }).length;
      h += '<p class="small"><strong>' + (k === r.length ? 'Persists' : k ? 'Partly persists' : 'Does not persist') + '</strong>: found again in ' + k + ' / ' + r.length +
        ' re-observations (' + r.map(function (x) { return 'noise seed ' + x.noiseSeed + ': ' + (x.persisted ? 'score ' + fmt(x.score, 1) : 'absent'); }).join('; ') + ').</p>' +
        '<p class="small dim">The generator produced fresh noise for the same hidden configuration; the detector ran blind on each. Persistence makes a candidate more credible as a real (here: injected or interference) signal; it says nothing about its origin.</p>';
    }
    return h + '</div>';
  }
  function reobserveCandidate(c) {
    if (!S.obs.params || !S.result) return;
    var key = reobsKey(c), obs = S.obs, settings = S.result.settings, base = (obs.params.seed | 0) * 31 + 7, seeds = [base + 1, base + 2, base + 3], out = [];
    S.reobs[key] = 'running'; renderDetail();
    status('Re-observation test: generating new noise realisations…');
    (function next(i) {
      if (S.obs !== obs) return;
      if (i >= seeds.length) { S.reobs[key] = out; renderDetail(); status('Re-observation test finished for candidate #' + c.id + '.'); return; }
      out.push(X.reobserve(obs.params, settings, c, [seeds[i]])[0]);
      status('Re-observation test: ' + (i + 1) + ' / ' + seeds.length);
      setTimeout(function () { next(i + 1); }, 0);
    })(0);
  }

  // ---------- sonification ----------
  var audio = { ctx: null, src: null, gain: null, raf: 0 };
  var SON_SECONDS = 10;
  function reducedMotion() { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function stopAudio() {
    if (audio.src) { try { audio.src.onended = null; audio.src.stop(); } catch (e) { /* already stopped */ } audio.src = null; }
    if (audio.raf) cancelAnimationFrame(audio.raf); audio.raf = 0;
    if (S.play) { S.play = null; draw(); }
    var lb = $('listenBtn'), sb = $('stopBtn'); if (lb) lb.disabled = false; if (sb) sb.disabled = true;
  }
  function listen() {
    if (!S.obs) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { status('Web Audio is not available in this browser.'); return; }
    stopAudio();
    // Created/resumed inside the click handler: browsers require a user gesture before audio can start.
    if (!audio.ctx) { audio.ctx = new AC(); audio.gain = audio.ctx.createGain(); audio.gain.connect(audio.ctx.destination); }
    if (audio.ctx.resume) audio.ctx.resume();
    audio.gain.gain.value = +$('volume').value;
    var rate = audio.ctx.sampleRate, out, note;
    if (S.wave && S.obs.params && S.obs.params.mode === 'stft') {
      var w = SN.waveformToAudio(S.wave.re, S.wave.sampleRate, rate, SON_SECONDS);
      out = w.samples;
      note = 'Sonification (Mode 1): real part of the simulated complex waveform, sped up ×' + fmt(w.speedUp, 2) + ', so a baseband offset f is heard at ' + fmt(w.speedUp, 2) + '·|f| Hz. Not what a radio telescope "sounds like".';
    } else {
      var sp = SN.spectrogramToAudio(S.obs.data, S.obs.nBins, S.obs.nTime, rate, SON_SECONDS, { nOsc: 48, fLo: 200, fHi: 3200 });
      out = sp.samples;
      note = 'Sonification (spectrogram): each time row drives 48 sine oscillators (200–3200 Hz, low channel = low pitch); loudness = power above the median. A mapping of the data, not what a radio telescope "sounds like".';
    }
    var buf = audio.ctx.createBuffer(1, out.length, rate);
    if (buf.copyToChannel) buf.copyToChannel(out, 0); else buf.getChannelData(0).set(out);
    var src = audio.ctx.createBufferSource(); src.buffer = buf; src.connect(audio.gain);
    var t0 = audio.ctx.currentTime + 0.05; src.start(t0); audio.src = src;
    S.play = { t0: t0, dur: SON_SECONDS, row: 0 };
    $('sonNote').textContent = note; $('sonNote').hidden = false;
    $('listenBtn').disabled = true; $('stopBtn').disabled = false;
    src.onended = function () { if (audio.src === src) stopAudio(); };
    var lastRow = -1, rm = reducedMotion();
    (function frame() {
      if (!S.play || audio.src !== src) return;
      var row = SN.rowAt(audio.ctx.currentTime - S.play.t0, S.play.dur, S.obs.nTime);
      if (rm) row = Math.floor(row / 8) * 8; // reduced motion: move in coarse steps
      if (row !== lastRow) { S.play.row = row; lastRow = row; draw(); }
      audio.raf = requestAnimationFrame(frame);
    })();
    status('Playing sonification (' + SON_SECONDS + ' s). The gold line marks the waterfall row being heard.');
  }
  $('listenBtn').addEventListener('click', listen);
  $('stopBtn').addEventListener('click', function () { stopAudio(); status('Sonification stopped.'); });
  $('volume').addEventListener('input', function () { if (audio.gain) audio.gain.gain.value = +$('volume').value; });

  // ---------- ROC / threshold analysis ----------
  function renderROC() {
    var s = S.expSummary, roc = s && s.roc, c = $('rocChart'), g = c.getContext('2d'), W = c.width, H = c.height, P = { x: 36, y: 10, w: W - 46, h: H - 46 };
    g.clearRect(0, 0, W, H);
    if (!roc || !roc.nSignal || !roc.nNoise) { $('rocTable').innerHTML = '<p class="dim">ROC needs both signal trials and noise-only trials.</p>'; return; }
    g.font = '10px monospace'; g.strokeStyle = '#1b2636'; g.fillStyle = '#7a8798';
    for (var k = 0; k <= 4; k++) {
      var y = P.y + P.h * (1 - k / 4), x = P.x + P.w * k / 4;
      g.beginPath(); g.moveTo(P.x, y); g.lineTo(P.x + P.w, y); g.moveTo(x, P.y); g.lineTo(x, P.y + P.h); g.stroke();
      g.fillText((k * 25) + '%', 2, y + 3); g.fillText((k * 25) + '%', x - 8, P.y + P.h + 12);
    }
    g.setLineDash([3, 4]); g.strokeStyle = '#2a3a50'; g.beginPath(); g.moveTo(P.x, P.y + P.h); g.lineTo(P.x + P.w, P.y); g.stroke(); g.setLineDash([]);
    function px(p) { return [P.x + p.falsePositiveRate * P.w, P.y + P.h * (1 - p.detectionRate)]; }
    var pts = roc.points.slice().sort(function (a, b) { return a.falsePositiveRate - b.falsePositiveRate || a.detectionRate - b.detectionRate; });
    g.strokeStyle = '#f2b544'; g.lineWidth = 1.5; g.beginPath();
    pts.forEach(function (p, i) { var q = px(p); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); }); g.stroke(); g.lineWidth = 1;
    var cur = roc.points.filter(function (p) { return p.threshold === roc.currentThreshold; })[0];
    if (cur) { var q = px(cur); g.fillStyle = '#34d6e8'; g.beginPath(); g.arc(q[0], q[1], 4.5, 0, 7); g.fill(); g.fillText('threshold ' + cur.threshold, Math.min(q[0] + 7, W - 80), Math.max(q[1] - 6, 18)); }
    g.fillStyle = '#7a8798'; g.fillText('false-positive rate (noise-only obs.) →', P.x, H - 18);
    g.fillText('gold: detection rate vs FP rate · cyan: current threshold', 2, H - 4);
    var show = roc.points.filter(function (p) { return Math.abs(p.threshold * 2 - Math.round(p.threshold * 2)) < 1e-9 || p.threshold === roc.currentThreshold; });
    var h = '<p>Signal trials n = ' + roc.nSignal + ' · noise-only trials n = ' + roc.nNoise + ' · partial area (covered range) ' + fmt(roc.partialArea, 3) + '</p>';
    h += '<table class="tbl"><tr><th>threshold</th><th>detection</th><th>FP rate</th><th>hits / n</th><th>FP obs / n</th></tr>';
    show.forEach(function (p) {
      h += '<tr' + (p.threshold === roc.currentThreshold ? ' class="cur"' : '') + '><td>' + p.threshold + '</td><td>' + fmt(p.detectionRate, 3) + '</td><td>' + fmt(p.falsePositiveRate, 3) +
        '</td><td>' + p.detections + ' / ' + roc.nSignal + '</td><td>' + p.falseAlarms + ' / ' + roc.nNoise + '</td></tr>';
    });
    h += '</table><p class="dim">' + roc.note + ' Rates are empirical fractions from these synthetic trials, not probabilities for real data; with n = ' + roc.nNoise + ' noise trials the smallest non-zero FP rate is ' + fmt(1 / roc.nNoise, 3) + '.</p>';
    $('rocTable').innerHTML = h;
  }

  // ---------- guided first run (4 steps; dismissal remembered for this browser session) ----------
  var TOUR = [
    { sel: '#canvasWrap', title: 'The waterfall', text: 'Frequency runs left→right, time runs downward. A steady narrowband tone is a vertical line; a drifting one is a slanted line. Wheel to zoom, drag to pan, ▶ Listen to hear a sonification.' },
    { sel: '#candList', tab: 't-cand', title: 'Candidate list', text: 'Tracks whose integrated score passes the threshold, strongest first. Scores are approximate integrated SNR — not probabilities. Select one for details and the re-observation test.' },
    { sel: '.cand-list .rfi, #mitigationCompare', tab: 't-cand', title: 'Interference badge', text: 'Red "stationary - potential interference" tags mark persistent, non-drifting tones — typical of local human-made signals. Mitigation (Detector tab) can mask them, at the risk of removing real slow drifters.' },
    { sel: '#t-blind', tab: 't-blind', title: 'Blind mode', text: 'Test yourself: a hidden scenario is drawn from a seed. Inspect, mark, declare a verdict, then reveal the truth and see what you (and the detector) missed.' }
  ];
  var tourI = 0;
  function tourShow(i) {
    tourI = i; var st = TOUR[i];
    if (st.tab) showTab(st.tab);
    var el = null;
    st.sel.split(',').some(function (q) { el = document.querySelector(q.trim()); return !!el; }); // first selector that matches wins
    el = el || $('canvasWrap');
    if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
    var r = el.getBoundingClientRect(), ring = $('tourRing'), card = $('tourCard');
    ring.style.left = (r.left - 4) + 'px'; ring.style.top = (r.top - 4) + 'px'; ring.style.width = (r.width + 8) + 'px'; ring.style.height = (r.height + 8) + 'px';
    $('tourStep').textContent = (i + 1) + ' / ' + TOUR.length; $('tourTitle').textContent = st.title; $('tourText').textContent = st.text;
    $('tourPrev').disabled = i === 0; $('tourNext').textContent = i === TOUR.length - 1 ? 'Done' : 'Next';
    var vw = window.innerWidth || 1024, vh = window.innerHeight || 768, cw = Math.min(320, vw - 16);
    var left = Math.max(8, Math.min(vw - cw - 8, r.left)), top = r.bottom + 10;
    if (top + 170 > vh) top = Math.max(8, r.top - 180);
    if (top < 8 || r.height > vh * 0.6) top = Math.max(8, Math.min(vh - 190, r.top + 12));
    card.style.left = left + 'px'; card.style.top = top + 'px'; card.style.width = cw + 'px';
    $('tourNext').focus();
  }
  function tourOpen() { $('tour').hidden = false; tourShow(0); }
  function tourClose() {
    $('tour').hidden = true;
    try { sessionStorage.setItem('deepspace.tourDismissed', '1'); } catch (e) { /* storage unavailable */ }
    $('tourBtn').focus();
  }
  $('tourBtn').addEventListener('click', tourOpen);
  $('tourPrev').addEventListener('click', function () { if (tourI > 0) tourShow(tourI - 1); });
  $('tourNext').addEventListener('click', function () { if (tourI < TOUR.length - 1) tourShow(tourI + 1); else tourClose(); });
  $('tourSkip').addEventListener('click', tourClose);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('tour').hidden) tourClose(); });
  window.addEventListener('resize', function () { if (!$('tour').hidden) tourShow(tourI); });

  // ---------- boot ----------
  window.addEventListener('resize', resize);
  if (window.ResizeObserver) new ResizeObserver(resize).observe($('canvasWrap'));
  resize();
  showTab('t-cand');
  generateAndDetect();
  var tourSeen = false;
  try { tourSeen = sessionStorage.getItem('deepspace.tourDismissed') === '1'; } catch (e) { /* storage unavailable */ }
  if (!tourSeen) setTimeout(tourOpen, 900);
})();
