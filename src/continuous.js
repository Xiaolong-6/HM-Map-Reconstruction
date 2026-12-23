(function (root) {
  "use strict";

  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};
  const math = api.math;

  function number(value, name) {
    if (typeof value !== "number" && !(typeof value === "string" && value.trim())) {
      throw new Error(name + " must be finite.");
    }
    return math.finiteNumber(value, name);
  }

  function positive(value, name) {
    const n = number(value, name);
    if (n <= 0) throw new Error(name + " must be positive.");
    return n;
  }

  function dimension(value, name) {
    const n = positive(value, name);
    if (!Number.isInteger(n)) throw new Error(name + " must be an integer.");
    return n;
  }

  function validateSize(rows, cols) {
    if (rows * cols > api.reconstruction.MAX_RECONSTRUCTION_PIXELS) {
      throw new Error("Map size exceeds the 1,000,000-pixel reconstruction limit.");
    }
  }

  function series(value) {
    return Array.isArray(value) || (ArrayBuffer.isView(value) && Number.isInteger(value.length));
  }

  function prepare(input) {
    const p = input || {};
    const rows = dimension(p.rows, "rows");
    const cols = dimension(p.cols, "cols");
    validateSize(rows, cols);
    const start = number(p.start_s, "start_s");
    const period = positive(p.period_s, "period_s");
    const active = positive(p.active_s, "active_s");
    if (active > period) throw new Error("Active duration cannot exceed the line period.");
    if (p.scan_pattern != null && p.scan_pattern !== "same_direction") {
      throw new Error("Continuous lines currently require same-direction scanning.");
    }
    if (p.first_row_ltr != null && typeof p.first_row_ltr !== "boolean") {
      throw new Error("first_row_ltr must be a boolean.");
    }
    const mode = p.drift_mode ?? "fixed";
    const aggregation = p.aggregation ?? "median";
    const unit = p.axis_unit ?? "px";
    if (!["fixed", "manual", "adaptive"].includes(mode)) throw new Error("Invalid drift mode.");
    if (!["median", "mean"].includes(aggregation)) throw new Error("Invalid aggregation.");
    if (!["px", "mm", "µm"].includes(unit)) throw new Error("Invalid axis unit.");
    if (p.offsets_s != null && (!series(p.offsets_s) || p.offsets_s.length !== rows)) {
      throw new Error("offsets_s must contain one offset per line.");
    }
    const offsets = Array(rows).fill(0);
    const starts = Array(rows), ends = Array(rows);
    for (let r = 0; r < rows; r += 1) {
      if (p.offsets_s != null) {
        const offset = number(p.offsets_s[r], "Line " + (r + 1) + " offset");
        if (mode !== "fixed") offsets[r] = offset;
      }
      const a = start + r * period + offsets[r];
      // Express a full-duty line's end on the same lattice as the next
      // start. This also keeps the final right boundary exclusive.
      const b = active === period ? start + (r + 1) * period + offsets[r] : a + active;
      if (!Number.isFinite(a) || !Number.isFinite(b) || !(b > a)) {
        throw new Error("Line timing is outside the available numeric precision.");
      }
      if (r > 0) {
        // Share the edge of touching lines, even when adding two durations
        // and multiplying by the line number differ by a rounding error.
        const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(a), Math.abs(ends[r - 1]), active);
        const gap = a - ends[r - 1];
        if (a <= starts[r - 1] || gap < -tolerance) {
          throw new Error("Active lines overlap or are out of order at line " + (r + 1) + ".");
        }
        if (Math.abs(gap) <= tolerance) ends[r - 1] = a;
      }
      starts[r] = a;
      ends[r] = b;
    }
    const params = Object.freeze({
      rows, cols, scan_pattern: "same_direction", first_row_ltr: p.first_row_ltr ?? true,
      start_s: start, period_s: period, active_s: active,
      drift_mode: mode, offsets_s: Object.freeze(offsets), aggregation,
      width_mm: p.width_mm == null ? null : positive(p.width_mm, "width_mm"),
      height_mm: p.height_mm == null ? null : positive(p.height_mm, "height_mm"),
      axis_unit: unit
    });
    const timing = Object.freeze({
      row_starts_s: Object.freeze(starts), row_ends_s: Object.freeze(ends),
      row_period_s: period, active_s: active, bin_s: active / cols
    });
    return { params, timing };
  }

  function normalizeParams(input) {
    return prepare(input).params;
  }

  function validateTime(time) {
    if (!series(time) || !time.length) throw new Error("Time-series data is missing time values.");
    for (let i = 0; i < time.length; i += 1) {
      if (!Number.isFinite(time[i])) throw new Error("Time values must be finite.");
      if (i && time[i] < time[i - 1]) throw new Error("Time-series data must be sorted by time.");
    }
  }

  // Both the reconstruction and resolution preview consume the same half-open
  // bins. A shared cut index keeps boundary samples, including ties, in one bin.
  function partition(time, timing, cols, writePixel) {
    const rows = timing.row_starts_s.length;
    const rowStats = [];
    const binWidth = timing.active_s / cols;
    let empty = 0, single = 0, used = 0, maxGap = 0;
    for (let r = 0; r < rows; r += 1) {
      const start = timing.row_starts_s[r], end = timing.row_ends_s[r];
      const begin = math.lowerBound(time, math.timeCut(start, binWidth));
      let first = begin, left = start, rowEmpty = 0, rowSingle = 0;
      for (let c = 0; c < cols; c += 1) {
        const right = c + 1 === cols ? end : start + ((c + 1) / cols) * timing.active_s;
        if (!(right > left)) throw new Error("Column duration is below the available numeric precision.");
        let last = first;
        const cut = math.timeCut(right, binWidth);
        while (last < time.length && time[last] < cut) last += 1;
        if (last === first) rowEmpty += 1;
        if (last === first + 1) rowSingle += 1;
        if (writePixel) writePixel(r * cols + c, first, last);
        first = last;
        left = right;
      }
      used += first - begin;
      empty += rowEmpty;
      single += rowSingle;
      if (writePixel) {
        // Count uncovered time at both edges. Flyback never enters the gap metric.
        let previous = start, gap = 0;
        for (let i = begin; i < first; i += 1) {
          gap = Math.max(gap, time[i] - previous);
          previous = Math.max(start, time[i]);
        }
        gap = Math.max(gap, end - previous);
        maxGap = Math.max(maxGap, gap);
        rowStats.push(Object.freeze({ empty: rowEmpty, single: rowSingle, max_gap_s: gap }));
      }
    }
    return { empty, single, used, max_gap_s: maxGap, rows: rowStats };
  }

  function advise(timeS, input, columnsArray) {
    const { params, timing } = prepare(input);
    validateTime(timeS);
    if (!series(columnsArray)) throw new Error("Expected an array of column counts.");
    return Array.from(columnsArray, function (candidate) {
      const cols = dimension(candidate, "cols");
      validateSize(params.rows, cols);
      const total = params.rows * cols;
      const stats = partition(timeS, timing, cols);
      return { cols, empty: stats.empty, single: stats.single, total, mean_count: stats.used / total };
    });
  }

  function reconstruct(data, signalName, input) {
    const { params, timing } = prepare(input);
    const { rows, cols } = params;
    if (!data || !data.signals || !Object.prototype.hasOwnProperty.call(data.signals, signalName)) {
      throw new Error("Unknown signal " + JSON.stringify(signalName) + ".");
    }
    const time = data.timeS || data.time_s;
    const signal = data.signals[signalName];
    validateTime(time);
    if (!series(signal) || signal.length !== time.length) {
      throw new Error("Time and signal must have the same length.");
    }
    for (let i = 0; i < signal.length; i += 1) {
      if (!Number.isFinite(signal[i])) throw new Error("Signal values must be finite.");
    }
    const values = new Float64Array(rows * cols).fill(NaN);
    const counts = new Int32Array(rows * cols);
    const aggregate = params.aggregation === "median" ? math.median : math.mean;
    const stats = partition(time, timing, cols, function (index, first, last) {
      const n = last - first;
      counts[index] = n;
      if (n === 1) values[index] = signal[first];
      if (n > 1) values[index] = aggregate(signal.slice(first, last));
    });
    const oriented = api.reconstruction.applyScanOrientation(
      values, counts, rows, cols, params.scan_pattern, params.first_row_ltr
    );
    const qc = Object.freeze({
      empty: stats.empty, single: stats.single, median_count: math.median(counts),
      max_gap_s: stats.max_gap_s, rows: Object.freeze(stats.rows)
    });
    const warnings = [];
    if (qc.empty) warnings.push(qc.empty + " empty pixels remain missing.");
    if (qc.single) warnings.push(qc.single + " pixels contain only one sample.");
    return Object.freeze({
      rows, cols, values: oriented.values, sample_counts: oriented.sample_counts,
      timing, qc, warnings: Object.freeze(warnings), method: "continuous_line"
    });
  }

  api.continuous = Object.freeze({ normalizeParams, reconstruct, advise });
})(typeof window !== "undefined" ? window : globalThis);
