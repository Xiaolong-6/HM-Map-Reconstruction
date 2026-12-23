(function (root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};

  function formatGeneral(value, precision) {
    const number = Number(value);
    if (Number.isNaN(number)) return "nan";
    if (number === Infinity) return "inf";
    if (number === -Infinity) return "-inf";
    if (number === 0) return "0";
    const p = Math.max(1, Number(precision) || 12);
    const exponent = Math.floor(Math.log10(Math.abs(number)));
    if (exponent < -4 || exponent >= p) {
      const parts = number.toExponential(p - 1).split("e");
      const mantissa = parts[0].replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
      const expNumber = Number(parts[1]);
      return mantissa + "e" + (expNumber >= 0 ? "+" : "-") +
        String(Math.abs(expNumber)).padStart(2, "0");
    }
    const decimals = Math.max(0, p - exponent - 1);
    return number.toFixed(decimals).replace(/(\.\d*?[1-9])0+$|\.0+$/, "$1");
  }

  function matrixCsv(values, rows, cols) {
    const r = Number(rows), c = Number(cols);
    if (!Number.isInteger(r) || r <= 0 || !Number.isInteger(c) || c <= 0) {
      throw new Error("Map export requires positive integer rows and columns.");
    }
    if (!values || values.length !== r * c) {
      throw new Error("Map export dimensions do not match the value array.");
    }
    const lines = [];
    for (let row = 0; row < r; row += 1) {
      const cells = [];
      for (let col = 0; col < c; col += 1) {
        cells.push(formatGeneral(values[row * c + col], 12));
      }
      lines.push(cells.join(","));
    }
    return lines.join("\n") + "\n";
  }

  // Keep the map matrix compatible with numeric readers. A separate table
  // records the exact accepted intervals in acquisition order, before display flips.
  function lineTimingCsv(params, result) {
    if (!result || result.method !== "continuous_line" || !params ||
        result.rows !== params.rows || result.cols !== params.cols) {
      throw new Error("Line timing export requires a matching continuous line reconstruction.");
    }
    const { row_starts_s, row_ends_s } = result.timing;
    const lines = [
      "row_index_0,start_s,end_exclusive_s,offset_s,gap_to_next_s,samples,empty_pixels,single_sample_pixels,max_gap_s",
    ];
    for (let r = 0; r < result.rows; r += 1) {
      const gap = r + 1 < result.rows ? row_starts_s[r + 1] - row_ends_s[r] : "";
      const qc = result.qc.rows[r];
      let samples = 0;
      for (let c = 0; c < result.cols; c += 1) samples += result.sample_counts[r * result.cols + c];
      lines.push([r, row_starts_s[r], row_ends_s[r], params.offsets_s[r], gap, samples,
        qc.empty, qc.single, qc.max_gap_s].join(","));
    }
    return lines.join("\n") + "\n";
  }

  function stepTimingCsv(params, result) {
    if (!result || result.method !== "dual_offset_phase_window" || !params ||
        result.rows !== params.rows || result.cols !== params.cols) {
      throw new Error("Step timing export requires a matching Phase Window reconstruction.");
    }
    const timing = result.timing, shifts = timing.step_offsets_s;
    const lines = [
      "row_index_0,acquired_col_index_0,display_col_index_0,fixed_center_s,offset_s,center_s,start_s,end_exclusive_s,samples",
    ];
    const bounds = [0, 0];
    for (let r = 0; r < result.rows; r++) {
      const reverse = (params.first_row_ltr === false) !== (params.scan_pattern === "serpentine" && r % 2 === 1);
      const first = timing.row0_s + r * timing.row_period_s + timing.first_window_center_phase_s;
      for (let c = 0; c < result.cols; c++) {
        const col = reverse ? result.cols - c - 1 : c;
        const fixed = first + c * timing.point_period_s;
        const shift = shifts ? shifts[r * result.cols + c] : 0;
        api.reconstruction.phaseInterval(params, timing, r, c, bounds, 0);
        lines.push([r, c, col, fixed, shift, fixed + shift, bounds[0], bounds[1],
          result.sample_counts[r * result.cols + col]].join(","));
      }
    }
    return lines.join("\n") + "\n";
  }

  function preparedCsv(prepared, rawValues) {
    if (!prepared || !rawValues || prepared.time_s.length !== rawValues.length) {
      throw new Error("Prepared export requires matching raw and prepared arrays.");
    }
    const signal = prepared.source_signal;
    const hasBaseline = prepared.baseline != null;
    const header = ["Elapsed_s", "Raw_" + signal];
    if (hasBaseline) header.push("Baseline_" + signal);
    header.push("Prepared_" + signal);
    const lines = [header.join(",")];
    for (let index = 0; index < prepared.time_s.length; index += 1) {
      const row = [
        formatGeneral(prepared.time_s[index], 12),
        formatGeneral(rawValues[index], 12),
      ];
      if (hasBaseline) row.push(formatGeneral(prepared.baseline[index], 12));
      row.push(formatGeneral(prepared.values[index], 12));
      lines.push(row.join(","));
    }
    return lines.join("\n") + "\n";
  }

  function preparationToDict(config) {
    const current = config || {};
    const regions = (current.manual_dark_regions || []).map(region => ({
      start_s: Number(region.start_s),
      end_s: Number(region.end_s),
    }));
    return {
      mode: current.dark_correction_mode,
      dark_correction: {
        mode: current.dark_correction_mode,
        quantile: Number(current.rolling_quantile) * 100,
        window_s: Number(current.rolling_window_s),
        trend: current.rolling_trend,
        manual_regions: regions,
        manual_region_fit: current.manual_region_fit,
      },
      constant_baseline: Number(current.constant_baseline),
      manual_region_fit: current.manual_region_fit,
      manual_regions: regions,
      rolling_quantile: Number(current.rolling_quantile),
      rolling_window_s: Number(current.rolling_window_s),
      rolling_trend: current.rolling_trend,
      response_direction: current.response_direction,
      value_gate: current.value_gate_enabled
        ? { min: Number(current.value_gate_min), max: Number(current.value_gate_max) }
        : null,
      output_convention: current.output_convention,
      baseline_model: current.dark_correction_mode,
      apply_baseline: Boolean(current.apply_baseline),
      invert_signal: Boolean(current.invert_signal),
    };
  }

  function processedMetadata(options) {
    const current = options || {};
    const metadata = {
      source_signal: current.signal,
      source_physical_unit: current.scientificUnit || "",
      raw_physical_unit: current.scientificUnit || "",
      display_unit: current.rawDisplayUnit ? current.rawDisplayUnit.unit : "",
      display_scale: current.rawDisplayUnit ? current.rawDisplayUnit.scale : 1,
      signal_preparation: preparationToDict(current.preparation),
      prepared_metadata: current.preparedMetadata || {},
      baseline_used_si: current.processed ? current.processed.baseline_used : null,
      processing: current.processing || {},
      processing_warnings: current.processed ? Array.from(current.processed.warnings || []) : [],
      value_label: current.processed ? current.processed.value_label : "",
      dimensionless: Boolean(current.processed && current.processed.is_dimensionless),
      display_color_limits: current.displayColorLimits || null,
    };
    if (current.method === "continuous_line") {
      const p = current.params;
      metadata.reconstruction = {
        method: current.method,
        ...p,
        offsets_s: Array.from(p.offsets_s),
        bin_s: p.active_s / p.cols,
        pitch_x_mm: p.width_mm == null ? null : p.width_mm / p.cols,
        pitch_y_mm: p.height_mm == null ? null : p.height_mm / p.rows,
        position_model: "Uniform speed over each half-open active line interval",
        coordinates: "Bin centers at (index + 0.5) × pitch in the unflipped matrix, zero-based indices",
        flip_y_display: Boolean(current.flipY),
        qc: current.result ? current.result.qc : null,
        warnings: current.result ? Array.from(current.result.warnings || []) : [],
      };
    } else if (current.method === "dual_offset_phase_window" && current.params?.step_offsets_s) {
      metadata.reconstruction = {
        method: current.method,
        ...current.params,
        step_offsets_s: Array.from(current.params.step_offsets_s),
        step_offset_order: "Acquisition order, row by row, before scan orientation",
        flip_y_display: Boolean(current.flipY),
      };
    }
    return metadata;
  }

  function median(values) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function titleWords(value) {
    return String(value || "")
      .replaceAll("_", " ")
      .replace(/\b\w/g, character => character.toUpperCase());
  }

  function formatDuration(seconds) {
    const value = Number(seconds);
    return Math.abs(value) < 0.1
      ? (value * 1000).toFixed(1) + " ms"
      : value.toFixed(4) + " s";
  }

  function formatPhase(fraction, period) {
    const percent = (Number(fraction) * 100).toFixed(1) + " %";
    return period == null
      ? percent
      : percent + " (" + formatDuration(Number(fraction) * Number(period)) + ")";
  }

  function valueWithUnit(value, unit) {
    return formatGeneral(value, 6) + (unit ? " " + unit : "");
  }

  function processingLines(config, sourceUnit) {
    const current = config || {};
    const valueNames = { raw: "Raw signed", absolute: "Absolute value", negate: "Negate", custom: "Custom expression" };
    const baselineNames = {
      none: "None", manual: "Manual", mean: "Mean", median: "Median",
      minimum: "Minimum", maximum: "Maximum", percentile: "Percentile",
    };
    const normalizationNames = {
      none: "None", max_magnitude: "Max magnitude", min_max: "Min-max", reference: "Reference",
    };
    const colorNames = { auto: "Auto data range", percentile: "Percentile", manual: "Manual" };
    const lines = [
      "Value: " + (valueNames[current.transform] || current.transform),
      "Baseline: " + (baselineNames[current.baseline_mode] || current.baseline_mode),
    ];
    if (current.baseline_mode === "manual" && current.baseline_value != null) {
      lines.push("Baseline value: " + valueWithUnit(current.baseline_value, sourceUnit));
    } else if (current.baseline_mode === "percentile") {
      lines.push("Baseline percentile: " + formatGeneral(current.baseline_percentile, 6) + "%");
    }
    lines.push("Normalization: " + (normalizationNames[current.normalization] || current.normalization));
    if (current.normalization === "reference" && current.normalization_reference != null) {
      lines.push("Normalization reference: " + valueWithUnit(
        current.normalization_reference,
        current.transform === "custom" ? "" : sourceUnit,
      ));
    }
    lines.push("Scale: " + (current.value_scale === "log10" ? "Log10" : "Linear"));
    lines.push("Color limits: " + (colorNames[current.color_range_mode] || current.color_range_mode));
    if (current.color_range_mode === "percentile") {
      lines.push("Low percentile: " + formatGeneral(current.percentile_low, 6) + "%");
      lines.push("High percentile: " + formatGeneral(current.percentile_high, 6) + "%");
    } else if (current.color_range_mode === "manual") {
      const unit = current.transform === "custom" ||
        current.normalization !== "none" ||
        current.value_scale === "log10" ? "" : sourceUnit;
      if (current.color_min != null) lines.push("Color minimum: " + valueWithUnit(current.color_min, unit));
      if (current.color_max != null) lines.push("Color maximum: " + valueWithUnit(current.color_max, unit));
    }
    if (current.transform === "custom") lines.push("f(x): " + current.custom_expression);
    return lines;
  }

  function lineRegistrationLines(params) {
    const lines = [
      "Registration",
      "------------",
      "Method: Continuous Line",
      "Position model: Uniform speed within each active interval [start, end)",
      "Nominal first start: " + params.start_s + " s",
      "Nominal line period: " + params.period_s + " s",
      "Active duration: " + params.active_s + " s",
      "Nominal excluded time / line: " + formatGeneral(params.period_s - params.active_s, 12) + " s",
      "Bin duration: " + formatGeneral(params.active_s / params.cols, 12) + " s",
      "Drift correction: " + titleWords(params.drift_mode),
      "Axis unit: " + params.axis_unit,
    ];
    if (params.width_mm != null) {
      lines.push("Width: " + params.width_mm + " mm", "X pitch: " + formatGeneral(params.width_mm / params.cols) + " mm");
    }
    if (params.height_mm != null) {
      lines.push("Height: " + params.height_mm + " mm", "Y pitch: " + formatGeneral(params.height_mm / params.rows) + " mm");
    }
    if (params.drift_mode !== "fixed" && params.offsets_s) {
      lines.push("Line offsets in acquisition order (s): " + params.offsets_s.join(", "));
    }
    return lines;
  }

  function parameterSummary(options) {
    const o = options || {};
    const source = o.source;
    const result = o.result;
    const processed = o.processed;
    const params = o.params || {};
    const preparation = o.preparation || {};
    const processing = o.processing || {};
    const continuous = o.method === "continuous_line";
    const timing = result && !continuous ? result.timing : null;
    const sourceUnit = o.scientificUnit || "";
    const rows = Number(params.rows || 0), cols = Number(params.cols || 0);
    const geometry = rows && cols ? rows + " × " + cols : "—";
    const legacy = o.method === "dual_offset";
    const aggregation = legacy ? (params.use_median ? "median" : "mean") : (params.aggregation || "median");
    const rowPeriod = timing ? Number(timing.row_period_s).toFixed(4) + " s" : "—";
    const pointPeriod = timing ? Number(timing.point_period_s).toFixed(4) + " s" : "—";
    const rowSlack = timing
      ? (Number(timing.row_period_s) - cols * Number(timing.point_period_s)).toFixed(3) + " s"
      : "—";

    let valid = "—", medianSamples = "—";
    const warnings = [];
    if (result) {
      let finiteCount = 0;
      const samples = [];
      for (let index = 0; index < result.values.length; index += 1) {
        if (Number.isFinite(result.values[index])) {
          finiteCount += 1;
          samples.push(Number(result.sample_counts[index]));
        }
      }
      valid = Math.round(100 * finiteCount / result.values.length) + " %";
      medianSamples = formatGeneral(continuous && result.qc ? result.qc.median_count : median(samples), 3);
      warnings.push(...Array.from(result.warnings || []));
    }
    if (processed) warnings.push(...Array.from(processed.warnings || []));

    const sampleCount = source ? String(source.sampleCount) : "—";
    const elapsed = source && source.timeS.length
      ? Number(source.timeS[0]).toFixed(3) + " - " +
        Number(source.timeS[source.timeS.length - 1]).toFixed(3) + " s"
      : "—";

    const registration = continuous ? lineRegistrationLines(params) : [
      "Registration",
      "------------",
      "Method: " + (legacy ? "Dual Offset (Legacy)" : "Dual Offset — Phase Window"),
      "YA: " + Number(params.row_a_s || 0).toFixed(3) + " s",
      "YB: " + Number(params.row_b_s || 0).toFixed(3) + " s",
      "Rows apart: " + (params.rows_apart == null ? "—" : params.rows_apart),
      "Row period: " + rowPeriod,
      "Row offset: " + (params.row_offset == null ? "—" : params.row_offset),
    ];
    if (legacy) {
      registration.push(
        "XA: " + Number(params.point_a_s || 0).toFixed(3) + " s",
        "XB: " + Number(params.point_b_s || 0).toFixed(3) + " s",
        "Points apart: " + (params.points_apart == null ? "—" : params.points_apart),
        "Point period: " + pointPeriod,
        "Point offset: " + (params.point_offset == null ? "—" : params.point_offset),
        "Unused / row: " + rowSlack,
      );
    } else if (!continuous) {
      registration.push(
        "Y phase: " + formatPhase(params.y_phase_fraction || 0, timing ? timing.row_period_s : null),
        "XA: " + Number(params.point_a_s || 0).toFixed(3) + " s",
        "XB: " + Number(params.point_b_s || 0).toFixed(3) + " s",
        "Points apart: " + (params.points_apart == null ? "—" : params.points_apart),
        "Point period: " + pointPeriod,
        "X offset: " + (params.x_period_offset == null ? "—" : params.x_period_offset),
        "X phase: " + formatPhase(params.x_phase_fraction || 0, timing ? timing.point_period_s : null),
        "Window mode: " + (params.window_mode === "fixed_duration" ? "Fixed duration" : "Fraction of point period"),
        "Window width: " + (params.window_mode === "fixed_duration"
          ? formatDuration(params.window_duration_s || 0)
          : formatPhase(params.window_fraction || 0, timing ? timing.point_period_s : null)),
        "Aggregation: " + titleWords(aggregation),
        "Point-train slack / row: " + rowSlack,
      );
      if (params.step_offsets_s) {
        let min = Infinity, max = -Infinity;
        for (const shift of params.step_offsets_s) {
          min = Math.min(min, shift);
          max = Math.max(max, shift);
        }
        registration.push(
          "Per-point timing offsets in acquisition order (s): " + formatGeneral(min) + " to " + formatGeneral(max),
          "The project and Step timing CSV retain the individual window corrections.",
        );
      }
    }

    const prepLines = [
      "Mode: " + titleWords(preparation.dark_correction_mode),
      "Output convention: " + titleWords(preparation.output_convention),
    ];
    if (preparation.dark_correction_mode === "constant") {
      prepLines.push("Constant baseline: " + valueWithUnit(preparation.constant_baseline, sourceUnit));
    } else if (preparation.dark_correction_mode === "manual_regions") {
      prepLines.push("Manual regions: " + (preparation.manual_dark_regions || []).length);
      prepLines.push("Manual fit: " + titleWords(preparation.manual_region_fit));
    } else if (preparation.dark_correction_mode === "rolling_quantile") {
      prepLines.push("Response direction: " + titleWords(preparation.response_direction) + " photocurrent");
      prepLines.push("Quantile: " + (Number(preparation.rolling_quantile) * 100).toFixed(1) + " %");
      prepLines.push("Window: " + formatGeneral(preparation.rolling_window_s, 4) + " s");
      prepLines.push("Trend: " + titleWords(preparation.rolling_trend));
    }

    const lines = [
      "Map Reconstruction Parameters",
      "============================",
      "",
      "Source",
      "------",
      "File: " + (o.originalFilename || "map.csv"),
      "Signal: " + (o.signal || ""),
      "Samples: " + sampleCount,
      "Elapsed time: " + elapsed,
      "",
      "Signal Preparation",
      "------------------",
      ...prepLines,
      "",
      "Geometry",
      "--------",
      "Rows × columns: " + geometry,
      "Scan pattern: " + titleWords(params.scan_pattern),
      "First row: " + (params.first_row_ltr ? "L -> R" : "R -> L"),
      "Aggregation: " + titleWords(aggregation),
      "Flip Y display: " + (o.flipY ? "Yes" : "No"),
      "",
      ...registration,
      "",
      "Processing",
      "----------",
      ...processingLines(processing, sourceUnit),
      "",
      "QC",
      "--",
      "Valid pixels: " + valid,
      "Median samples / pixel: " + medianSamples,
      ...(continuous && result && result.qc ? [
        "Empty pixels: " + result.qc.empty,
        "Single-sample pixels: " + result.qc.single,
        "Largest gap within an active line: " + formatGeneral(result.qc.max_gap_s, 12) + " s",
      ] : []),
      "Warnings: " + (warnings.length ? warnings.join(" | ") : "None"),
    ];
    if (result && !processed) lines.push("", "Processed map unavailable; raw reconstruction retained.");
    else if (result && processed && !Array.from(processed.values).some(Number.isFinite)) {
      lines.push("", "No finite processed values; raw reconstruction retained.");
    }
    return lines.join("\n") + "\n";
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function htmlReport(options) {
    const current = options || {};
    const figures = (current.figures || []).map(figure =>
      "<figure>" +
      '<img src="' + String(figure.dataUri || "") + '" alt="' + escapeHtml(figure.alt || figure.title || "") + '">' +
      "<figcaption>" + escapeHtml(figure.title || "") + "</figcaption>" +
      "</figure>"
    ).join("\n");
    return "<!doctype html>\n" +
      '<html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      "<title>Map Reconstruction Report</title><style>" +
      "body{max-width:1180px;margin:2rem auto;padding:0 1rem;color:#172033;background:#fff;font:16px/1.45 system-ui,sans-serif}" +
      "h1{margin-bottom:.2rem}.note{color:#4b5563}" +
      "pre{overflow-x:auto;padding:1rem;border:1px solid #d1d5db;border-radius:6px;background:#f8fafc;white-space:pre-wrap}" +
      ".figures{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:1.25rem}" +
      "figure{margin:0;padding:.75rem;border:1px solid #d1d5db;border-radius:6px;background:#fff}" +
      "img{display:block;width:100%;height:auto}figcaption{margin-top:.5rem;font-weight:600}" +
      "</style></head><body>" +
      "<h1>Map Reconstruction Report</h1>" +
      '<p class="note">Self-contained HTML export. Figures show the current scientific views.</p>' +
      "<h2>Reproducibility and QC summary</h2><pre>" + escapeHtml(current.summary || "") + "</pre>" +
      '<h2>Current views</h2><section class="figures">' + figures + "</section>" +
      "</body></html>\n";
  }

  api.exporting = Object.freeze({
    formatGeneral,
    matrixCsv,
    lineTimingCsv,
    stepTimingCsv,
    preparedCsv,
    preparationToDict,
    processedMetadata,
    parameterSummary,
    htmlReport,
  });
})(typeof window !== "undefined" ? window : globalThis);
