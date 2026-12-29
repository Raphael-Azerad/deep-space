# Learning guide: finding faint signals in noise

## The idea in one paragraph

A radio receiver records a voltage that wiggles over time. Most of that wiggling is random noise. A narrowband transmitter adds a tone, a pure wave at one frequency. If the transmitter and the receiver are accelerating relative to each other, that frequency slowly **drifts**. We cut the recording into short chunks, take each chunk's spectrum, and stack the spectra into a picture called a **waterfall**. A drifting tone then shows up as a straight, slanted line. A faint line is invisible pixel by pixel, but adding up all the pixels **along the line** makes it stand out. That is the whole detector.

## Walk through the real files

1. `app/engine/dsp.js`: `makeRng` (a seeded PRNG plus Box-Muller Gaussians), `hann`, `fft`, `stftPower`.
2. `app/engine/generator.js`: `synthWaveform` builds the time samples and runs the STFT (Mode 1). `synthDirect` writes the power picture directly (Mode 2). `generate` returns `{observation, truth}`.
3. `app/engine/detector.js`: `normalize` (median/MAD, occupancy, calibration), then `detect` (drift search and NMS), then `describe`.
4. `app/engine/experiment.js`: `compare` scores candidates against the truth *after* detection.
5. `app/app.js`: `draw()` paints the matrix through `ImageData` and overlays the tracks.

## The maths, step by step

### Waveforms, frequency, amplitude
A complex tone is x[n] = A·e^{iφ[n]}, where A is the **amplitude** and φ is the phase. Its frequency is how fast the phase turns: φ[n+1] − φ[n] = 2π f / f_s. To make a **drift**, we change f a little on every sample and accumulate the phase (`phase += 2π (b − N/2)/N` in `synthWaveform`). Accumulating keeps the wave continuous. Recomputing the phase from scratch each frame would create jumps.

### Noise
Each sample gets complex Gaussian noise with E|n|² = σ². In the spectrum, a noise-only pixel's power follows an **exponential** distribution (χ² with 2 degrees of freedom). It is always positive and heavily skewed: its mean is 1, its median is ln 2 ≈ 0.693, and its sd is 1, all in units of the noise mean.

### Fourier transform and the FFT
The DFT X[k] = Σ x[n] e^{−2πi kn/N} measures how much of each frequency k is present. The FFT computes it in N log₂N steps instead of N² by splitting even and odd samples recursively (`fft` uses a bit-reversal followed by butterflies). Worked check from the tests: a 64-point tone at bin 11 gives |X[11]|² = 64² = 4096, and every other bin is ≈ 0.

### Windowing
Chopping a frame out of a long signal causes **leakage**: a tone that does not land exactly on a bin smears into its neighbours. A **Hann window** w[n] = ½ − ½cos(2πn/N) tapers the frame edges. This reduces the far sidelobes to about −31 dB, at the cost of a wider main lobe. For N = 256, Σw = 128 and Σw² = 96.

### STFT and spectrograms
The STFT slides a window along the signal in hops of `hop` samples and FFTs every frame. Stacking the |X|² rows gives the spectrogram. Deep Space uses hop = N (no overlap), so f_s = 2560 Hz and N = 256 give channels of 10 Hz and time steps of 0.1 s.

### Defining amplitude as per-pixel SNR
Both modes take "amplitude" as the per-pixel **power SNR**: signal power divided by the mean noise power. In Mode 1 we convert it to a waveform amplitude with A = √(snr·σ²·Σw²)/Σw. **Worked example:** snr = 1, σ = 1 and N = 256 give A = √96/128 ≈ 0.077. That is a tone 13× weaker than the noise in amplitude, which is invisible in the raw samples.

### Robust statistics: median and MAD
A strong tone would drag a channel's mean and sd upward. The **median** and the **MAD** (median absolute deviation) barely move. For Gaussian data, sd ≈ 1.4826 × MAD. **Worked example:** for the values [1.0, 1.2, 0.9, 1.1, 50], the median is 1.1 and the MAD is median(|x−1.1|) = median([0.1, 0.1, 0.2, 0, 48.9]) = 0.1, so σ̂ = 0.148. The outlier 50 sits at z ≈ 330, while the mean-based sd (≈ 19.6) would hide it at z ≈ 2.

Because exponential noise is skewed, robust z-scores of noise have a mean of about +0.43, not 0. The detector re-standardises z over all unflagged pixels ("null calibration") so that sums along a track are unbiased.

### Drift search and integration
For each start bin s and drift k (bins/step), add up z along the line s + k·t. If noise pixels are independent with mean 0 and sd 1, a sum of n of them has sd √n, so **score = Σz/√n** is roughly a standard normal under the noise-only hypothesis. A signal adding μ (in noise-sd units) per pixel contributes nμ/√n = μ√n.
**Worked example:** scenario F has a per-pixel SNR of 0.75, so μ ≈ 0.75. Over 256 steps the ideal score is 0.75 × 16 = 12. The measured score is about 9: drifting between bins, scalloping and nearest-bin rounding lose some power. Either way it clears the threshold of 6.5, even though no single pixel stands out.

