# Good first issues

## 1. Touch and pointer support on the waterfall
**Context:** zoom and pan use mouse events and the wheel. On phones (390 px wide) only the range inputs and buttons work.
**Goal:** switch to Pointer Events and support one-finger pan and two-finger pinch zoom, without breaking mouse or keyboard behaviour.
**Where:** the interaction section of `app/app.js` (`mousedown`/`mousemove`/`wheel` handlers), plus `touch-action: none` on `#waterfall` in `app/styles.css`.
**Acceptance criteria:** on a touch device or emulator, drag pans and pinch zooms around the pinch centre. Tap selects a candidate (or adds a mark in Blind mode). Mouse wheel, drag, shift-drag and keyboard shortcuts behave as before. `node --check app/app.js` passes.
**Hints:** keep a map of active pointers by `pointerId`. Pinch factor = previous distance / current distance, passed to the existing `zoomAt`.
**Out of scope:** changing the detector or the display mapping.

## 2. Real-valued waveform option in Mode 1
**Context:** Mode 1 only synthesises complex baseband samples. Real-valued sampling mirrors every tone to −f.
**Goal:** add a "real samples" checkbox. Generate cos() only, and show the mirror image in the waterfall.
**Where:** `synthWaveform` in `app/engine/generator.js`, plus `index.html`/`app.js` for the control.
**Acceptance criteria:** a new test shows a real tone at bin b appearing at both b and N−b (after fftshift). Complex mode output is unchanged for the same seed (existing determinism test passes).
**Hints:** set `im` to zeros and halve the noise variance accordingly.
**Out of scope:** changing the detector.

## 3. Linear interpolation along drift tracks
**Context:** tracks use nearest-bin sampling. Fractional drifts lose power when a track sits between bins.
**Goal:** add a `interpolation: 'nearest' | 'linear'` detector setting that blends the two neighbouring bins.
**Where:** the drift-search inner loop and `trackBins`/`trackProfile` in `app/engine/detector.js`.
**Acceptance criteria:** on scenario F seeds 1–20, the mean score with `linear` is ≥ the mean with `nearest` (report the numbers in the PR). All existing tests pass. Runtime for 256×256 stays under 2× the current figure.
**Hints:** keep `round()` as the default so the existing ±1-bin tests stay meaningful.
**Out of scope:** non-linear (quadratic) drift.
