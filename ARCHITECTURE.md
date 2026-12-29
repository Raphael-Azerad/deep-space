# Architecture

```
app/
  index.html          layout, controls, classic <script> tags (works over file://)
  styles.css          observatory look: near-black, fine grid, cyan + gold, monospaced numbers
  app.js              UI controller: state, canvas rendering, interaction, tabs, blind mode, exports
  engine/             pure modules, UMD-style (browser global or Node require)
    dsp.js            mulberry32 PRNG + Box-Muller, Hann window, radix-2 FFT, STFT power, median
    generator.js      scenarios A–F -> { observation, truth }  (Mode 1 waveform→STFT, Mode 2 direct)
    detector.js       normalise -> flag/mask -> drift search -> threshold -> NMS -> describe
    display.js        palettes, dB mapping, RGBA rendering (display-only state)
    experiment.js     Monte-Carlo stepper, truth comparison (used after detection, never inside it)
    io.js             CSV/JSON import validation, export formatting, observation report
    runner.js         (v0.2) detection jobs: inline-Blob Web Worker with progress/cancel, chunked main-thread fallback
    sonify.js         (v0.2) pure sonification mappings (waveform resample, spectrogram oscillator bank, playhead row)
tests/engine.test.js  node --test suite (engine, v0.1)
tests/v02.test.js     ROC, re-observation, start-bin consistency, alias note, stepwise detection, runner, sonification
tests/smoke.test.js   stub-DOM smoke test: loads every script from index.html, boots the app, drives controls; runs the inline worker source in a VM
data/example-import.csv
```

## Data model

- **Observation:** `{ classification, data: Float32Array (row-major, data[t*nBins + bin]), nBins, nTime, axis, params }`. `axis` holds `f0`, `df` (Hz), `t0`, `dt` (s) and `unitsValid`. Imports without valid axes set `unitsValid: false`, and the UI then labels the axes by bin and step index.
- **Truth:** `{ scenario, signals: [{ kind, startBin, drift (bins/step), startStep, endStep, snr, bursty, blocks? }] }`. It is returned **as a separate object** and is never attached to the observation. The UI keeps it in `S.truth` and uses it only for the truth overlay and the Blind/Experiment comparison.
- **Detector result:** `{ candidates, z, masked, flaggedChannels, norm, settings, driftStep, nTracksTested, nHitsAboveThreshold }`.

## Separation guarantees

1. `Detector.detect(observation, settings)` reads only `nBins`, `nTime`, `data`, `axis` and (v0.2, for the Mode 1 aliasing note only) `params.mode`. A test wraps the observation in a frozen `Proxy` that throws if `truth` is accessed.
2. Display state (`S.disp`) is separate from detector settings. `display.js` only writes to a new RGBA buffer. A test renders with extreme settings and checks that the data and candidates are unchanged.
3. Mitigation never modifies `observation.data`. It produces a channel mask that the drift search skips. The UI always computes both the mitigation-off and mitigation-on results so it can compare them.

## Detector pipeline (detector.js)

1. For each channel, take the median and the MAD over time.
2. The baseline is a running median (±8 channels) of the channel medians, and the noise is 1.4826 × a running median of the channel MADs. Smoothing across channels follows the bandpass shape without absorbing a single persistent tone into its own baseline.
3. z = (x − baseline)/noise. If the noise is 0, z is 0, which handles MAD = 0 safely.
4. Occupancy is the fraction of samples with z > 3. Channels above `occupancyThreshold` are flagged and dilated by ±1 channel.
5. Null calibration: compute the mean and sd of winsorised z over unflagged channels, then re-standardise. Power noise is skewed (χ², 2 dof), and without this step Σz would carry a positive bias.
6. Drift search: for drift index k ∈ [−K, K] (drift = k/(T−1) bins/step), every start bin s ∈ [−K, B−1+K], and every step t, the track bin is `s + round(k·t/(T−1))`. Bins outside [0, B) or masked are invalid and are never wrapped. Keep the track if n_valid ≥ minCoverage·T and score = Σz/√n_valid ≥ threshold.
7. Explanation-based NMS: go through hits in descending score order. Before keeping a hit, recompute its score using only pixels that are not within ±2 bins of an already-kept track. This removes the near-duplicates and the "crossing" tracks that borrow evidence from a strong tone.
8. Describe each kept hit: start and end bin and frequency, drift (bins/step and Hz/s), duration, coverage, mean z, persistence, and class (`stationary - potential interference`, `zero-drift candidate`, or `drifting narrowband candidate`).

9. Optional `detectBursts`: the same `detect` runs on overlapping 32-step windows (hop 16) with threshold 7.5 and coverage 0.8. Window hits within 3 bins of a full-length candidate, or of an earlier window hit, are dropped.

Cost is about (2K+1)·(B+2K)·T additions, roughly 33 M for 256×256 with ±0.5 bins/step, which takes around 70 ms in Node. The UI shrinks the drift range automatically if a matrix would exceed 3×10⁸ operations, and says so in the status bar.

## Performance choices

The work runs on the main thread, deferred with `setTimeout` so that status text paints first. Experiments run as a stepper, a few trials per tick, with a progress bar and a Stop button. No Web Worker is used, which keeps `file://` working everywhere.

## v0.2 additions

- **Worker without a server.** `dsp.js` and `detector.js` wrap their IIFE in a named function and, in the browser, store `'(' + fn.toString() + ')(self);'` in `window.DeepSpaceSources`. `runner.js` concatenates those sources with the shared `jobBody` function into a Blob, creates a `blob:` URL and starts a `Worker` from it — so the worker runs exactly the same detector code and works over `file://` where Chromium allows blob workers. `new Worker` throwing, or a worker `error` event, marks workers as broken for the session and reruns the job on the main thread in ~30 ms chunks (`setTimeout` between chunks). Cancel terminates the worker / stops the chunk loop; stale results are ignored by comparing the job and observation identity.
- **Stepwise detector.** `createDetection(obs, settings)` normalises once, then `step(n)` searches `n` drift rates; `result()` runs NMS + description. `detect()` is `createDetection(...).result()`, so all paths share one implementation (tested identical).
- **Generator `noiseSeed`.** Signal parameters are always drawn from `seed`; if `noiseSeed` is set, noise comes from a separate PRNG. Omitting it reproduces v0.1 output bit-for-bit (tested). Mode 1 also returns `waveform.re` (float32, ≤4.2 M samples) **beside** the observation, used only for sonification.
- **Re-observation.** `Experiment.reobserve(params, settings, cand, noiseSeeds)` → generator → `Detector.detect` (new observation only) → `persists()` (same drift ±3 grid steps, same bin at mid-observation ±3 bins). No truth is read.
- **ROC.** `Experiment.rocCurve(signalScores, noiseScores, thresholds)` is a pure function; the experiment summary adds `roc` over thresholds from the lowest searched threshold to 14 in 0.25 steps.
- **Candidates** carry `startBin/startStep` (first in-band point), `searchStartBin` (drift-search index = extrapolated bin at step 0), `entersLate`, `leavesEarly` and, for Mode 1 data, `aliasNote`. All are exported in the candidates CSV.
