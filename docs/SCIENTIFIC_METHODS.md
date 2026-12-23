# Scientific methods

This document describes the scientific contract implemented by the current Web application. It is intended to be read together with the source and parity tests.

## Data model

The scientific pipeline operates on:

- a monotonically non-decreasing time array in seconds;
- one or more finite-valued signal arrays of equal length;
- immutable source data;
- explicit preparation, reconstruction and processing configuration.

Generic input files are converted to this contract before scientific processing.

### Timestamp boundaries and missing measurements

Both scan modes use half-open time intervals `[left, right)`. A reading on a shared edge belongs to the later interval in acquisition order, even when the displayed row runs right to left. Full-width step windows share a single boundary calculation. A timestamp tied to the final right edge is excluded from that interval.

Decimal timestamps and computed boundaries can differ by floating-point roundoff. For an edge `e` and interval width `w`, the comparison cutoff is `e − min(8 × ε × max(|e|, w) + p, 10⁻⁸ × w)`. Here `ε` is JavaScript's `Number.EPSILON`. The term `p` accounts for accumulated step-anchor roundoff and is zero for continuous lines. Both sides of a shared edge use the same cutoff.

The coverage inspector uses the reconstruction cutoffs. An empty interval has count zero and value NaN, even if a plotted segment between successive readings crosses it. A measured zero has positive count. A whole row is missing when every count is zero. A partially covered row contains both zero and positive counts.

## Signal Preparation

Let the selected raw signal be `s(t)` and the estimated baseline be `B(t)`.

The prepared signal is controlled independently by two switches:

```text
prepared(t) = s(t)
prepared(t) = s(t) - B(t)       when baseline subtraction is enabled
prepared(t) = -prepared(t)      when inversion is enabled
```

### Constant baseline

`B(t) = B_0`.

### Manual dark regions

For each user-defined time region, the median signal value in that region is used as a dark observation. Those observations are fit with:

- constant;
- linear;
- quadratic.

The fit produces `B(t)` across the full trace.

### Rolling quantile

A moving quantile is used as a dark-envelope observation. Response direction determines which side of the signal envelope represents the dark background. The rolling observations are represented with:

- piecewise-linear interpolation;
- linear trend;
- quadratic trend.

An optional value gate restricts samples eligible for baseline estimation.

## Continuous line reconstruction

This method assumes one uniform-speed forward interval per cycle. For zero-based acquisition row r, define the start as `a = start_s + r × period_s + offsets_s[r]` and the end as `b = a + active_s`. The period includes return and idle time. Active intervals must be ordered and disjoint. Manual offsets are shown in milliseconds but stored in seconds.

For C columns, boundaries are `a + (j/C) × active_s` for j from 0 to C. Each bin owns its left edge and excludes its right edge. Each timestamp contributes to at most one bin. An empty bin has value NaN and count zero. The mean or median is computed on original samples, with equal weight per reading. Dense bursts therefore carry more weight in the mean. Orientation is applied to values and counts together. Reversing the first direction reverses all columns on every row.

Physical coordinates are outer edges from zero to the entered width and height. Bin centers are half a pitch from the edges. Width divided by speed gives active duration. Cropping acceleration requires setting the corresponding physical span. Y flip is display-only. The largest gap includes uncovered time at both edges of an active span. The column comparison uses the same boundaries and timestamps as reconstruction.

### Line recommendation

The estimator uses a bounded uniform approximation of the prepared trace for timing only. It locates a correlation peak in absolute differences near the nominal cycle and refines over multiple lines. A cyclic phase search compares forward profiles against the preceding reversed, time-compressed signal. It searches approximate speed ratios from 1.5 to 6. A long quiet interval can veto a false match inside the forward profile. For a quiet return it proposes a low-confidence interval from the contrast of folded edge energy.

Without a supplied duration, a matched return uses a candidate stationary interval when its phase is consistent with the estimated turn. Otherwise the initializer provisionally allocates 88% of a cycle to total motion. It divides that motion time according to the inferred speed ratio. This fraction is a heuristic. Timing confidence does not establish a calibrated physical width. Use **Hold duration** and the controller's constant-speed travel time when available.

Adaptive correction searches a neighbourhood no larger than 7% of the period or 45% of excluded time, whichever is smaller. It rejects weak or edge-of-search peaks and requires evidence on at least 35% of rows and at least three lines. A local median and interpolation estimate missing offsets between matched lines. The first and last estimates extend to unmatched ends. Corrections are relative to the median shift. Only timing corrections are interpolated. No missing signal samples are synthesized. Fixed or manual correction is preferable when reverse profiles differ materially from forward profiles. Output resolution does not establish instrument resolution.

