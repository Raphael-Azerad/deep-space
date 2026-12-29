/* Deep Space — detection job runner. Runs one or more drift searches off the main thread in an inline-Blob
   Web Worker built from the SAME engine source (dsp.js + detector.js), with progress and cancel. If Workers
   are unavailable or fail (some file:// setups), it falls back to a chunked main-thread loop (setTimeout
   between chunks) so the UI keeps responding. Only the observation (data + axis + params) is sent. */
(function (root) {
  'use strict';
  var node = typeof module !== 'undefined' && module.exports;
  var Det = node ? require('./detector.js') : root.DeepSpaceDetector;

  // Shared job body: used verbatim inside the worker and by the main-thread fallback.
  function jobBody(D, obs, list, bursts, chunk, progress) {
    var results = [];
    for (var i = 0; i < list.length; i++) {
      var d = D.createDetection(obs, list[i]);
      while (!d.step(chunk)) progress((i + d.progress()) / list.length);
      var r = d.result();
      r.bursts = bursts ? D.detectBursts(obs, r.settings, r.candidates) : [];
      results.push(r);
    }
    return results;
  }

  function workerSource(src) {
    return src.dsp + '\n' + src.detector + '\nvar jobBody = ' + jobBody.toString() + ';\n' +
      'self.onmessage = function (e) { var m = e.data; try {\n' +
      '  var res = jobBody(self.DeepSpaceDetector, m.obs, m.settingsList, m.bursts, m.chunk, function (p) { self.postMessage({ type: "progress", p: p }); });\n' +
      '  self.postMessage({ type: "done", results: res });\n' +
      '} catch (err) { self.postMessage({ type: "error", message: String(err && err.message || err) }); } };';
  }

  var workerBroken = false;

  function slim(obs) { return { nBins: obs.nBins, nTime: obs.nTime, data: obs.data, axis: obs.axis, params: obs.params, classification: obs.classification }; }

  // Returns { cancel(), mode: 'worker' | 'main' }. Exactly one of onDone / onError is called unless cancelled.
  function run(obs, settingsList, opts) {
    opts = opts || {};
    var onProgress = opts.onProgress || function () {}, cancelled = false, w = null, url = null;
    var chunk = Math.max(1, opts.chunk || Math.ceil(2e6 / Math.max(1, obs.nBins * obs.nTime)));
    var job = { mode: 'main', cancel: function () { cancelled = true; if (w) { w.terminate(); w = null; } if (url) URL.revokeObjectURL(url); } };

    function mainThread() {
      job.mode = 'main';
      var i = 0, results = [], d = null;
      (function tick() {
        if (cancelled) return;
        try {
          var t0 = Date.now();
          while (Date.now() - t0 < 30) {
            if (!d) d = Det.createDetection(obs, settingsList[i]);
            if (d.step(chunk)) {
              var r = d.result();
              r.bursts = opts.bursts ? Det.detectBursts(obs, r.settings, r.candidates) : [];
              results.push(r); d = null; i++;
              if (i >= settingsList.length) { onProgress(1); opts.onDone(results, 'main'); return; }
            }
          }
          onProgress((i + (d ? d.progress() : 0)) / settingsList.length);
        } catch (e) { if (opts.onError) opts.onError(e); return; }
        setTimeout(tick, 0);
      })();
    }

    var src = root.DeepSpaceSources;
    var canWorker = !opts.forceMain && !workerBroken && typeof Worker !== 'undefined' && typeof Blob !== 'undefined' &&
      typeof URL !== 'undefined' && URL.createObjectURL && src && src.dsp && src.detector;
    if (!canWorker) { setTimeout(mainThread, 0); return job; }
    try {
      url = URL.createObjectURL(new Blob([workerSource(src)], { type: 'text/javascript' }));
      w = new Worker(url);
      job.mode = 'worker';
      var fail = function (why) {
        workerBroken = true; if (w) { w.terminate(); w = null; } if (url) { URL.revokeObjectURL(url); url = null; }
        if (!cancelled) { if (opts.onFallback) opts.onFallback(why); mainThread(); }
      };
      w.onerror = function (e) { if (e && e.preventDefault) e.preventDefault(); fail(e && e.message || 'worker error'); };
      w.onmessage = function (e) {
        var m = e.data; if (cancelled) return;
        if (m.type === 'progress') onProgress(m.p);
        else if (m.type === 'done') { w.terminate(); w = null; URL.revokeObjectURL(url); url = null; onProgress(1); opts.onDone(m.results, 'worker'); }
        else if (m.type === 'error') { w.terminate(); w = null; if (opts.onError) opts.onError(new Error(m.message)); }
      };
      w.postMessage({ obs: slim(obs), settingsList: settingsList, bursts: !!opts.bursts, chunk: chunk });
    } catch (e) {
      workerBroken = true; w = null;
      if (opts.onFallback) opts.onFallback(e.message);
      setTimeout(mainThread, 0);
    }
    return job;
  }

  var API = { run: run, jobBody: jobBody, workerSource: workerSource };
  if (node) module.exports = API; else root.DeepSpaceRunner = API;
})(this);
