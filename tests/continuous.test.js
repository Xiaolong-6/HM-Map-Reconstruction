const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/shared.js");
require("../src/reconstruction.js");
require("../src/continuous.js");

const api = globalThis.MapReconstructionWeb;
const lines = api.continuous;
const base = { rows: 2, cols: 2, start_s: 1, period_s: 3, active_s: 2 };
const trace = {
  timeS: Float64Array.from([0, 1, 1.125, 1.875, 2, 2, 3, 3.8, 4.25, 5, 6]),
  signals: { I: Float64Array.from([-100, 2, 3, 10, 7, 9, -100, -100, 13, 17, -100]) }
};

test("continuous bins use actual timestamps, keep ties together and discard return samples", () => {
  const result = lines.reconstruct(trace, "I", base);
  assert.equal(result.method, "continuous_line");
  assert.deepEqual(Array.from(result.values), [3, 8, 13, 17]);
  assert.deepEqual(Array.from(result.sample_counts), [3, 2, 1, 1]);
  assert.deepEqual(result.timing.row_starts_s, [1, 4]);
  assert.deepEqual(result.timing.row_ends_s, [3, 6]);
  assert.equal(result.qc.median_count, 1.5);
  assert.equal(result.qc.max_gap_s, 1);
  assert.equal(result.qc.single, 2);
  assert.equal(result.qc.empty, 0);
  const rtl = lines.reconstruct(trace, "I", { ...base, first_row_ltr: false, aggregation: "mean" });
  assert.deepEqual(Array.from(rtl.values), [8, 5, 17, 13]);
  assert.deepEqual(Array.from(rtl.sample_counts), [2, 3, 1, 1]);
  assert.deepEqual(rtl.qc, result.qc);
});

test("gaps include active edges and missed lines without filling from outside", () => {
  const time = [0.999, 2.75, 3, 3.5, 6, 6.99, 7, 8, 9];
  const result = lines.reconstruct({ time_s: time, signals: { I: time } }, "I", { ...base, rows: 3 });
  assert.deepEqual(Array.from(result.values), [NaN, 2.75, NaN, NaN, 7, 8]);
  assert.deepEqual(Array.from(result.sample_counts), [0, 1, 0, 0, 1, 1]);
  assert.deepEqual(result.qc, {
    empty: 3, single: 3, median_count: 0.5, max_gap_s: 2,
    rows: [
      { empty: 1, single: 1, max_gap_s: 1.75 },
      { empty: 2, single: 0, max_gap_s: 2 },
      { empty: 0, single: 2, max_gap_s: 1 }
    ]
  });
});

test("manual and adaptive offsets are copied, applied once, and survive JSON round-trip", () => {
  const time = [1, 1.25, 2.25, 3.25, 3.75, 4.75, 5.75, 7.49, 7.5, 8.5, 9.5];
  for (const drift_mode of ["manual", "adaptive"]) {
    const offsets = Float64Array.from([0.25, -0.25, 0.5]);
    const params = lines.normalizeParams({
      ...base, rows: 3, offsets_s: offsets, drift_mode, width_mm: 3, axis_unit: "µm"
    });
    offsets[1] = 100;
    assert.deepEqual(params.offsets_s, [0.25, -0.25, 0.5]);
    assert.equal(params.height_mm, null);
    const saved = JSON.parse(JSON.stringify(params));
    const result = lines.reconstruct({ timeS: time, signals: { I: time } }, "I", saved);
    assert.deepEqual(result.timing.row_starts_s, [1.25, 3.75, 7.5]);
    assert.deepEqual(Array.from(result.values), [1.25, 2.25, 3.75, 4.75, 7.5, 8.5]);
    assert.equal(lines.advise(time, saved, [2])[0].mean_count, 1);
  }
  assert.deepEqual(lines.normalizeParams({ ...base, offsets_s: [0.25, -0.5] }).offsets_s, [0, 0]);
});

