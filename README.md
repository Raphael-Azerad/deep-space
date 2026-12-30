# Deep Space

Find a drifting signal in simulated radio noise and check your detection against the hidden answer.

![Deep Space in action](screenshots/demo.gif)

[**Try the live demo →**](https://raphael-azerad.github.io/deep-space/app/) · [MIT license](LICENSE)

**Run locally** · [Download ZIP](https://github.com/Raphael-Azerad/deep-space/archive/refs/heads/main.zip), extract it and open `app/index.html` in a browser. No account or server required.

**Try this** · Select a candidate to trace it across the waterfall. Try **Blind** mode before revealing which signals were injected.

[Still image](screenshots/hero.png) · [Architecture](ARCHITECTURE.md) · [Learn by building](LEARNING.md) · [First contributions](GOOD-FIRST-ISSUES.md) · [Changelog](CHANGELOG.md)

---

Deep Space is a browser lab for learning how radio-astronomy-style searches find narrowband, drifting signals buried in noise. It generates **simulated observations**, draws them as a waterfall spectrogram, runs a de-Doppler-style drift search, and lets you compare what the detector found against the hidden injected truth.

Everything runs locally in the browser. It has no dependencies, needs no server or network, and has no build step.

> Honesty note: all generated data is synthetic and labelled `SIMULATED`. The app reports **candidates**, **structured signals**, **potential interference** and **statistical outliers**. It never claims anything about where a signal came from.

## Quick start

- **macOS:** double-click `Start Deep Space.command`. Or open `app/index.html` directly in a modern browser (works over `file://`).
- **Tests:** `npm test` (same as `node --test tests/*.test.js`). Needs Node 22+ and nothing else.

The app opens on scenario D (multiple signals, seed 42) with candidates already detected.

## What you can do

| Area | What it does |
|---|---|
| Observe | Six scenarios (A quiet sky … F extremely weak candidate), seed, size, noise, and overrides for the main signal. Two synthesis modes: **Mode 1 waveform → STFT** (complex chirps + Gaussian noise, Hann window, our own radix-2 FFT) and **Mode 2 direct spectrogram synthesis** (exponential/χ² noise power + signal power along the track). |
| Waterfall | Real matrix values drawn through `ImageData`. Frequency (Hz relative to the band centre, or bin index when units are unknown) runs left to right and time runs downward. Includes ticks, a dB legend relative to the median noise, a cursor readout, wheel zoom, drag to pan, shift-drag to select a region, a grid, and candidate brackets. |
| Display | Three palettes (observatory navy→cyan→amber→white, a colour-blind-safe viridis-like map, and grayscale), plus brightness, contrast, display range, and frequency/time range. These settings **never affect detection** (tested). |
| Detector | Robust baseline and noise (median, 1.4826×MAD), z-scores, a drift search over every start bin × drift rate, no wrapping, a minimum-coverage rule, score = Σz/√n, a threshold, and explanation-based non-maximum suppression. There is also an optional time-localised (burst) search over 32-step windows. |
| Mitigation | Flags persistent channels by occupancy and masks them, with a before/after candidate comparison. The original data is kept. |
| Candidates | Ranked list, detail table with units, a chart of intensity along the track vs. the nearby background, and a plain-English description. |
| Blind | A hidden random scenario from a seed. You mark tracks and declare present/absent, then Reveal shows the truth overlay plus a table of detected vs. injected, errors, misses and false positives. |
| Experiment | Monte-Carlo amplitude sweep plus noise-only trials. Reports detection, false-positive and false-negative rates, estimation errors and a threshold-sensitivity table, with a chart and CSV/JSON export. |
| Listen (v0.2) | **Sonification**, not a recording of what a telescope "hears": Mode 1 plays the real part of the actual simulated complex waveform, resampled into ~10 s (speed-up shown); spectrogram data drives a 48-oscillator bank (200–3200 Hz) from the actual matrix values, row by row. A gold playhead moves down the waterfall in sync. Volume and Stop; starts only on a click (browser audio rules). |
| Responsiveness (v0.2) | The drift search runs in an inline-Blob Web Worker built from the same engine source, with a progress bar and Cancel. If Workers are unavailable it falls back to a chunked main-thread search. |
| ROC (v0.2) | Experiment mode draws a ROC-style curve (detection rate vs noise-only false-positive rate across thresholds) from the same trials, marks the current threshold, and tabulates rates with counts and sample sizes. |
| Re-observation (v0.2) | Per candidate: the app asks the generator for 3 new noise realisations of the same (hidden) observation config, runs the detector blind on each, and reports whether the track persists. Synthetic observations only. |
| Tour (v0.2) | A 4-step walkthrough (waterfall, candidate list, interference badge, blind mode). Dismissal is remembered for the browser session; reopen it with **Tour**. |
| Data | Import CSV/JSON (validated, capped at 2048×2048 and 20 MB). Export observation JSON, candidates CSV, waterfall PNG and a markdown report. |

See `ARCHITECTURE.md` for how it is built and `LEARNING.md` for the maths.

## Measured results (synthetic data, Node 24 on an Apple M3)

All numbers come from the shipped code and can be reproduced in the app's Experiment tab or with the tests.

- **Default observation** (scenario D, seed 42, 256×256, STFT): 130,050 tracks searched in ~75 ms. Three candidates were found: a stationary tone at bin 218 (score 138.6, flagged as potential interference) and drifting tracks at bin 46 (+0.220 bins/step, 37.4) and bin 159 (−0.149, 17.8). The weakest injected track (SNR 0.9, starting at step 77) is **missed** at this seed but found at seed 7.
- **Noise only** (scenario A, 256×256, threshold 6.5): 0 candidates in 40/40 observations, in both modes.
- **Detection rate vs per-pixel SNR** (direct mode, 128×128, 20 trials each, threshold 6.5):

  | SNR | 0.2 | 0.4 | 0.6 | 0.8 | 1.0 | 1.5 |
  |---|---|---|---|---|---|---|
  | detection rate | 0.00 | 0.00 | 0.05 | 0.45 | 0.95 | 1.00 |

- **Threshold sensitivity** (120 signal trials / 40 noise-only trials), showing detection rate and noise false-positive rate: 5 → 0.575 / 0.125, 6 → 0.458 / 0, 6.5 → 0.408 / 0, 8 → 0.25 / 0, 10 → 0.158 / 0.
- **Burst search** (scenario E, seeds 1–20): the full-length search alone found 5/20; adding the windowed burst search found 11/20.
- **Example import** (`data/example-import.csv`): injected at bin 10, drift 0.4; detected at bin 10, drift 0.410, score 10.9.

## Limitations

- Large imports: parsing the file and building the display image still run on the main thread (a 2048×2048 CSV can pause the page for about a second). In the main-thread fallback, the noise normalisation step also runs as one block before the chunked search.
- The re-observation test is a consistency check on synthetic data. It cannot be run on imported files.
- Only linear drift and nearest-bin tracks are searched. There is no barycentric or Doppler model for a real telescope.
- The score approximates an integrated SNR only under an assumption of independent, Gaussian-like noise. It is not a probability.
- Synthetic results do not carry over to real receivers, which have non-Gaussian noise, real interference, bandpass ripple and correlated channels.
- The burst search is simple: it reruns the drift search on overlapping 32-step windows with a stricter threshold (7.5). It does not search for broadband or dispersed pulses.
- Interference mitigation can mask real, slowly drifting signals: an injected signal with drift 0.004 bins/step was removed (see LEARNING.md, exercise 4).
- Tracks use the nearest bin only (no interpolation along the track), and the waterfall has no touch/pinch zoom.
- Whether the Blob Web Worker starts when the page is opened from disk (`file://`) depends on the browser. If it fails, the search falls back to the main thread.
- Mode 1 synthesises complex baseband samples only. There is no real-valued waveform option. A tone drifting past ±f_s/2 aliases to the other edge, as real sampled data does. The detector itself never wraps tracks.

## License

The original code is available under the [MIT license](LICENSE). Third-party data and assets are excluded and remain subject to their own terms.
