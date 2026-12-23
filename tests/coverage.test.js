const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/shared.js");
require("../src/reconstruction.js");
require("../src/continuous.js");
require("../src/coverage.js");

const api = globalThis.MapReconstructionWeb;
const { analyze, preview } = api.coverage;

function stepParams(rows, cols, overrides = {}) {
  return api.reconstruction.normalizePhaseWindowParams({
    rows, cols, row_a_s: 0, row_b_s: cols + 1, rows_apart: 1, row_offset: 0,
    point_a_s: 0, point_b_s: 1, points_apart: 1,
    x_period_offset: 0, x_phase_fraction: 0.5, window_fraction: 1, ...overrides
  });
}

function inspect(params, times, readings = times) {
  const timeS = Float64Array.from(times);
  const data = { timeS, signals: { I: Float64Array.from(readings) } };
  const run = params.active_s != null ? api.continuous.reconstruct : api.reconstruction.reconstructPhaseWindow;
  const map = run(data, "I", params);
  const counts = map.sample_counts.slice(), values = map.values.slice();
  const report = analyze(timeS, params, map);
  assert.deepEqual(map.sample_counts, counts);
  assert.deepEqual(map.values, values);
  return { map, report };
}

for (const mode of ["step", "continuous"]) {
  const paramsFor = (rows, cols) => mode === "step" ? stepParams(rows, cols)
    : api.continuous.normalizeParams({ rows, cols, start_s: 0, period_s: cols + 1, active_s: cols });

  test(mode + " separates fully missed, partially measured and out-of-trace rows", () => {
    // The sample at 7.3 s is in the return interval, outside either adjacent row.
    const { map, report } = inspect(paramsFor(5, 3), [5, 5.75, 7.3, 12.25, 14.125], [-2, 2, 90, 4, 6]);
    assert.deepEqual(Array.from(report.missing), [0, 1, 2, 3, 5, 6, 7, 8, 10, 12, 13, 14]);
    assert.deepEqual(report.fullRows, [0, 2, 4]);
    assert.equal(report.partialRows, 2);
    assert.equal(report.outsideRows, 2);
    assert.equal(report.outside, 7);
    assert.equal(report.recoverable, 0);
    assert.equal(map.values[4], 0);
    assert.equal(map.sample_counts[4], 2);
    assert.deepEqual(report.detail(3), {
      row: 1, col: 0, start: 4, end: 5, before: null, after: 5, outside: true, widerCount: 0
    });
    assert.deepEqual(report.detail(5), {
      row: 1, col: 2, start: 6, end: 7, before: 5.75, after: 7.3, outside: false, widerCount: 0
    });
    assert.equal(report.detail(6).outside, false);
    assert.equal(report.detail(12).after, null);
    assert.equal(report.detail(12).outside, true);
  });

  test(mode + " previews only bounded gaps within a row and keeps measured zeros and counts", () => {
    // The tail of row 0 and head of row 1 form a short gap only if flattened.
    const { map } = inspect(paramsFor(4, 9),
      [1.5, 3.5, 7.5, 11.5, 16.5, 30.5, 34.5], [0, 4, 12, 18, 28, -8, 0]);
    const counts = map.sample_counts.slice(), original = map.values.slice();
    const off = preview(map, 0);
    assert.equal(off.estimated, 0);
    assert.deepEqual(off.values, original);
    const small = preview(map, 1);
    assert.equal(small.estimated, 1);
    assert.equal(small.values[2], 2);
    assert.ok(Number.isNaN(small.values[4]));
    const medium = preview(map, 3);
    assert.equal(medium.estimated, 7);
    assert.deepEqual(Array.from(medium.values.slice(0, 9)), [NaN, 0, 2, 4, 6, 8, 10, 12, NaN]);
    assert.deepEqual(Array.from(medium.values.slice(9, 18)), [NaN, 18, NaN, NaN, NaN, NaN, 28, NaN, NaN]);
    const large = preview(map, 5);
    assert.equal(large.estimated, 11);
    assert.ok(Number.isNaN(large.values[8]) && Number.isNaN(large.values[9]));
    for (let i = 0; i < 6; i++) assert.ok(Math.abs(large.values[10 + i] - (18 + 2 * i)) < 1e-12);
    assert.deepEqual(Array.from(large.values.slice(18, 27)), Array(9).fill(NaN));
    assert.deepEqual(Array.from(large.values.slice(27)), [-8, -6, -4, -2, 0, NaN, NaN, NaN, NaN]);
    assert.deepEqual(map.values, original);
    assert.deepEqual(map.sample_counts, counts);
    assert.throws(() => preview(map, 2), /unsupported/i);
  });
}