### Tracks at the edges
Tracks are **not wrapped**. A track that leaves the band just has fewer valid samples n. A track must keep n ≥ minCoverage·T (default 50%). Otherwise a 5-pixel fragment near the edge could score high on luck alone.

### SNR approximation, and why it is not a probability
Σz/√n behaves like an integrated SNR only if the noise is independent and close to Gaussian. Real data has correlated channels, interference and non-stationary noise. A score of 7 is therefore "seven sigma-like", not "a 1-in-10¹² chance".

### False positives: the look-elsewhere effect
The default 256×256 search tests 255 drifts × 510 start bins = **130,050 tracks**.
- At threshold 4: P(Z > 4) ≈ 3.2×10⁻⁵, so we expect 130,050 × 3.2×10⁻⁵ ≈ **4 false hits per observation** (fewer in practice because neighbouring tracks are correlated, but clearly too many).
- At threshold 6.5: P(Z > 6.5) ≈ 4×10⁻¹¹, which gives ≈ 5×10⁻⁶ expected hits per observation.
The measured noise-only false-positive rate was 0/40 observations at 6.5 and 5/40 at 5 (see "Measured results" in README.md). Skewed noise produces somewhat more extreme sums than a Gaussian would, so a margin is wise.

### Interference
A local transmitter usually sits on one channel with **zero drift** and stays on all the time. Its **occupancy** (the fraction of samples above 3σ) is therefore near 1. Masking such channels removes interference, but a real source drifting slowly enough to stay in one channel would be masked as well.

## New in 0.2: ROC curves, sonification, re-observation

### ROC curves (Experiment tab)
A detector has one knob that matters most: the threshold. Lower it and you find more injected signals (higher **detection rate**) but more noise-only observations produce a candidate (higher **false-positive rate**). A ROC-style curve plots detection rate (y) against false-positive rate (x), one point per threshold. Both rates come from the same Monte-Carlo run: signal trials give the detection rate (did the candidate *matched to the injected tone* score ≥ threshold?), noise-only trials give the FP rate (did *any* candidate score ≥ threshold?). The dashed diagonal is a coin-flip detector; a good detector hugs the top-left corner.

Worked example (the hand-made case in `tests/v02.test.js`): signal scores `[9, 7, 5.5, none]`, noise-only maxima `[6, 8, none, none, none]`.
- threshold 5: 3/4 signals found (0.75), 2/5 noise observations alarm (0.4)
- threshold 7: 2/4 (0.5), 1/5 (0.2)
- threshold 8: 1/4 (0.25), 1/5 (0.2)
- threshold 10: 0, 0

Measured with the default experiment (128×128, amplitudes 0.2–1.5, 120 signal trials, 40 noise trials): threshold 5 → 0.575 / 0.125; 6 → 0.458 / 0; 6.5 → 0.408 / 0; 8 → 0.25 / 0. Read the sample sizes: with 40 noise trials, "0" only means "fewer than about 1 in 40" — the smallest non-zero rate you can observe is 0.025. The curve covers only thresholds ≥ the lowest threshold searched (5 by default); below that, scores were never recorded. These are empirical fractions on synthetic data, not probabilities for a real sky.

### Sonification (Listen)
Radio telescopes record voltages, not sound; any "sound of space" is a choice of mapping. Deep Space documents its mapping:
- **Mode 1:** the real part of the simulated complex baseband waveform is resampled to last 10 s. For the default 256×256 observation (65,536 samples at 2,560 Hz = 25.6 s) the speed-up is k = 25.6 / 10 = 2.56, so a tone 500 Hz from band centre is heard at 1,280 Hz. Positive and negative offsets sound the same (only the real part is played), and a drifting tone becomes a gliding pitch.
- **Spectrogram data:** 48 sine oscillators, log-spaced 200–3,200 Hz (low channel → low pitch). For each time row, band loudness = (max power in its channels − median power) / (99th percentile − median), clipped to 0..1, interpolated between rows. Row t sounds at t/nTime × 10 s, which is what the gold playhead shows.

### Re-observation
A single observation can always contain a lucky noise fluctuation that passes the threshold — the look-elsewhere effect guarantees it eventually. Astronomers therefore point at the same place again: noise is new each time, a real signal (or persistent interference) should come back. The app does the same with the generator: same hidden configuration (same `seed`, so same signals), new `noiseSeed`, detector run blind, and a track counts as "persisting" if a candidate has the same drift (±3 grid steps) and the same bin at mid-observation (±3 bins).

Worked example (scenario D, seed 42, Mode 1): all three candidates persist in 3/3 re-observations — the stationary tone (scores 124.9, 118.5, 127.2), the 0.22 bins/step drifter (36.4, 37.5, 34.0) and the −0.149 drifter (16.8, 14.5, 15.1). In 40 noise-only observations searched at a deliberately low threshold of 5, 3 produced a candidate and 0 of those 3 persisted. Persistence says a signal is *repeatable*; it says nothing about where it comes from (stationary interference persists too).

