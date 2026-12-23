const test = require("node:test");
const assert = require("node:assert/strict");
for (const name of ["shared", "csv", "preparation", "reconstruction", "continuous", "coverage",
  "registration_tools", "window_preview", "processing", "project", "exporting"]) {
  require("../src/" + name + ".js");
}
const api = globalThis.MapReconstructionWeb;
const rec = api.reconstruction, method = "dual_offset_phase_window";
const fixed = rec.normalizePhaseWindowParams({
  rows: 2, cols: 3, row_a_s: 0, row_b_s: 4, rows_apart: 1, row_offset: 0,
  point_a_s: 0, point_b_s: 1, points_apart: 1, x_period_offset: 0, x_phase_fraction: 0.5,
  window_fraction: 0.5, scan_pattern: "serpentine", first_row_ltr: false
});
const offsets = [0.125, 0, -0.125, 0.125, 0.25, 0.375];
const corrected = rec.normalizePhaseWindowParams({ ...fixed, step_offsets_s: offsets });
const times = [0.25, 0.375, 0.875, 1.25, 1.5, 1.75, 2.125, 2.625, 4.25, 4.375, 5.5, 6.6, 6.9, 7.125];
const data = { timeS: times, signals: { I: times } };
const run = p => rec.reconstructPhaseWindow(data, "I", p);
const solve = (shifts, overrides = {}) =>
  rec.solvePhaseWindowTiming({ ...fixed, step_offsets_s: shifts, ...overrides });

test("step offsets are optional and require one finite number per acquired point", () => {
  assert.equal("step_offsets_s" in fixed, false);
  assert.equal("step_offsets_s" in run(fixed).timing, false);
  const input = offsets.slice();
  const normalized = rec.normalizePhaseWindowParams({ ...fixed, step_offsets_s: input });
  assert.equal(Object.isFrozen(normalized.step_offsets_s), true);
  input[0] = 4;
  assert.equal(normalized.step_offsets_s[0], offsets[0]);
  for (const invalid of [null, undefined, [], offsets.slice(1), new Float64Array(6), new Array(6),
    ...[Infinity, NaN, "0", null, false].map(v => [v, ...offsets.slice(1)])]) {
    assert.throws(() => rec.normalizePhaseWindowParams({ ...fixed, step_offsets_s: invalid }), /offset/i);
  }
  assert.throws(() => solve([], { rows: 1_000_001 }), /limit/);
  const unchanged = run({ ...fixed, step_offsets_s: Array(6).fill(0) });
  assert.deepEqual(unchanged.values, run(fixed).values);
  assert.deepEqual(unchanged.sample_counts, run(fixed).sample_counts);
});

test("bounds on step shifts, within-row changes, overlap and row containment", () => {
  // The return stroke allows an offset jump between consecutive rows.
  assert.doesNotThrow(() => solve([0.15, 0.30, 0.45, -0.15, -0.30, -0.45]));
  assert.throws(() => solve([0.451, 0.4, 0.35, 0, 0, 0]), /45%/);
  assert.throws(() => solve([0, 0.151, 0.1, 0, 0, 0]), /15%/);
  assert.throws(() => solve([0, 0, 0, -0.251, -0.25, -0.25]), /first corrected/i);
  assert.throws(() => solve(offsets, { row_b_s: 3 }), /last corrected/i);
  assert.throws(() => solve(offsets, { window_fraction: 0.9 }), /overlap/);
  assert.throws(() => solve(offsets, { window_mode: "fixed_duration", window_duration_s: 0.9 }), /overlap/);
  assert.doesNotThrow(() => solve(offsets, { window_fraction: 0.875 }));
});

test("corrected decimal windows share exact half-open cuts within and between rows", () => {
  const params = {
    ...corrected, row_a_s: 157.3, row_b_s: 157.57, point_b_s: 0.1,
    window_mode: "fixed_duration", window_duration_s: 0.09, first_row_ltr: true,
    scan_pattern: "same_direction", step_offsets_s: [-0.005, -0.015, -0.025, -0.005, -0.015, -0.025]
  };
  const timeS = [157.30, 157.39, 157.48, 157.57, 157.66, 157.75, 157.84];
  const result = rec.reconstructPhaseWindow({ timeS, signals: { I: timeS } }, "I", params);
  assert.deepEqual([...result.sample_counts], [1, 1, 1, 1, 1, 1]);
  assert.deepEqual([...result.values], timeS.slice(0, -1));
  const bounds = rec.windowBounds(params);
  for (let i = 1; i < bounds.length-1; i += 2) assert.equal(bounds[i], bounds[i+1]);
});