test("column advice counts the same measurements as reconstruction for every candidate", () => {
  const advice = lines.advise(trace.timeS, base, [1, 2, 4]);
  assert.deepEqual(advice, [
    { cols: 1, empty: 0, single: 0, total: 2, mean_count: 3.5 },
    { cols: 2, empty: 0, single: 2, total: 4, mean_count: 1.75 },
    { cols: 4, empty: 3, single: 3, total: 8, mean_count: 0.875 }
  ]);
  for (const item of advice) {
    const map = lines.reconstruct(trace, "I", { ...base, cols: item.cols });
    assert.equal(item.empty, map.qc.empty);
    assert.equal(item.single, map.qc.single);
    assert.equal(item.mean_count * item.total, map.sample_counts.reduce((a, b) => a + b));
  }
});

test("touching decimal lines neither double-count nor omit a shared timestamp", () => {
  const time = Array.from({ length: 31 }, (_, i) => i * 0.1);
  const params = { rows: 30, cols: 1, start_s: 0, period_s: 0.1, active_s: 0.1 };
  const map = lines.reconstruct({ timeS: time, signals: { I: time } }, "I", params);
  assert.deepEqual(Array.from(map.values), time.slice(0, -1));
  assert.deepEqual(Array.from(map.sample_counts), Array(30).fill(1));
});

test("constant speed agrees with full-width Phase Window on a shared exact lattice", () => {
  const pointParams = {
    rows: 2, cols: 2, row_a_s: 1, row_b_s: 4, rows_apart: 1, row_offset: 0,
    point_a_s: 1.5, point_b_s: 2.5, points_apart: 1, x_period_offset: 0, x_phase_fraction: 0.5,
    window_mode: "fraction", window_fraction: 1
  };
  for (const aggregation of ["mean", "median"]) {
    const reference = api.reconstruction.reconstructPhaseWindow(trace, "I", { ...pointParams, aggregation });
    const map = lines.reconstruct(trace, "I", { ...base, aggregation });
    assert.deepEqual(map.values, reference.values);
    assert.deepEqual(map.sample_counts, reference.sample_counts);
  }
});

test("80 × 80 continuous linear gradients survive uneven sampling and strong flyback signals", () => {
  const params = { rows: 80, cols: 80, start_s: 0.5, period_s: 5, active_s: 4 };
  const time = [], signal = [], expected = [];
  for (let r = 0; r < 80; r += 1) {
    const start = 0.5 + r * 5;
    for (let c = 0; c < 80; c += 1) {
      for (const phase of [0.02, 0.21, 0.83]) {
        time.push(start + (c + phase) / 20);
        signal.push(r * 100 + c + phase);
      }
      expected.push(r * 100 + c + 0.21);
    }
    time.push(start + 4, start + 4.25);
    signal.push(-1e6, -1e6);
  }
  const result = lines.reconstruct({ timeS: time, signals: { I: signal } }, "I", params);
  assert.deepEqual(Array.from(result.values), expected);
  assert.deepEqual(Array.from(result.sample_counts), Array(6400).fill(3));
  assert.equal(result.qc.empty, 0);
  assert.equal(result.qc.single, 0);
  assert.equal(result.qc.median_count, 3);
});

test("continuous input validation rejects unsafe geometry, overlaps and malformed traces", () => {
  for (const change of [
    { rows: 0 }, { cols: 0.5 }, { cols: 500001 }, { start_s: null }, { start_s: Infinity },
    { period_s: 0 }, { active_s: -1 }, { active_s: 4 }, { width_mm: 0 }, { height_mm: NaN },
    { axis_unit: "cm" }, { drift_mode: "free" }, { aggregation: "sum" }, { scan_pattern: "serpentine" },
    { offsets_s: [1] }, { offsets_s: [NaN, 0] }, { drift_mode: "manual", offsets_s: [0, -1.01] }
  ]) assert.throws(() => lines.normalizeParams({ ...base, ...change }));
  assert.throws(() => lines.advise(trace.timeS, base, [500001]), /limit/);
  assert.throws(() => lines.advise([0, 2, 1], base, [1]), /sorted/);
  assert.throws(() => lines.reconstruct(trace, "V", base), /Unknown signal/);
  for (const [timeS, I] of [
    [[], []], [[0, 1], [1]], [[0, 1], [0, Infinity]], [[NaN], [1]], [[1, 0], [1, 0]]
  ]) assert.throws(() => lines.reconstruct({ timeS, signals: { I } }, "I", base));
});
