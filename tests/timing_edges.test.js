const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/shared.js");
require("../src/reconstruction.js");
require("../src/continuous.js");
const api = globalThis.MapReconstructionWeb;

function decimal(rows, cols, a, period, active, samples) {
  const d = {timeS:samples, signals:{I:samples}};
  const step = {
    rows,cols,row_a_s:a,row_b_s:a+period,rows_apart:1,row_offset:0,
    point_a_s:0,point_b_s:active,points_apart:cols,
    x_phase_fraction:0.5,x_period_offset:0,y_phase_fraction:0,window_fraction:1
  };
  const line = {rows,cols,start_s:a,period_s:period,active_s:active};
  return [api.reconstruction.reconstructPhaseWindow(d,"I",step),api.continuous.reconstruct(d,"I",line)];
}

test("decimal timestamps occupy their own bins exactly once with both methods",()=>{
  const time=Array.from({length:11},(_,i)=>i*8/100);
  for (const result of decimal(1,10,0,1,0.8,time)) {
    assert.deepEqual([...result.sample_counts],Array(10).fill(1));
    assert.deepEqual([...result.values],time.slice(0,-1));
  }
});

test("shared row cuts preserve decimal ties at nonzero origins",()=>{
  const time=Array.from({length:401},(_,i)=>(15730+i*3)/100);
  for (const result of decimal(40,10,157.3,0.3,0.3,time)) {
    assert.deepEqual([...result.sample_counts],Array(400).fill(1));
    assert.deepEqual([...result.values],time.slice(0,-1));
  }
});

test("ties, genuine near-edge readings and excluded end times stay distinct",()=>{
  const time=[0,0.08-1e-10,0.08,0.08,0.08+1e-10,0.16-1e-10,0.16,0.16+1e-10,0.24];
  for (const result of decimal(1,3,0,1,0.24,time)) {
    assert.deepEqual([...result.sample_counts],[2,4,2]);
  }
});

test("coverage preview shares the same decimal edge policy",()=>{
  const time=Array.from({length:11},(_,i)=>i*8/100);
  const a=api.continuous.advise(time,{rows:1,cols:10,start_s:0,period_s:1,active_s:0.8},[10])[0];
  assert.deepEqual(a,{cols:10,empty:0,single:10,total:10,mean_count:1});
});

test("a full fixed-duration step window shares decimal cuts and rejects a real overlap",()=>{
  const params={rows:1,cols:3,row_a_s:0,row_b_s:1,rows_apart:1,row_offset:0,
    point_a_s:0,point_b_s:0.3,points_apart:3,x_period_offset:0,x_phase_fraction:0.5,
    window_mode:"fixed_duration",window_duration_s:0.1};
  const time=[0,0.1,0.2,0.3];
  const run=p=>api.reconstruction.reconstructPhaseWindow({timeS:time,signals:{I:time}},"I",p);
  const m=run(params);
  assert.deepEqual([...m.sample_counts],[1,1,1]);
  assert.deepEqual([...m.values],[0,0.1,0.2]);
  assert.throws(()=>run({...params,window_duration_s:0.100001}),/width must not exceed/);
});
