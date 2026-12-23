const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/shared.js");
require("../src/reconstruction.js");
require("../src/registration_tools.js");
const api = globalThis.MapReconstructionWeb;
const tools = api.registrationTools;
const close = (x,y) => assert.ok(Math.abs(x-y)<1e-12, x+" != "+y);

function params(overrides={}) {
  return api.reconstruction.normalizePhaseWindowParams({
    rows:3,cols:5,row_a_s:3.75,row_b_s:9.75,rows_apart:2,row_offset:1,y_phase_fraction:0.25,
    point_a_s:1.75,point_b_s:2.75,points_apart:4,x_period_offset:1,x_phase_fraction:0.5,
    window_fraction:0.65,scan_pattern:"serpentine",first_row_ltr:false,...overrides
  });
}

test("basic periods and start preserve the advanced anchor offsets and phases",()=>{
  const p=params();
  assert.deepEqual(tools.basicTiming(p),{line:3,point:0.25,start:0,center:0.375});
  const edited=tools.editBasic(p,"line",4);
  assert.deepEqual(edited,{"row-a":5,"row-b":13});
  assert.equal(tools.basicTiming({...p,row_a_s:edited["row-a"],row_b_s:edited["row-b"]}).start,0);
  assert.deepEqual(tools.editBasic(p,"start",2),{"row-a":5.75,"row-b":11.75});
  assert.deepEqual(tools.editBasic(p,"point",0.125),{"point-b":2.25});
  assert.deepEqual(tools.editBasic(p,"center",0.5625),{"x-period-offset":2,"x-phase":0.25});
  assert.equal(tools.editBasic(p,"line",0),null);
  assert.equal(tools.editBasic(p,"point",NaN),null);
  assert.equal(tools.editBasic(p,"center",-1),null);
});

test("sampling comparison matches actual phase-window counts for every candidate",()=>{
  const p=params({window_mode:"fixed_duration",window_duration_s:0.075});
  const times=[0.25,0.25,0.30,0.375,0.4,0.625,0.85,0.875,1.3,1.4,3.38,4,4.125,7.25,7.5];
  const data={timeS:times,signals:{I:times}};
  const alternatives=tools.compareWindows(times,p);
  assert.equal(alternatives.filter(a=>a.active).length,1);
  close(alternatives.find(a=>a.active).fraction,0.3);
  assert.equal(alternatives.some(a=>a.fraction===1),true);
  for (const a of alternatives) {
    const input=a.active ? p : {...p,window_mode:"fraction",window_fraction:a.fraction};
    const result=api.reconstruction.reconstructPhaseWindow(data,"I",input);
    const counts=Array.from(result.sample_counts);
    assert.equal(a.total,counts.length);
    assert.equal(a.empty,counts.filter(c=>c===0).length);
    assert.equal(a.single,counts.filter(c=>c===1).length);
    close(a.mean_count,counts.reduce((sum,n)=>sum+n,0)/counts.length);
  }
  assert.equal(p.window_mode,"fixed_duration");
});

test("sampling comparison flags wider windows that cross the line boundary",()=>{
  const p=params({x_period_offset:0,x_phase_fraction:0.25,window_fraction:0.5});
  const alternatives=tools.compareWindows([0,0.1,0.2,0.4],p);
  assert.ok(alternatives.find(a=>a.fraction===1).invalid);
  assert.ok(alternatives.find(a=>a.fraction===0.5).active);
  assert.equal(alternatives.find(a=>a.fraction===0.25).invalid,undefined);
});

test("overview selections move, resize and clamp inside the recording",()=>{
  const range=tools.overviewRange;
  assert.deepEqual(range("draw",0,1,0.75,0.125,0.01),[0.125,0.75]);
  assert.equal(range("draw",0,1,0.1,0.101,0.01),null);
  assert.deepEqual(range("move",0.25,0.75,0.5,0.875,0.01),[0.5,1]);
  assert.deepEqual(range("move",0.25,0.75,0.5,0.125,0.01),[0,0.5]);
  assert.deepEqual(range("left",0.25,0.75,0.25,0.95,0.125),[0.625,0.75]);
  assert.deepEqual(range("right",0.25,0.75,0.75,0,0.125),[0.25,0.375]);
});