test("reversed continuous intervals track per-line offsets and exclude exact right edges", () => {
  const params = api.continuous.normalizeParams({
    rows: 2, cols: 4, start_s: 0.1, period_s: 1, active_s: 0.8, first_row_ltr: false,
    drift_mode: "manual", offsets_s: [0, 0.025]
  });
  const { report } = inspect(params, [0.1, 0.3, 0.7, 0.9, 1.125, 1.325, 1.725, 1.925]);
  assert.deepEqual(Array.from(report.missing), [1, 5]);
  assert.equal(report.recoverable, 0);
  for (const [index, start, before, after] of [[1, 0.5, 0.3, 0.7], [5, 1.525, 1.325, 1.725]]) {
    const detail = report.detail(index);
    assert.equal(detail.col, 1);
    assert.ok(Math.abs(detail.start - start) < 1e-12);
    assert.ok(Math.abs(detail.end - after) < 1e-12);
    assert.equal(detail.before, before);
    assert.equal(detail.after, after);
  }
});

test("serpentine step diagnostics count wider readings on the correct acquisition interval", () => {
  const params = stepParams(3, 4, {
    row_a_s: 1.35, row_b_s: 2.35, row_offset: 1, y_phase_fraction: 0.25,
    point_a_s: 4.125, point_b_s: 4.925, points_apart: 4,
    scan_pattern: "serpentine", first_row_ltr: false, window_fraction: 0.5
  });
  const time = [0.1, 0.1, 0.3, 0.4, 0.6, 0.8, 1.1, 1.4, 1.6, 1.8, 2.4, 2.6, 2.8];
  const { map, report } = inspect(params, time);
  assert.deepEqual(Array.from(report.missing), [3, 4, 11]);
  assert.equal(report.recoverable, 2);
  const wider = inspect({ ...params, window_fraction: 1 }, time);
  assert.deepEqual(Array.from(wider.report.missing), [11]);
  for (const [row, index, col, n] of [[0, 3, 3, 2], [1, 4, 0, 1], [2, 11, 3, 0]]) {
    const detail = report.detail(index);
    assert.equal(detail.row, row);
    assert.equal(detail.col, col);
    assert.ok(Math.abs(detail.start - (row + 0.15)) < 1e-12);
    assert.ok(Math.abs(detail.end - (row + 0.25)) < 1e-12);
    assert.equal(detail.widerCount, n);
    assert.equal(wider.map.sample_counts[index], n);
    assert.equal(map.sample_counts[index], 0);
    assert.ok(Number.isNaN(map.values[index]));
  }
  assert.equal(report.detail(3).before, 0.1);
  assert.equal(report.detail(3).after, 0.3);
});

test("invalid whole-period timing never offers recovery beyond a step row boundary", () => {
  for (const x_phase_fraction of [0.25, 0.75]) {
    const params = stepParams(1, 3, {
      row_b_s: 3, x_phase_fraction, window_mode: "fixed_duration", window_duration_s: 0.5
    });
    assert.throws(() => api.reconstruction.solvePhaseWindowTiming({
      ...params, window_mode: "fraction", window_fraction: 1
    }), /row/);
    // A mathematical full window at column 1 would include 1.6 or 1.4,
    // but widening the entire train would cross the start or end of the row.
    const { report } = inspect(params, [x_phase_fraction, x_phase_fraction === 0.25 ? 1.6 : 1.4, 2 + x_phase_fraction]);
    assert.deepEqual(Array.from(report.missing), [1]);
    assert.equal(report.recoverable, 0);
    assert.equal(report.detail(1).widerCount, 0);
  }
});
