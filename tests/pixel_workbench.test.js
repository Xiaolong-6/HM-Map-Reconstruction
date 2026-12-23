const test = require("node:test");
const assert = require("node:assert/strict");
for (const name of ["shared","reconstruction","continuous","coverage","window_preview","pixel_workbench"]) {
  require("../src/"+name+".js");
}
const api = globalThis.MapReconstructionWeb;

function compare(run, params, times, readings, ms) {
  const prepared = {time_s:Float64Array.from(times), values:Float64Array.from(readings)};
  const data = {timeS:prepared.time_s, signals:{Current_A:prepared.values}};
  const original = run(data,"Current_A",params);
  const before = structuredClone({params,prepared,original});
  const trial = api.pixelWorkbench.simulate(prepared,"Current_A",params,original,ms);
  assert.deepEqual({params,prepared,original},before);
  assert.notEqual(trial.params,params);
  assert.notEqual(trial.map.values.buffer,original.values.buffer);
  assert.notEqual(trial.map.sample_counts.buffer,original.sample_counts.buffer);
  assert.deepEqual(trial.map,run(data,"Current_A",trial.params));
  return {original,...trial};
}

test("step preview shifts serpentine windows and shares finite color limits without filling missing pixels",()=>{
  const params = api.reconstruction.normalizePhaseWindowParams({
    rows:2,cols:2,row_a_s:0,row_b_s:2,rows_apart:1,row_offset:0,
    point_a_s:0,point_b_s:1,points_apart:1,x_period_offset:0,x_phase_fraction:0.5,
    window_fraction:0.5,scan_pattern:"serpentine"
  });
  const t = compare(api.reconstruction.reconstructPhaseWindow,params,
    [0.26,0.9,1.3,2.52,3.8,4],[-10,15,-2,0,9,100],250);
  assert.deepEqual(t.params,{...params,row_a_s:0.25,row_b_s:2.25});
  assert.deepEqual([...t.original.values],[-10,-2,NaN,0]);
  assert.deepEqual([...t.map.values],[15,NaN,9,0]);
  assert.deepEqual([...t.map.sample_counts],[1,0,1,1]);
  assert.deepEqual([...t.coverage.missing],[1]);
  assert.equal(t.coverage.detail(2).start,3.5);
  assert.deepEqual(t.levels,{minimum:-10,maximum:15});
});

test("continuous preview retains line corrections and orientation when a negative shift moves a gap",()=>{
  const params = api.continuous.normalizeParams({
    rows:2,cols:2,start_s:0.1,period_s:0.4,active_s:0.2,first_row_ltr:false,
    drift_mode:"manual",offsets_s:[0,0.05],aggregation:"mean"
  });
  const t = compare(api.continuous.reconstruct,params,
    [0.08,0.18,0.19,0.28,0.53,0.74],[-9,1,3,7,-4,12],-20);
  assert.deepEqual(t.params,{...params,start_s:0.08});
  assert.deepEqual([...t.original.values],[7,2,12,NaN]);
  assert.deepEqual([...t.map.values],[2,-9,NaN,-4]);
  assert.deepEqual([...t.map.sample_counts],[2,1,0,1]);
  assert.deepEqual([...t.coverage.missing],[2]);
  assert.equal(t.coverage.detail(3,true).left,4);
  assert.deepEqual(t.levels,{minimum:-9,maximum:12});
});

test("a constant or completely empty trial pair does not force a degenerate color scale",()=>{
  for (const start_s of [0,5]) {
    const params = api.continuous.normalizeParams({rows:1,cols:1,start_s,active_s:1,period_s:1});
    const t = compare(api.continuous.reconstruct,params,[0.25,0.5],[0,0],100);
    assert.equal(t.levels,null);
    assert.equal(t.coverage.missing.length,start_s===0?0:1);
  }
});
