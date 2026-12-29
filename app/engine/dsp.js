/* Deep Space — DSP: seeded PRNG, Gaussian noise, Hann window, radix-2 FFT, STFT.
   UMD-style: works as a classic <script> (window.DeepSpaceDSP) and in Node (require). */
(function deepSpaceModule(root) {
  'use strict';

  // mulberry32: small, fast, deterministic 32-bit PRNG. Returns floats in [0, 1).
  function makeRng(seed) {
    var a = (seed >>> 0) || 0x9e3779b9;
    var spare = null;
    function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    // Box-Muller transform: two uniforms -> two independent standard normals.
    function gauss() {
      if (spare !== null) { var s = spare; spare = null; return s; }
      var u = 0, v = 0;
      while (u === 0) u = next();
      v = next();
      var r = Math.sqrt(-2 * Math.log(u));
      spare = r * Math.sin(2 * Math.PI * v);
      return r * Math.cos(2 * Math.PI * v);
    }
    return { next: next, gauss: gauss };
  }

  function hann(N) {
    var w = new Float64Array(N);
    for (var n = 0; n < N; n++) w[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N); // periodic Hann
    return w;
  }

  function isPow2(n) { return n > 0 && (n & (n - 1)) === 0; }

  // In-place iterative radix-2 Cooley-Tukey FFT on separate real/imag arrays.
  function fft(re, im) {
    var N = re.length;
    if (!isPow2(N) || im.length !== N) throw new Error('FFT length must be a power of two');
    for (var i = 1, j = 0; i < N; i++) { // bit-reversal permutation
      var bit = N >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        var tr = re[i]; re[i] = re[j]; re[j] = tr;
        var ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (var len = 2; len <= N; len <<= 1) {
      var ang = (-2 * Math.PI) / len;
      var wr = Math.cos(ang), wi = Math.sin(ang);
      var half = len >> 1;
      for (var s = 0; s < N; s += len) {
        var cr = 1, ci = 0;
        for (var k = 0; k < half; k++) {
          var a = s + k, b = a + half;
          var xr = re[b] * cr - im[b] * ci;
          var xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
          var ncr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
  }

  // STFT power spectrogram of complex samples. Output row-major [t * N + k],
  // fft-shifted so bin N/2 is 0 Hz (centre), bin 0 is -fs/2.
  function stftPower(sigRe, sigIm, N, hop, nFrames) {
    var w = hann(N);
    var out = new Float32Array(nFrames * N);
    var re = new Float64Array(N), im = new Float64Array(N);
    var half = N >> 1;
    for (var t = 0; t < nFrames; t++) {
      var off = t * hop;
      for (var n = 0; n < N; n++) {
        var idx = off + n;
        re[n] = (idx < sigRe.length ? sigRe[idx] : 0) * w[n];
        im[n] = (sigIm && idx < sigIm.length ? sigIm[idx] : 0) * w[n];
      }
      fft(re, im);
      var row = t * N;
      for (var k = 0; k < N; k++) {
        var src = (k + half) % N;
        out[row + k] = re[src] * re[src] + im[src] * im[src];
      }
    }
    return out;
  }

  function median(arr) {
    var a = Array.prototype.slice.call(arr).sort(function (x, y) { return x - y; });
    var n = a.length;
    if (!n) return 0;
    return n % 2 ? a[(n - 1) >> 1] : 0.5 * (a[n / 2 - 1] + a[n / 2]);
  }

  var API = { makeRng: makeRng, hann: hann, fft: fft, stftPower: stftPower, median: median, isPow2: isPow2 };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.DeepSpaceDSP = API;
  // Keep this module's own source so the app can build an inline-Blob Web Worker from it (file:// safe).
  if (!(typeof module !== 'undefined' && module.exports)) (root.DeepSpaceSources = root.DeepSpaceSources || {}).dsp = '(' + deepSpaceModule.toString() + ')(self);';
})(this);