## Phase Window reconstruction

### Timing anchors

Define:

```text
T_y = (YB - YA) / N_y
T_x = (XB - XA) / N_x
```

where `N_y = rows_apart` and `N_x = points_apart`.

Requirements:

```text
T_y > 0
T_x > 0
```

The row-zero timing reference is

```text
t_row0 = YA - (row_offset + φ_y) T_y
```

with canonical fractional `0 <= φ_y < 1`.

The first X-window center phase is

```text
t_x0 = (x_period_offset + φ_x) T_x
```

with integer `x_period_offset >= 0` and canonical fractional `0 <= φ_x < 1`.

### Sampling window

For fractional mode:

```text
W = window_fraction T_x
0 < window_fraction <= 1
```

For fixed-duration mode:

```text
W = window_duration
0 < W <= T_x
```

For output row `r` and acquisition-order column `c`:

```text
center(r,c) = t_row0 + r T_y + t_x0 + c T_x + delta(r,c)
left(r,c)   = center(r,c) - W/2
right(r,c)  = center(r,c) + W/2
```

The optional local timing correction `delta(r,c)` is zero in fixed mode. The implementation takes samples with

```text
left <= t < right
```

using lower-bound searches on the sorted time array. The pixel value is the median or mean of all samples in the interval. The number of samples is stored separately.

No nearest-sample fallback is used by the Phase Window method. If a window contains no sample, its value remains non-finite and its sample count is zero.

When full-width windows fit within the row, the coverage inspector checks how many currently empty pixels would receive at least one sample with `W = T_x`. Applying that setting recomputes all pixels from source readings and can include transitions between plateaus.

### Row-boundary constraint

All X windows must fit within one row period:

```text
t_x0 + delta(r,0) - W/2 >= 0

t_x0 + (C - 1) T_x + delta(r,C-1) + W/2 <= T_y
```

Corrected centers within a row must also be at least one window width apart. Touching windows share a single cut. Invalid settings are rejected.

### Scan orientation

Timing windows are generated in acquisition order, then output orientation is applied.

**Same direction**

- first row L→R: keep all rows;
- first row R→L: reverse all rows.

**Serpentine**

- first row L→R: reverse rows 1, 3, 5, ...;
- first row R→L: reverse rows 0, 2, 4, ....

This orientation step is applied identically to reconstructed values and sample counts.

## Step registration recommendation

The recommendation algorithm is a heuristic initializer.

The timing estimator currently uses **Rows** and **Columns** as its timing prior. Scan pattern and first-row direction are orientation settings applied after timing reconstruction; they do not alter the period search.

### Period and origin estimation

The estimator interpolates a copy of the prepared trace for timing scores only. Its default budget is 24 readings per requested cell, clamped to 6,000–120,000. It uses at most the available finite samples for traces of at least 256 readings. It rejects flat signals and very sparse grids.

1. Compute absolute differences on the uniform time grid. Two clipping levels limit the influence of isolated jumps. The less clipped version retains narrow transitions, while stronger clipping exposes return motion across rows.
2. Start from the trace duration divided by the pixel count. Check candidate point periods from 55% to 101.5% of that estimate against up to eight repeats. If a candidate implies an unusually short step, repeat the search with stronger clipping to suppress ringing.
3. Estimate row cadence from up to ten repeats of both narrow transitions and the edge strength averaged over one point period. When individual steps lose phase across rows, prefer the row envelope. Refine both lag estimates below the uniform time increment. Treat a gap smaller than 0.2 point periods in magnitude as a common clock.
4. Search the absolute first center with the complete scan inside the recording, allowing a sampling interval of end uncertainty. Compare edge activity in the inter-row gap with that during the scan. Use both quiet pauses and active returns as evidence when the contrast is sufficient. Favor low activity near dwell centers relative to the surrounding point intervals. For wide acquisition windows the alignment score uses the central 70% of a period. The saved acquisition width remains unchanged.
5. Express the fit with the standard anchors and phases. The confidence label combines the two correlations and the stability of the candidate centers. It is a heuristic, not a probability of correct physical alignment.

### Optional local timing correction