test("coverage, sampling comparisons, preview and CSV share the same corrected cuts and display order", () => {
  const m = run(corrected);
  assert.deepEqual([...m.sample_counts], [1, 2, 1, 1, 1, 1]);
  assert.deepEqual([...m.values], [2.125, 1.375, 0.375, 4.375, 5.5, 6.9]);
  const report = api.coverage.analyze(times, corrected, m);
  const table = api.exporting.stepTimingCsv(corrected, m).trim().split("\n");
  assert.match(table.shift(), /fixed_center_s,offset_s,center_s,start_s,end_exclusive_s,samples/);
  assert.equal(table.length, offsets.length);
  for (const [i, line] of table.entries()) {
    const [row, acquired, displayed, nominal, shift, center, start, end, samples] = line.split(",").map(Number);
    assert.equal(i, row * 3 + acquired);
    assert.equal(displayed, row ? acquired : 2 - acquired);
    assert.equal(api.coverage.acquiredColumn(corrected, row, displayed), acquired);
    assert.equal(nominal, row * 4 + 0.5 + acquired);
    assert.equal(shift, offsets[i]);
    assert.equal(center, nominal + shift);
    const cell = report.detail(row * 3 + displayed, true);
    assert.deepEqual([start, end, samples], [cell.start, cell.end, cell.right - cell.left]);
    assert.deepEqual([start, end], [center - 0.25, center + 0.25]);
  }
  const choices = api.registrationTools.compareWindows(times, corrected);
  assert.ok(choices.find(c => c.fraction === 1).invalid);
  assert.equal(choices.find(c => c.active).mean_count, 7/6);
  const preview = api.windowPreview.shiftParams(corrected, 0.125);
  assert.deepEqual(preview.step_offsets_s, offsets);
  assert.equal(rec.windowBounds(preview)[0], 0.5);
  const missing = api.coverage.analyze([0.25], corrected,
    rec.reconstructPhaseWindow({ timeS: [0.25], signals: { I: [1] } }, "I", corrected));
  assert.equal(missing.missing.length, 6);
  assert.equal(missing.recoverable, 0);
  assert.throws(() => api.exporting.stepTimingCsv(fixed, { ...m, method: "continuous_line" }), /Phase Window/);
  const options = { method, params: corrected, result: m };
  assert.match(api.exporting.parameterSummary(options), /Per-point timing offsets/);
  assert.deepEqual(api.exporting.processedMetadata(options).reconstruction.step_offsets_s, offsets);
  assert.doesNotMatch(api.exporting.parameterSummary({ method, params: fixed }), /Per-point timing offsets/);
});

function project(reconstructionParams = corrected, preparation = {}) {
  const csv = ["# schema,single-v2", "# section,data", "Elapsed_s,I", ...times.map(t => t + "," + t)].join("\n");
  return { rawBytes: new TextEncoder().encode(csv), originalFilename: "steps.csv",
    signal: "I", method, reconstructionParams, preparation: api.preparation.normalizeConfig(preparation), flipY: true };
}

test("v5 replays the exact per-point corrections with default or nondefault preparation", async () => {
  for (const p of [corrected, rec.normalizePhaseWindowParams({
    ...corrected, window_mode: "fixed_duration", window_duration_s: 0.625
  })]) {
    for (const preparation of [{}, { value_gate_enabled: false, value_gate_min: 0, value_gate_max: 1e-6 },
      { dark_correction_mode: "constant", constant_baseline: 1.2, invert_signal: true,
        value_gate_enabled: true, value_gate_min: 0, value_gate_max: 1 }]) {
      const o = project(p, preparation);
      const built = await api.project.createProjectBytes(o);
      const { state, csv, rawBytes } = await api.project.loadProjectBytes(built.bytes);
      assert.equal(state.schema, "map-reconstruction-project-v5");
      assert.deepEqual(rawBytes, o.rawBytes);
      assert.equal(state.flip_y, true);
      assert.deepEqual(state.preparation, o.preparation);
      assert.deepEqual(state.reconstructionParams, p);
      assert.ok(Object.isFrozen(state.reconstructionParams.step_offsets_s));
      const prepared = api.preparation.prepareSignal(csv, "I", state.preparation);
      const map = rec.reconstructPhaseWindow({ timeS: prepared.time_s, signals: { I: prepared.values } },
        "I", state.reconstructionParams);
      assert.deepEqual(map.sample_counts, run(p).sample_counts);
      assert.deepEqual(map.values, run(p).values.map(v => preparation.invert_signal ? 1.2 - v : v));
    }
  }
});

test("v5 rejects invalid saved timings, wrong methods and missing preparation", async () => {
  const { metadata } = await api.project.createProjectBytes(project());
  for (const patch of [
    { preparation: null }, { preparation: {} },
    { geometry: { ...metadata.geometry, rows: 0 } },
    { geometry: { ...metadata.geometry, first_row_ltr: "false" } },
    ...[{ method: "dual_offset" }, { method: "continuous_line" }, { row_a_s: null }, { points_apart: "1" },
      { step_offsets_s: null }, { step_offsets_s: undefined }, { step_offsets_s: [] }, { window_fraction: 0.99 },
      { step_offsets_s: [0, 0, 0, 0, 0, 1] }, { step_offsets_s: [null, 0, 0, 0, 0, 0] }
    ].map(fields => ({ registration: { ...metadata.registration, ...fields } }))
  ]) {
    assert.throws(() => api.project.validateProject({ ...metadata, ...patch }));
  }
  delete metadata.registration.step_offsets_s;
  assert.throws(() => api.project.validateProject(metadata), /step_offsets/);
  await assert.rejects(() => api.project.createProjectBytes(project({ ...corrected, window_fraction: 0.99 })), /overlap/);
  await assert.rejects(() => api.project.createProjectBytes({ ...project(), method: "continuous_line" }), /Phase Window/);
});

test("unchanged schemas v1–v4 round-trip their own models and reject step_offsets_s", async () => {
  const legacy = rec.normalizeDualOffsetParams({ ...fixed, point_offset: 0 });
  const line = api.continuous.normalizeParams({ rows: 2, cols: 3, start_s: 0, period_s: 4, active_s: 3 });
  const old = [{ ...project(legacy), method: "dual_offset" }, project(fixed), project(fixed, { invert_signal: true }),
    { ...project(line), method: "continuous_line" }];
  for (const [index, o] of old.entries()) {
    const { bytes, metadata } = await api.project.createProjectBytes(o);
    const { state } = await api.project.loadProjectBytes(bytes);
    assert.equal(state.schema, "map-reconstruction-project-v" + (index + 1));
    assert.deepEqual(state.reconstructionParams, o.reconstructionParams);
    assert.equal("step_offsets_s" in state.reconstructionParams, false);
    metadata.registration.step_offsets_s = offsets;
    assert.throws(() => api.project.validateProject(metadata), /step_offsets/);
  }
});
