const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/shared.js");
require("../src/reconstruction.js");
require("../src/step_tracking.js");

const api = globalThis.MapReconstructionWeb;
const { refine } = api.stepTracking;

// Generate a staircase from independently timed transitions. No image
// structure or knowledge of signal polarity is needed to track these steps.
function trace({ rows = 8, cols = 30, gap = false, flatRow = -1, drift = 0.26 } = {}) {
  const params = {
    rows, cols, row_a_s: 0, row_b_s: cols + 2, rows_apart: 1, row_offset: 0,
    point_a_s: 1.5, point_b_s: 2.5, points_apart: 1, x_period_offset: 1,
    x_phase_fraction: 0.5, window_fraction: 0.65
  };
  const time = [], values = [], expected = [], noise = [];
  let seed = 7521;
  function random() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
  for (let r = 0; r < rows; r++) {
    const shift = c => drift * Math.sin(c * 0.2 + r * 1.2);
    for (let c = 0; c < cols; c++) expected.push((shift(c) + shift(c + 1)) / 2);
    let col = -1;
    for (let i = 0; i < (cols + 2) * 24; i++) {
      const t = (i + random() * 0.5) / 24;
      if (gap && r === 1 && Math.abs(t - 8.5) < 0.39) continue;
      while (col < cols && t >= 2 + col + shift(col + 1)) col++;
      const x = random();
      time.push(t + r * (cols + 2));
      values.push(r === flatRow ? 12 : col + 0.025 * x);
      noise.push(x);
    }
  }
  return { params, time, values, expected, noise };
}

test("tracked centers follow independent step boundaries, including with held-out readings", () => {
  const { params, time, values, expected } = trace();
  const even = (_, i) => i % 2 === 0;
  const odd = (_, i) => i % 2 === 1;
  const offsets = refine(time.filter(even), values.filter(even), params);
  assert.ok(Array.isArray(offsets) && Object.isFrozen(offsets));
  assert.equal(offsets.length, expected.length);
  assert.ok(api.math.mean(offsets.map((o, i) => Math.abs(o - expected[i]))) < 0.08);
  const data = { timeS: time.filter(odd), signals: { I: values.filter(odd) } };
  function error(p) {
    const result = api.reconstruction.reconstructPhaseWindow(data, "I", { ...p, aggregation: "mean" });
    return api.math.mean(result.values.map((v, i) => Math.abs(v - i % p.cols)));
  }
  assert.ok(error({ ...params, step_offsets_s: offsets }) < 0.55 * error(params));
  assert.equal(params.step_offsets_s, undefined);
});

test("tracking uses acquisition order for both window modes and preserves original gaps", () => {
  const { params, time, values } = trace({ gap: true, flatRow: 4 });
  const offsets = refine(time, values, params);
  const other = refine(time, values.map(v => -v), {
    ...params, scan_pattern: "serpentine", first_row_ltr: false,
    window_mode: "fixed_duration", window_duration_s: params.window_fraction
  });
  assert.deepEqual(other, offsets);
  assert.equal(offsets[params.cols + 7], 0);
  assert.ok(offsets.slice(4 * params.cols, 5 * params.cols).every(o => o === 0));
  const result = api.reconstruction.reconstructPhaseWindow(
    { timeS: time, signals: { I: values } }, "I", { ...params, step_offsets_s: offsets }
  );
  assert.equal(result.sample_counts[params.cols + 7], 0);
  assert.ok(Number.isNaN(result.values[params.cols + 7]));
});

test("wide windows stay disjoint, including across scoring chunks", () => {
  const { params, time, values } = trace({ rows: 1, cols: 1040 });
  const p = { ...params, window_fraction: 0.95, x_period_offset: 0, x_phase_fraction: 0.5,
    row_a_s: 1, row_b_s: params.cols + 1 };
  const offsets = refine(time, values, p);
  const bounds = api.reconstruction.windowBounds({ ...p, step_offsets_s: offsets });
  assert.ok(bounds[0] >= 1 && bounds.at(-1) <= p.row_b_s);
  for (let i = 0; i < offsets.length; i++) {
    assert.ok(Math.abs(offsets[i]) <= 0.4);
    if (i) {
      assert.ok(Math.abs(offsets[i] - offsets[i - 1]) <= 0.05 + 1e-12);
      assert.ok(bounds[2 * i] >= bounds[2 * i - 1]);
    }
  }
});

test("already stable windows do not move solely to improve the flank score", () => {
  const { params, time, values } = trace({ drift: 0 });
  assert.throws(() => refine(time, values, params), /Keep fixed timing/);
});

test("tracking rejects unsupported fits, malformed input and a repeat application", () => {
  const { params, time, values, noise } = trace();
  assert.throws(() => refine(time, values.map(() => 2), params), /Weak step/);
  assert.throws(() => refine(time, noise, params), /Weak step/);
  assert.throws(() => refine(time.slice(0, 100), values.slice(0, 100), params), /readings/);
  assert.throws(() => refine(time, values, { ...params, window_fraction: 1 }), /95%/);
  assert.throws(() => refine(time, values, { ...params, step_offsets_s: [] }), /Reset/);
  assert.throws(() => refine(time.toReversed(), values, params), /time-sorted/);
  assert.throws(() => refine(time, values.with(12, NaN), params), /finite/);
});
