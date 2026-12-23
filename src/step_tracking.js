(function (root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};
  const { lowerBound, median, timeCut } = api.math;
  // 40 derivative bins per point. Candidates differ by 2 bins (5% of
  // a period), bounded at ±40%, with extra bins for the flanking regions.
  const bins = 40, padding = 48, radius = 8, states = 2 * radius + 1;

  // Sample the derivative on an evenly spaced time axis only for scoring.
  // Never extrapolate, interpolate across a dropout or use a neighbouring row.
  function rowEvidence(time, values, start, timing, cols, offset) {
    const { point_period_s: period, first_window_center_phase_s: phase } = timing;
    const end = start + timing.row_period_s;
    const first = start + phase + (offset - padding / bins) * period;
    const size = bins * (cols + 2);
    const edge = new Float64Array(size);
    const missing = new Int32Array(size + 1);
    const sample = [], stride = Math.ceil(size / 4096);
    let left = Math.max(0, lowerBound(time, Math.max(first, start)) - 1);
    let previous = NaN, peak = 0;
    for (let j = 0; j <= size; j++) {
      const t = first + j * period / bins;
      while (left + 1 < time.length && time[left + 1] <= t) left++;
      const a = time[left], b = time[left + 1];
      const current = a <= t && a >= start && b < end && b - a <= 0.30 * period
        ? values[left] + (values[left + 1] - values[left]) * ((t - a) / (b - a)) : NaN;
      if (j) {
        const d = Math.abs(current - previous);
        const valid = Number.isFinite(d);
        missing[j] = missing[j - 1] + (valid ? 0 : 1);
        if (valid) {
          edge[j - 1] = d;
          peak = Math.max(peak, d);
          if (j % stride === 0) sample.push(d);
        }
      }
      previous = current;
    }
    if (!peak || !sample.length) return null;
    // Log compression keeps a high-contrast feature from dominating the row.
    const scale = Math.max(median(sample), peak * 1e-10, Number.MIN_VALUE);
    const sum = new Float64Array(size + 1);
    for (let j = 0; j < size; j++) {
      sum[j + 1] = sum[j] + Math.min(4, Math.log(Math.max(1, edge[j] / scale)));
    }
    // A genuine dwell pattern repeats after one point. Remove slow changes
    // in the amplitude of the signal before testing this recurrence.
    let aa = 0, ab = 0, bb = 0, pairs = 0;
    const high = i => (sum[i + 3] - sum[i - 3]) / 6 - (sum[i + 20] - sum[i - 20]) / 40;
    for (let i = padding; i < padding + (cols - 2) * bins; i += 2) {
      if (missing[i + 60] !== missing[i - 20]) continue;
      const a = high(i), b = high(i + bins);
      pairs++;
      aa += a * a;
      ab += a * b;
      bb += b * b;
    }
    if (!(aa && bb) || pairs < (cols - 2) * bins / 6) return null;
    return { sum, missing, correlation: ab / Math.sqrt(aa * bb) };
  }

  // Minimize total movement inside the windows, favour transitions between
  // points and regularize both the shifts and their differences. The lattice
  // is fixed across rows. The DP chooses only local offsets in acquisition order.
  function trackRow(time, values, p, timing, row, out) {
    const { point_period_s: tx, window_width_s: width, first_window_center_phase_s: phase } = timing;

    const start = timing.row0_s + row * timing.row_period_s;
    const propagated = api.reconstruction.phaseRoundoff(p);
    const at = t => lowerBound(time, timeCut(t, width, propagated));
    const half = Math.max(1, Math.round(20 * width / tx));
    const span = Math.max(3, Math.min(9, 20 - half));
    // Bound the adjacent shift difference to 15% and keep even the
    // widest admissible windows disjoint.
    const maxChange = Math.min(3, Math.floor(20 * (1 - width / tx) + 1e-12));
    const links = new Uint8Array(p.cols * states);
    let prev = new Float64Array(states), next = new Float64Array(states);
    let loss = new Float64Array(states), nextLoss = new Float64Array(states);
    let baseline = 0;
    let supported = 0, sum, missing, offset;
    function flank(i) {
      return missing[i + span] === missing[i - span]
        ? 0.8 * (sum[i + span] - sum[i - span]) / (2 * span) + 0.2 * (sum[i + 3] - sum[i - 3]) / 6 : 0;
    }
    for (let c = 0; c < p.cols; c++) {
      // Limit temporary derivative storage even for very wide maps. The
      // DP and its change constraint continue across chunk boundaries.
      if (c % 1024 === 0) {
        offset = c;
        const cols = Math.min(1024, p.cols - c);
        const evidence = rowEvidence(time, values, start, timing, cols, offset);
        if (evidence && evidence.correlation >= Math.max(0.16, 1 / Math.sqrt(cols))) {
          supported += cols;
          ({ sum, missing } = evidence);
        } else {
          sum = missing = null;
        }
      }
      const center = start + phase + c * tx;
      const fixed = padding + (c - offset) * bins;
      const enough = sum && at(center + width / 2) - at(center - width / 2) >= 3 &&
        missing[fixed + half] === missing[fixed - half];
      for (let s = 0; s < states; s++) {
        const dx = (s - radius) / 20;
        const t = center + dx * tx;
        const i = fixed + 2 * (s - radius);
        next[s] = Infinity;
        // Keep the nominal window at dropouts, including all empty pixels.
        if (dx && (!enough || t - width / 2 < start || t + width / 2 > start + timing.row_period_s ||
            missing[Math.max(i, fixed) + half] !== missing[Math.min(i, fixed) - half] ||
            at(t + width / 2) - at(t - width / 2) < 3)) continue;
        const instability = enough ? (sum[i + half] - sum[i - half]) / (2 * half) : 0;
        if (!dx) baseline += instability;
        const cost = instability + (enough ? -0.25 * (flank(i - 20) + flank(i + 20)) + dx * dx : 0);
        for (let j = Math.max(0, s - maxChange); j <= Math.min(states - 1, s + maxChange); j++) {
          const trial = prev[j] + cost + (s - j) * (s - j) / 6;
          if (trial < next[s]) {
            next[s] = trial;
            nextLoss[s] = loss[j] + instability;
            links[c * states + s] = j;
          }
        }
      }
      [prev, next] = [next, prev];
      [loss, nextLoss] = [nextLoss, loss];
    }
    if (!supported) return 0;
    let best = prev.indexOf(Math.min(...prev));
    // Reject marginal fits even when the transition reward improved. Require
    // a drop in mean within-window edge strength (clipped to the range 0–4).
    if (baseline - loss[best] < 0.03 * supported) return supported;
    for (let c = p.cols - 1; c >= 0; c--) {
      out[row * p.cols + c] = (best - radius) / 20 * tx;
      best = links[c * states + best];
    }
    return supported;
  }

  function refine(time, values, params) {
    if (params.step_offsets_s != null) throw new Error("Reset local shifts before refining the fixed timing.");
    const rec = api.reconstruction;
    const p = rec.normalizePhaseWindowParams(params);
    const timing = rec.solvePhaseWindowTiming(p);
    if (timing.window_width_s > (0.95 + 1e-14) * timing.point_period_s) {
      throw new Error("For local tracking, set the window to 95% of the point period or less.");
    }
    const n = p.rows * p.cols;
    if (n > rec.MAX_RECONSTRUCTION_PIXELS) throw new Error("Map exceeds the reconstruction limit.");
    if (!time || time.length !== values?.length || p.cols < 5 || time.length < 6 * n) {
      throw new Error("Local tracking needs at least five columns and six readings per point on average.");
    }
    for (let i = 0; i < time.length; i++) {
      if (!Number.isFinite(time[i]) || !Number.isFinite(values[i]) || (i && time[i] < time[i - 1])) {
        throw new Error("Local tracking needs a finite, time-sorted trace.");
      }
    }
    const out = Array(n).fill(0);
    let supported = 0;
    for (let r = 0; r < p.rows; r++) {
      supported += trackRow(time, values, p, timing, r, out);
    }
    if (supported < n / 2) throw new Error("Weak step pattern. Keep fixed timing or check the point period.");
    if (!out.some(Boolean)) throw new Error("No supported timing shifts. Keep fixed timing.");
    Object.freeze(out);
    rec.solvePhaseWindowTiming({ ...p, step_offsets_s: out });
    return out;
  }

  api.stepTracking = Object.freeze({ refine });
})(typeof window !== "undefined" ? window : globalThis);
