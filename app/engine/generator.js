/* Deep Space — simulated observation generator.
   Returns { observation, truth }. The truth object is separate and is never passed to the detector. */
(function (root) {
  'use strict';
  var DSP = (typeof module !== 'undefined' && module.exports) ? require('./dsp.js') : root.DeepSpaceDSP;

  var SCENARIOS = {
    A: { name: 'A · Quiet Sky', blurb: 'Noise only. A good detector should report nothing (or only rare statistical outliers).' },
    B: { name: 'B · Stationary Interference', blurb: 'A strong constant tone that does not drift: typical of local, human-made interference.' },
    C: { name: 'C · Drifting Narrowband', blurb: 'One weak narrowband tone whose frequency drifts linearly over time.' },
    D: { name: 'D · Multiple Signals', blurb: 'Several drifting tones of different strengths and drift rates, plus a stationary tone.' },
    E: { name: 'E · Intermittent Burst', blurb: 'A drifting tone that switches on and off in blocks of time.' },
    F: { name: 'F · Extremely Weak Candidate', blurb: 'Below 1x noise per pixel: hard to see, but detectable by integrating along the drift track.' }
  };

  function defaults() {
    return {
      scenario: 'D', mode: 'stft', seed: 42,
      sampleRate: 2560,     // Hz (complex baseband, simulated)
      nBins: 256,           // FFT size / frequency channels (power of two for STFT mode)
      nTime: 256,           // time steps (spectra)
      noiseLevel: 1,        // noise standard deviation (time domain) / noise power scale (direct mode)
      amplitude: null,      // per-pixel SNR (linear power units) overriding the scenario's main signal
      frequency: null,      // start bin of the main signal (overrides scenario)
      driftRate: null,      // bins per time step (overrides scenario)
      signalStart: 0,       // first time step of the main signal
      signalDuration: null, // number of time steps (null = until end)
      burstProb: 0.4,       // scenario E: probability each 16-step block is "on"
      noiseSeed: null       // re-observation: new noise realisation, same hidden signal config (null = derive from seed)
    };
  }

  function pickRandom(rng, lo, hi) { return lo + (hi - lo) * rng.next(); }

  // Build the list of injected components for a scenario. Units: bins, bins/step, steps, per-pixel SNR.
  function buildSignals(p, rng) {
    var B = p.nBins, T = p.nTime, s = [];
    function sig(kind, startBin, drift, snr, extra) {
      var o = { kind: kind, startBin: startBin, drift: drift, snr: snr, startStep: 0, endStep: T - 1, bursty: false };
      for (var k in extra) o[k] = extra[k];
      s.push(o);
      return o;
    }
    var mid = B / 2;
    switch (p.scenario) {
      case 'A': break;
      case 'B': sig('stationary', Math.round(pickRandom(rng, 0.2, 0.8) * B), 0, 12); break;
      case 'C': sig('narrowband', Math.round(pickRandom(rng, 0.25, 0.45) * B), +(pickRandom(rng, 0.1, 0.3)).toFixed(3), 1.4); break;
      case 'D':
        sig('narrowband', Math.round(0.18 * B), 0.22, 2.5);
        sig('narrowband', Math.round(0.62 * B), -0.15, 1.2);
        sig('narrowband', Math.round(0.40 * B), 0.05, 0.9, { startStep: Math.round(0.3 * T) });
        sig('stationary', Math.round(0.85 * B), 0, 8);
        break;
      case 'E': sig('burst', Math.round(pickRandom(rng, 0.3, 0.6) * B), +(pickRandom(rng, -0.2, 0.2)).toFixed(3), 3, { bursty: true }); break;
      case 'F': sig('narrowband', Math.round(pickRandom(rng, 0.3, 0.6) * B), +(pickRandom(rng, -0.12, 0.12)).toFixed(3), 0.75); break;
      default: throw new Error('Unknown scenario ' + p.scenario);
    }
    // User overrides apply to the main (first) signal.
    if (s.length) {
      var m = s[0];
      if (p.amplitude != null) m.snr = +p.amplitude;
      if (p.frequency != null) m.startBin = +p.frequency;
      if (p.driftRate != null) m.drift = +p.driftRate;
      if (p.signalStart) m.startStep = Math.max(0, Math.min(T - 1, p.signalStart | 0));
      if (p.signalDuration != null) m.endStep = Math.max(m.startStep, Math.min(T - 1, m.startStep + (p.signalDuration | 0) - 1));
    }
    // Burst on/off pattern in blocks of 16 steps, drawn from the seeded RNG.
    s.forEach(function (x) {
      if (x.bursty) {
        x.blocks = [];
        for (var b = 0; b < Math.ceil(T / 16); b++) x.blocks.push(rng.next() < p.burstProb ? 1 : 0);
        if (x.blocks.indexOf(1) < 0) x.blocks[1] = 1;
      }
    });
    return s;
  }

  function isOn(sigl, t) {
    if (t < sigl.startStep - 0.5 || t > sigl.endStep + 0.5) return false;
    if (sigl.bursty) return !!sigl.blocks[Math.min(sigl.blocks.length - 1, Math.max(0, Math.floor(t / 16)))];
    return true;
  }

  function binAt(sigl, t) { return sigl.startBin + sigl.drift * (t - sigl.startStep); }

  // Mode 1: synthesise complex time-domain samples (chirps via phase accumulation + Gaussian noise), then STFT.
  function synthWaveform(p, signals, rng) {
    var N = p.nBins, T = p.nTime, hop = N;
    if (!DSP.isPow2(N)) throw new Error('Waveform/STFT mode needs a power-of-two number of bins');
    var L = hop * (T - 1) + N;
    var re = new Float64Array(L), im = new Float64Array(L);
    var sigma = p.noiseLevel, c = sigma / Math.SQRT2;
    for (var n = 0; n < L; n++) { re[n] = c * rng.gauss(); im[n] = c * rng.gauss(); }
    var w = DSP.hann(N), sw = 0, sw2 = 0;
    for (var i = 0; i < N; i++) { sw += w[i]; sw2 += w[i] * w[i]; }
    signals.forEach(function (sg) {
      // per-pixel SNR = A^2 (sum w)^2 / (sigma^2 sum w^2)
      var A = Math.sqrt(sg.snr * sigma * sigma * sw2) / sw;
      var phase = 0;
      for (var n = 0; n < L; n++) {
        var tau = (n - N / 2) / hop; // fractional frame index whose centre is this sample
        var b = binAt(sg, tau);
        phase += (2 * Math.PI * (b - N / 2)) / N;
        if (!isOn(sg, tau)) continue;
        re[n] += A * Math.cos(phase); im[n] += A * Math.sin(phase);
      }
    });
    // Keep the real part of the complex waveform (float32) for sonification; it is not part of the observation.
    return { data: DSP.stftPower(re, im, N, hop, T), hop: hop, waveRe: L <= 4200000 ? Float32Array.from(re) : null };
  }

  // Mode 2: synthesise the power spectrogram directly. Noise power ~ exponential (chi-squared, 2 dof),
  // signal power added along the track, split linearly between the two nearest bins.
  function synthDirect(p, signals, rng) {
    var B = p.nBins, T = p.nTime, data = new Float32Array(B * T), lvl = p.noiseLevel * p.noiseLevel;
    for (var i = 0; i < data.length; i++) { var u = rng.next(); data[i] = -Math.log(1 - u) * lvl; }
    signals.forEach(function (sg) {
      for (var t = 0; t < T; t++) {
        if (!isOn(sg, t)) continue;
        var b = binAt(sg, t), b0 = Math.floor(b), fr = b - b0, pw = sg.snr * lvl;
        if (b0 >= 0 && b0 < B) data[t * B + b0] += pw * (1 - fr);
        if (b0 + 1 >= 0 && b0 + 1 < B) data[t * B + b0 + 1] += pw * fr;
      }
    });
    return { data: data, hop: B };
  }

  function generate(params) {
    var p = defaults();
    for (var k in params) if (params[k] !== undefined) p[k] = params[k];
    p.nBins = p.nBins | 0; p.nTime = p.nTime | 0;
    if (p.nBins < 16 || p.nTime < 16) throw new Error('Need at least 16 bins and 16 time steps');
    if (p.nBins * p.nTime > 2048 * 2048) throw new Error('Matrix too large (max 2048 x 2048)');
    var rng = DSP.makeRng(p.seed);
    var signals = buildSignals(p, rng);
    var nrng = p.noiseSeed != null ? DSP.makeRng(p.noiseSeed) : rng; // signals always come from `seed`
    var r = p.mode === 'direct' ? synthDirect(p, signals, nrng) : synthWaveform(p, signals, nrng);
    var df = p.sampleRate / p.nBins, dt = r.hop / p.sampleRate;
    var observation = {
      classification: 'SIMULATED',
      data: r.data, nBins: p.nBins, nTime: p.nTime,
      axis: { freqUnit: 'Hz', freqRef: 'relative to band centre', df: df, f0: -p.nBins / 2 * df, timeUnit: 's', dt: dt, t0: 0, unitsValid: true },
      params: { scenario: p.scenario, mode: p.mode, seed: p.seed, sampleRate: p.sampleRate, nBins: p.nBins, nTime: p.nTime,
        noiseLevel: p.noiseLevel, amplitude: p.amplitude, frequency: p.frequency, driftRate: p.driftRate,
        signalStart: p.signalStart, signalDuration: p.signalDuration, burstProb: p.burstProb, noiseSeed: p.noiseSeed }
    };
    var truth = { scenario: p.scenario, signals: signals.map(function (s) { return JSON.parse(JSON.stringify(s)); }) };
    var out = { observation: observation, truth: truth };
    if (r.waveRe) out.waveform = { re: r.waveRe, sampleRate: p.sampleRate, hop: r.hop, frameLength: p.nBins, nTime: p.nTime };
    return out;
  }

  var API = { generate: generate, defaults: defaults, SCENARIOS: SCENARIOS, binAt: binAt, isOn: isOn };
  if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.DeepSpaceGenerator = API;
})(this);
