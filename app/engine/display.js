/* Deep Space — display mapping (palettes, dB scaling) into an RGBA buffer.
   Display state is separate from detector settings and never writes to observation data. */
(function (root) {
  'use strict';
  var DSP = (typeof module !== 'undefined' && module.exports) ? require('./dsp.js') : root.DeepSpaceDSP;

  var PALETTES = {
    observatory: [[0, [3, 6, 14]], [0.3, [10, 32, 66]], [0.55, [0, 170, 200]], [0.8, [240, 180, 50]], [1, [255, 255, 255]]],
    grayscale: [[0, [0, 0, 0]], [1, [255, 255, 255]]],
    viridis: [[0, [68, 1, 84]], [0.25, [59, 82, 139]], [0.5, [33, 145, 140]], [0.75, [94, 201, 98]], [1, [253, 231, 37]]]
  };

  function lut(name) {
    var stops = PALETTES[name] || PALETTES.observatory, out = new Uint8ClampedArray(256 * 3);
    for (var i = 0; i < 256; i++) {
      var x = i / 255, k = 0;
      while (k < stops.length - 2 && x > stops[k + 1][0]) k++;
      var a = stops[k], b = stops[k + 1], f = (x - a[0]) / (b[0] - a[0] || 1);
      for (var c = 0; c < 3; c++) out[i * 3 + c] = a[1][c] + (b[1][c] - a[1][c]) * Math.max(0, Math.min(1, f));
    }
    return out;
  }

  function defaultDisplay() {
    return { palette: 'observatory', brightness: 0, contrast: 1, minDb: -3, maxDb: 12, grid: true };
  }

  // Display values: dB relative to median power when all data > 0; otherwise robust z (linear).
  function displayValues(obs) {
    var d = obs.data, allPos = true;
    for (var i = 0; i < d.length; i++) if (!(d[i] > 0)) { allPos = false; break; }
    var step = Math.max(1, Math.floor(d.length / 20000)), sample = [];
    for (i = 0; i < d.length; i += step) sample.push(d[i]);
    var med = DSP.median(sample), out = new Float32Array(d.length);
    if (allPos && med > 0) {
      for (i = 0; i < d.length; i++) out[i] = 10 * Math.log10(d[i] / med);
      return { values: out, unit: 'dB re median' };
    }
    var mad = DSP.median(sample.map(function (v) { return Math.abs(v - med); })) * 1.4826 || 1;
    for (i = 0; i < d.length; i++) out[i] = (d[i] - med) / mad;
    return { values: out, unit: 'robust z re median' };
  }

  function renderRGBA(values, disp) {
    var table = lut(disp.palette), out = new Uint8ClampedArray(values.length * 4);
    var lo = disp.minDb, span = (disp.maxDb - disp.minDb) || 1;
    for (var i = 0; i < values.length; i++) {
      var v = (values[i] - lo) / span;
      v = (v - 0.5) * disp.contrast + 0.5 + disp.brightness;
      var idx = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255) | 0;
      out[i * 4] = table[idx * 3]; out[i * 4 + 1] = table[idx * 3 + 1]; out[i * 4 + 2] = table[idx * 3 + 2]; out[i * 4 + 3] = 255;
    }
    return out;
  }

  var API = { PALETTES: PALETTES, lut: lut, defaultDisplay: defaultDisplay, displayValues: displayValues, renderRGBA: renderRGBA };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.DeepSpaceDisplay = API;
})(this);
