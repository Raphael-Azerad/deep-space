# Changelog

## 0.2.0

Verified by `npm test` (26 passing: 15 engine, 9 v0.2 engine, 2 stub-DOM smoke/worker-source tests). The main flows (worker search, tour, experiment and ROC, blind reveal) were also checked in Chromium.

- Drift search runs in an inline-Blob Web Worker built from the same engine source, with progress bar and Cancel; chunked main-thread fallback when Workers are unavailable or fail. Stale results from a previous observation are never shown.
- Listen: sonification of the actual data (Mode 1 waveform real part, resampled; spectrogram → 48-oscillator bank), gold playhead in sync, volume, stop, starts only on click; clearly labelled as a mapping.
- Experiment: ROC-style curve (detection vs noise-only FP rate across thresholds), current threshold marked, per-threshold table with counts and sample sizes.
- 4-step guided tour (waterfall, candidates, interference badge, blind mode), dismissal remembered per session. Panel tabs use short labels in a single non-wrapping, scrollable row.
- Candidates report both `startBin`/`startStep` (first in-band point) and `searchStartBin` (drift-search index at step 0); Mode 1 band-edge tracks get an aliased-continuation note; both exported in CSV.
- Re-observation test per candidate (3 new noise realisations of the same synthetic config, detector run blind). Generator gained `noiseSeed` (v0.1 output unchanged when omitted).
- Polish: colour legend with tick values, crisper axis labels, focus outlines on canvas/tabs, reduced-motion handling (tour, playhead), layout tweaks for ≤420 px.

## 0.1.0

The following was built and verified by `node --test` (15 passing tests) and by a stub-DOM smoke run of the UI script. The main flows were later checked in Chromium (detection, blind reveal, invalid-import rejection, exports).

- Seeded generator with scenarios A–F. Mode 1 (complex waveform → Hann STFT with our own radix-2 FFT) and Mode 2 (direct χ² spectrogram synthesis). Truth is returned separately.
- Robust detector: running-median baseline, 1.4826×MAD noise, null calibration, non-wrapping drift search with a coverage rule, Σz/√n score, and explanation-based NMS.
- Optional time-localised (burst) search over 32-step windows.
- Interference flagging by channel occupancy, an optional mask, and a before/after comparison.
- Waterfall with ticks and units, a dB legend, cursor readout, zoom/pan/region selection, three palettes, and candidate and truth overlays.
- Candidate panel with track-vs-background chart and plain-English text.
- Blind discovery mode with reveal and comparison table.
- Monte-Carlo experiment with a detection-vs-amplitude chart, FP/FN rates and threshold sensitivity.
- CSV/JSON import with validation. Exports: observation JSON, candidates CSV, PNG, markdown report, experiment CSV/JSON.
