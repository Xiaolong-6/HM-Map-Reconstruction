const test=require("node:test");
const assert=require("node:assert/strict");
for(const name of ["shared","reconstruction","continuous","coverage","processing","plotting","inspection"]) require("../src/"+name+".js");
const api=globalThis.MapReconstructionWeb;
const q=api.inspection;

test("rare missing values and nearly complete coverage remain visible",()=>{
  assert.equal(q.percent(1,4500),"0.022%");
  assert.equal(q.percent(1,1000000),"<0.001%");
  assert.equal(q.percent(999999,1000000),">99.999%");
  assert.equal(q.percent(0,200),"0%");
  assert.equal(q.percent(200,200),"100%");
});

test("global gap and unmeasured window are independent diagnostics",()=>{
  const t=[0,0.5,2.1,2.2,3.8,11,11.5,12,13,14];
  const p={rows:2,cols:4,start_s:0,active_s:4,period_s:11};
  const m=api.continuous.reconstruct({timeS:t,signals:{i:t}},"i",p);
  const c=api.coverage.analyze(t,p,m);
  const gap=q.longestInterval(t);
  assert.equal(gap.start,3.8);
  assert.equal(gap.end,11);
  assert.deepEqual([...c.missing],[1]);
  const missing=q.pixel(c,m,t,0,1);
  assert.equal(missing.stats,null);
  assert.equal(missing.before,0.5);
  assert.equal(missing.after,2.1);
  assert.equal(q.longestInterval([0]),null);
});

test("inspection reuses exact half-open, reversed and shifted bins for measured statistics",()=>{
  const t=[0,0,0.05,0.1,0.2,0.45,0.5,0.55,0.6,0.65];
  const values=[1,4,10,7,200,9,10,11,3,200];
  const p={rows:2,cols:2,first_row_ltr:false,period_s:0.4,start_s:0,active_s:0.2,
    offsets_s:[0,0.05],drift_mode:"manual",aggregation:"median"};
  const m=api.continuous.reconstruct({timeS:t,signals:{i:values}},"i",p);
  const c=api.coverage.analyze(t,p,m);
  const a=q.pixel(c,m,values,0,1);
  assert.equal(a.value,4);
  assert.deepEqual(a.stats,{mean:5,median:4,std:Math.sqrt(14)});
  const b=q.pixel(c,m,values,1,0);
  assert.deepEqual(b.stats,{mean:7,median:7,std:4});
  assert.equal(b.left,7);
  assert.equal(b.right,9);
  assert.equal(b.count,2);
});

test("step inspection follows actual plateaus across a serpentine turnaround",()=>{
  const t=[0.1,0.2,0.7,1.3,1.4,1.8,2,2.5,2.75,3.5,3.6,4];
  const p=api.reconstruction.normalizePhaseWindowParams({rows:2,cols:2,point_a_s:0,point_b_s:1,
    points_apart:1,row_a_s:0,row_b_s:2,rows_apart:1,row_offset:0,scan_pattern:"serpentine",
    x_period_offset:0,x_phase_fraction:0.5,aggregation:"mean",window_fraction:0.6});
  const m=api.reconstruction.reconstructPhaseWindow({timeS:t,signals:{i:t}},"i",p);
  const c=api.coverage.analyze(t,p,m);
  const detail=q.pixel(c,m,t,1,0);
  assert.equal(detail.count,2);
  assert.equal(detail.value,3.55);
  assert.equal(detail.stats.mean,detail.value);
  assert.equal(detail.stats.median,detail.value);
  assert.equal(detail.before,2.75);
  assert.equal(detail.after,4);
});

test("processing excludes log values independently of missing pixels and measured zero",()=>{
  const map={values:[NaN,-1,0,1,2],sample_counts:[0,1,3,2,1]};
  const result=api.processing.processMap(map.values,{value_scale:"log10"},"Current_A");
  assert.equal(result.log_excluded,2);
  assert.deepEqual(q.summarize(map,result),{total:5,measured:4,missing:1,single:2,invalid:2});
  const recovered=api.processing.processMap(map.values,{transform:"absolute",value_scale:"log10"},"Current_A");
  assert.equal(recovered.log_excluded,1);
  assert.equal(q.summarize(map,recovered).missing,1);
});

test("fitting visible signals preserves time zoom and ignores offscreen extremes",()=>{
  const t=[0,1,2,3,4], series=[{values:[1e5,1,2,3,-1e5],scale:2},{values:[1,0,-12,0,1]}];
  const view=api.plotting.fitVisibleY(t,series,1,3);
  assert.equal(view.xMin,1);
  assert.equal(view.xMax,3);
  assert.ok(view.yMin<-12 && view.yMin>-16 && view.yMax>6 && view.yMax<10);
  assert.deepEqual(api.plotting.fitVisibleY(t,series,5,6),{xMin:5,xMax:6});
});