**Refine windows** starts from the fixed lattice. In acquisition order it scores 17 candidate shifts from −0.40 to +0.40 point periods in steps of 0.05. Each row uses dynamic programming to minimize clipped log edge activity inside the windows, favor transitions near the flanks and penalize large shifts and sudden changes. Neighboring shifts in one row may differ by at most 0.15 point periods. Candidates that overlap, leave a row or cross a gap longer than 0.30 point periods are excluded. Both the fixed and shifted windows need at least three readings for a move.

Tracking requires at least five columns, six readings per requested cell on average and a window width of at most 95% of the point period. Regions without a supported step pattern and rows without a sufficient reduction in edge activity keep their fixed timing. A failed fit leaves the active timing unchanged. An empty fixed window stays empty. Both fixed and refined maps use the original timestamps and prepared values. No image feature or spatial smoothing enters the fit.

The signal drives selection, so improved within-window stability alone cannot establish unbiased measurements or absolute position. Inspect sample membership, compare with fixed timing and use stage records when available.

### Recommendation boundary

The recommendation is expected to work best when:

- the raster occupies most of the trace duration;
- row and point periods are repeated enough to produce autocorrelation peaks;
- transitions between neighboring pixels are visible;
- the requested rows/columns are close to the true geometry.

It can give poor initial values when:

- the trace contains long unrelated segments before/after the raster;
- rows or columns are frequently missing;
- scan velocity drifts strongly;
- the signal has little contrast between neighboring points;
- a dominant unrelated periodic artifact is stronger than the scan timing;
- geometry is wrong.

For these cases, manually register anchors or introduce a reconstruction strategy designed for that acquisition type.

## Applicability boundary of Phase Window

The model requires one periodic raster lattice. Local shifts can track modest departures from that lattice. They cannot recover a missing row or correct a whole-point slip.

### Appropriate

- fixed-row/fixed-column raster;
- constant or approximately constant row cadence;
- constant or approximately constant point cadence;
- stable per-pixel dwell region;
- same-direction or serpentine scan;
- moderate baseline drift handled separately by Signal Preparation.

### Outside the current model

- arbitrary XY trajectories;
- non-raster paths;
- asynchronous/event-triggered point ordering;
- adaptive dwell time per pixel;
- substantially variable row length;
- skipped/repeated rows not representable by a fixed offset;
- acceleration/deceleration that materially changes point period within a row;
- multiple raster segments with different timing in one trace;
- acquisition timing that requires a nonlinear time-warp model.

The architecture intentionally allows additional reconstruction strategies to be added for these classes without changing import, preparation or analysis.

## Map processing

Processing is applied after reconstruction.

### Baseline

Baseline can be none, manual, mean, median, minimum, maximum or percentile.

### Transform

Supported transformations are raw, absolute, negate and a restricted custom expression in `x`.

### Normalization

Supported modes are none, maximum magnitude, min-max and reference normalization.

### Log scale

Log10 processing only produces finite values where the transformed value is strictly positive.

## Display semantics

Palette, palette inversion, color limits, Y flip, axis zoom and histogram view are display-level operations. They do not mutate the stored raw source or reconstructed scientific arrays.

**Smooth** preserves the missing-data mask of the input raster. At each display location, a missing source cell remains blank. For a finite source cell, the renderer uses bilinear interpolation when all contributing neighbors are finite and falls back to the cell's own value otherwise.

The optional Stage 3 **Gaps** preview creates a display copy. For a run of `n` consecutive zero-count bins between two finite measured values `A` and `B` in one row, estimate `k` is `A + (B − A) × k / (n + 1)` for `k = 1…n`. The entire run must fit the selected limit of 1, 3 or 5 bins. There is no extrapolation, interpolation across rows or use of return readings. Preview estimates never enter sample counts, analysis, projects or exports.


## Pixel and region statistics

The pixel inspector reuses the same half-open sample indices and orientation as reconstruction. Its mean, median and population standard deviation describe the prepared samples in the selected window before aggregation. One reading has zero population standard deviation. An empty window has no statistics.

For spatial selections, include pixel centers inside the selected shape. A physical circle uses calibrated X and Y pitches when both are available. Compute statistics on finite processed values of nonempty pixels, weighted equally. Empty pixels and invalid processed values have separate counts. Population standard deviation divides by the included pixel count. The displayed uniformity metric is 100 × (1 − σ / |μ|) percent. It is undefined when μ is zero and can be negative when σ exceeds |μ|.

A value-range selection includes both endpoints. Missing and non-finite pixels never participate. Horizontal and vertical profiles preserve gaps and follow increasing matrix indices. These selections and figure styling are transient views.