### Late entries and band edges
A track entering the band partway through is indexed by the drift search at its extrapolated step-0 bin (`searchStartBin`, possibly negative), but is *first seen* at `startBin` / `startStep`. Both are now shown and exported. In Mode 1 (complex sampling) a tone drifting past ±f_s/2 reappears at the opposite edge; the detector does not wrap tracks, so it adds an "aliased continuation" note giving the bin where to look.

## Exercises

1. **Leakage you can see.** In Observe, choose scenario C, Mode 1, and set Override drift = 0 with Start freq = 100. Then set the drift to 0.5/255 so the tone sits between bins. Compare the peak dB with the cursor readout.
   *Hint:* look at the bins either side of the track.
2. **Threshold trade-off.** Run the Experiment with the default settings, then again with threshold 5.
   *Hint:* compare the noise-only FP rate and the detection rate at SNR 0.6.
3. **Break the coverage rule.** Generate C in **Mode 2** with frequency 250, drift 0.5 and amplitude 10, then set Min coverage to 0.05 and to 0.5. (Bonus: repeat in Mode 1 and explain why the track reappears at the left edge.)
   *Hint:* how many steps does the track spend inside the band?
4. **When mitigation hurts.** Generate C with drift 0.004 and amplitude 2, then toggle mitigation.
   *Hint:* calculate how many steps the signal spends in each channel.
5. **Do it by hand.** In Node, `require('./app/engine/detector.js')`, build a 32×32 matrix of 1s, add 0.5 along the diagonal, and predict the score before running `detect`.
   *Hint:* the MAD of a constant column is 0. Look at how `normalize` handles that, and add a little noise.

## Solutions

1. With the frequency moving towards a half-bin offset, power splits across two bins and drops by up to about 1.4 dB with Hann (the scalloping loss). The track looks wider and dimmer. Measured (seed 42): the score fell from 25.7 at drift 0 to 18.8 with the half-bin drift.
2. In our measured run at threshold 5, the noise-only FP rate rose from 0 to 0.125 (5/40) and detection over all signal trials rose from 0.41 to 0.58. A lower threshold buys sensitivity by paying in false alarms.
3. The track leaves after (255−250)/0.5 ≈ 10–12 steps, which is about 5% coverage. Measured with seed 42: at min coverage 0.05 the detector reports a 13-step fragment with score 24.3 (drift estimated at 0.45, since short tracks constrain drift poorly). At 0.5 it is rejected, as intended. Bonus: in Mode 1 the samples are complex at a finite sample rate, so a tone pushed past +f_s/2 **aliases** to −f_s/2. The real signal wraps (the detector does not), and a 244-step track starting at bin 0 is found. That is physics, not a detector bug.
4. The signal moves 0.004 bins per step, so it stays in each channel for about 250 steps. Occupancy is near 1, the channel is flagged, and mitigation removes a real injected signal. Measured (seed 42): with mitigation off the candidate has score 30.8; with it on, channels 94–97 are masked and nothing is reported. Mitigation is a trade-off, not a filter that only removes junk.
5. Exactly constant columns give MAD = 0. All the channel medians are 1, so the scale is 0 and z is set to 0, which leaves no candidates. With added noise (say Gaussian with sd 0.1), z on the diagonal is about 0.5/0.1 = 5 per pixel, and the score is about 5·√32 ≈ 28 before calibration (less after the null re-standardisation).

## Interview questions and answers

1. **Why median/MAD instead of mean/sd?** They have a 50% breakdown point, so a few strong pixels or a tone barely change them.
2. **Why multiply the MAD by 1.4826?** For a Gaussian, MAD = 0.6745σ, so σ = MAD/0.6745 = 1.4826·MAD.
3. **What does a Hann window trade?** Lower sidelobes (less leakage) for a wider main lobe and about 1.4 dB of scalloping loss.
4. **Why divide the sum by √n?** The sd of a sum of n independent unit-variance values is √n, so the ratio is a standardised score.
5. **What is the look-elsewhere effect?** Testing many hypotheses inflates the chance that one of them is extreme. The threshold must account for the number of tracks tested.
6. **Why not wrap tracks at the band edge?** Frequency bins at opposite edges are not physically adjacent. Wrapping would add unrelated noise and create fake tracks.
7. **How do you tell stationary interference from a drifting candidate?** Zero drift together with high occupancy or persistence suggests local interference. A drift that is non-zero and consistent suggests a moving source, though that alone is not proof.
8. **What does non-maximum suppression do here?** It removes tracks whose evidence is already explained by a stronger kept track (pixels within ±2 bins). This prevents duplicates and the "borrowed" crossings near strong tones.
9. **What is the FFT's complexity and why does N need to be a power of two?** O(N log N). Radix-2 splits the problem in half at each stage, so N must be 2^m.
10. **Why might synthetic detection rates overstate real performance?** Real noise is non-Gaussian and correlated, interference is varied and non-stationary, and real drifts are not perfectly linear. A detector tuned on simulations will see more false alarms and more misses.
