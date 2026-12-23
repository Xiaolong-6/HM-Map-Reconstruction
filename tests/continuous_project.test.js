const test = require("node:test");
const assert = require("node:assert/strict");
for (const name of ["shared", "csv", "preparation", "reconstruction", "continuous", "processing", "project", "exporting"]) {
  require("../src/" + name + ".js");
}
const api = globalThis.MapReconstructionWeb;
const csv = [
  "# schema,single-v2", "# section,data", "Elapsed_s,Current_A",
  "0.25,1", "0.5,2", "0.75,3", "1.25,99", "2.25,99", "2.375,4", "2.625,6", "3.375,99",
].join("\n");

function options(params = {}, preparation = {}) {
  return {
    rawBytes: new TextEncoder().encode(csv), originalFilename: "synthetic.csv", signal: "Current_A",
    method: "continuous_line",
    reconstructionParams: api.continuous.normalizeParams({
      rows: 2, cols: 2, start_s: 0.25, period_s: 2, active_s: 1,
      first_row_ltr: false, aggregation: "mean", ...params,
    }),
    preparation: api.preparation.normalizeConfig(preparation),
    processing: api.processing.normalizeConfig({ transform: "absolute" }),
    flipY: true,
  };
}

const corrected = {
  drift_mode: "adaptive", offsets_s: [0, 0.125], width_mm: 0.8, height_mm: 0.6, axis_unit: "µm",
};

function reconstructPrepared(source, signal, state) {
  const prepared = api.preparation.prepareSignal(source, signal, state.preparation);
  return api.continuous.reconstruct({
    timeS: prepared.time_s, signals: { [signal]: prepared.values },
  }, signal, state.reconstructionParams);
}

test("v4 reopens exact continuous line intervals, physical calibration and preparation", async () => {
  for (const o of [
    options(),
    options(corrected, { dark_correction_mode: "constant", constant_baseline: 0.25, invert_signal: true }),
    options({ ...corrected, drift_mode: "manual", height_mm: null, axis_unit: "mm" }, {
      dark_correction_mode: "manual_regions", manual_dark_regions: [{ start_s: 0.25, end_s: 0.75 }],
      value_gate_enabled: true, value_gate_min: 0, value_gate_max: 8,
    }),
  ]) {
    const saved = await api.project.createProjectBytes(o);
    const loaded = await api.project.loadProjectBytes(saved.bytes);
    const state = loaded.state;
    assert.equal(state.schema, "map-reconstruction-project-v4");
    assert.equal(state.method, "continuous_line");
    assert.equal(state.flip_y, true);
    assert.deepEqual(loaded.rawBytes, o.rawBytes);
    assert.deepEqual(state.reconstructionParams, o.reconstructionParams);
    assert.deepEqual(state.preparation, o.preparation);
    assert.deepEqual(state.processing, o.processing);
    assert.equal("point_a_s" in saved.metadata.registration, false);
    const before = reconstructPrepared(api.csv.parseHappyMeasureCsv(csv), o.signal, o);
    const after = reconstructPrepared(loaded.csv, state.source.signal, state);
    assert.deepEqual(after, before);
  }
});

test("v4 rejects malformed calibration, missing offsets, overlaps and method mismatches", async () => {
  const { metadata } = await api.project.createProjectBytes(options(corrected));
  for (const patch of [
    { schema: "map-reconstruction-project-v3" },
    { preparation: null },
    { geometry: { ...metadata.geometry, width_mm: -1 } },
    { geometry: { ...metadata.geometry, first_row_ltr: "false" } },
    ...[
      { method: "dual_offset_phase_window" }, { offsets_s: undefined }, { offsets_s: [0] },
      { offsets_s: [0, null] }, { offsets_s: [0, -1.5] }, { drift_mode: "fixed" }, { start_s: null },
    ].map(fields => ({ registration: { ...metadata.registration, ...fields } })),
  ]) {
    assert.throws(() => api.project.validateProject({ ...metadata, ...patch }));
  }
});

test("line exports use corrected times and retain gaps, calibration and zero-sample bins", () => {
  const o = options(corrected);
  const params = o.reconstructionParams;
  const source = api.csv.parseHappyMeasureCsv(csv);
  const result = api.continuous.reconstruct(source, o.signal, params);
  const current = { ...o, params, source, result };
  const timing = api.exporting.lineTimingCsv(params, result).trim().split("\n");
  assert.match(timing[0], /end_exclusive_s/);
  assert.equal(timing[1], "0,0.25,1.25,0,1.125,3,0,1,0.5");
  assert.equal(timing[2], "1,2.375,3.375,0.125,,2,1,0,0.75");
  assert.equal(api.exporting.matrixCsv(result.values, 2, 2), "3,1.5\nnan,5\n");
  const summary = api.exporting.parameterSummary(current);
  assert.match(summary, /Continuous Line/);
  assert.match(summary, /0\.125/);
  assert.match(summary, /Empty pixels: 1/);
  assert.doesNotMatch(summary, /Phase Window|Point period|XA:|NaN/);
  const report = api.exporting.htmlReport({ summary });
  assert.match(report, /Continuous Line/);
  const { reconstruction } = JSON.parse(JSON.stringify(api.exporting.processedMetadata(current)));
  assert.equal(reconstruction.method, "continuous_line");
  assert.deepEqual(reconstruction.offsets_s, corrected.offsets_s);
  assert.equal(reconstruction.pitch_x_mm, 0.4);
  assert.equal(reconstruction.pitch_y_mm, 0.3);
  assert.equal(reconstruction.flip_y_display, true);
  assert.deepEqual(reconstruction.qc, result.qc);
});

test("Phase Window still writes v2 or v3 and reopens without line settings", async () => {
  for (const inverted of [false, true]) {
    const params = api.reconstruction.normalizePhaseWindowParams({
      rows: 2, cols: 2, row_a_s: 0, row_b_s: 2, rows_apart: 1, row_offset: 0,
      point_a_s: 0.25, point_b_s: 0.75, points_apart: 1, x_period_offset: 0,
    });
    const built = await api.project.createProjectBytes({
      ...options({}, { invert_signal: inverted }), method: "dual_offset_phase_window", reconstructionParams: params,
    });
    const { state } = await api.project.loadProjectBytes(built.bytes);
    assert.equal(state.schema, inverted ? "map-reconstruction-project-v3" : "map-reconstruction-project-v2");
    assert.deepEqual(state.reconstructionParams, params);
    assert.equal(state.preparation.invert_signal, inverted);
  }
});
