const test = require("node:test");
const assert = require("node:assert/strict");
for (const name of ["shared","display_units","reconstruction","continuous","coverage","inspection","plotting","window_preview"]) {
  require("../src/"+name+".js");
}
const api = globalThis.MapReconstructionWeb;
const {shiftParams,draw} = api.windowPreview;
const current = api.displayUnits.displayUnitForSignal("Current_A");

test("step trial translates both anchors without changing the serpentine lattice or committing changes",()=>{
  const p = api.reconstruction.normalizePhaseWindowParams({
    rows:3,cols:3,row_a_s:3.75,row_b_s:9.75,rows_apart:2,row_offset:1,y_phase_fraction:0.25,
    point_a_s:1.75,point_b_s:2.75,points_apart:4,x_period_offset:1,x_phase_fraction:0.5,
    window_mode:"fixed_duration",window_duration_s:0.125,scan_pattern:"serpentine",first_row_ltr:false
  });
  const trial = shiftParams(p,-0.0625);
  assert.deepEqual(trial,{...p,row_a_s:3.6875,row_b_s:9.6875});
  const bounds = api.reconstruction.windowBounds(p);
  assert.deepEqual(api.reconstruction.windowBounds(trial),bounds.map(t=>t-0.0625));
  const data = {timeS:bounds,signals:{i:bounds}};
  const original = api.reconstruction.reconstructPhaseWindow(data,"i",p);
  const shifted = api.reconstruction.reconstructPhaseWindow(data,"i",trial);
  assert.deepEqual(original.values,shifted.values);
  assert.equal(p.row_a_s,3.75);
  assert.deepEqual(shiftParams(p,0),p);
  assert.throws(()=>shiftParams(p,NaN),/finite/);
});

test("continuous trial keeps manual and adaptive offsets, oriented bins and half-open cuts",()=>{
  const timeS = [0,0.1,0.2,0.3,1.1,1.2,1.3,1.4];
  const data = {timeS,signals:{i:timeS}};
  for (const drift_mode of ["manual","adaptive"]) {
    const p = api.continuous.normalizeParams({
      rows:2,cols:2,first_row_ltr:false,period_s:1,start_s:0,active_s:0.2,offsets_s:[0,0.1],drift_mode
    });
    const trial = shiftParams(p,0.1);
    assert.deepEqual(trial,{...p,start_s:0.1});
    assert.notEqual(trial.offsets_s,p.offsets_s);
    const map = api.continuous.reconstruct(data,"i",trial);
    assert.deepEqual([...map.values],[0.2,0.1,1.3,1.2]);
    assert.deepEqual([...api.continuous.reconstruct(data,"i",p).values],[0.1,0,1.2,1.1]);
    assert.throws(()=>shiftParams(p,Infinity),/finite/);
  }
});

function strip(width=320) {
  const labels=[], dots=[], dashes=[];
  const ctx = {
    setTransform(){}, clearRect(){}, fillRect(){}, beginPath(){}, moveTo(){}, lineTo(){}, stroke(){}, fill(){},
    measureText(text){return {width:text.length*6};},
    fillText(label,x,y){labels.push(label);assert.ok(x>=0&&x<=width&&y>=0&&y<130);},
    setLineDash(dash){dashes.push(dash);},
    arc(x,y){dots.push({x,y,color:this.fillStyle});assert.ok(x>=0&&x<=width&&y>=0&&y<130);}
  };
  return {clientWidth:width,clientHeight:130,getContext:()=>ctx,labels,dots,dashes};
}

test("source dots follow the inspected indices even when decimal edges round above a tied timestamp",()=>{
  const prepared = {time_s:[0.1,0.2,0.3,0.3,0.4,0.5],values:[1e-6,1e-6,2e-6,3e-6,4e-6,4e-6]};
  const data = {timeS:prepared.time_s, signals:{i:prepared.values}};
  function cell(p) {
    const m = api.continuous.reconstruct(data,"i",p);
    return api.inspection.pixel(api.coverage.analyze(prepared.time_s,p,m),m,prepared.values,0,0);
  }
  const p = {rows:1,cols:1,start_s:0.2,period_s:1,active_s:0.1};
  const original = cell(p), trial = cell(shiftParams(p,0.1));
  assert.ok(trial.start>0.3);
  assert.equal(trial.count,2);
  const canvas = strip();
  draw(canvas,prepared,original,trial,current);
  assert.equal(canvas.dots.length,6);
  const blue = canvas.dots.filter(p=>p.color==="#2457db");
  assert.equal(blue.length,2);
  assert.equal(blue[0].x,blue[1].x);
  assert.ok(blue[0].y>blue[1].y);
  assert.ok(canvas.labels.includes("Current (µA)") && canvas.labels.includes("2.5"));
  assert.ok(canvas.dashes.some(d=>d.length));
});

test("empty, very distant and dense windows render without fabricating samples or drawing entire series",()=>{
  const time_s = Float64Array.from({length:50000},(_,i)=>i/50000);
  const values = new Float64Array(time_s.length);
  values[100]=2e-6;
  const empty = {start:12,end:13,left:time_s.length,right:time_s.length,before:time_s.at(-1),after:null};
  const measured = {start:0,end:1,left:0,right:time_s.length,before:null,after:null};
  const blank = strip(220);
  draw(blank,{time_s,values},empty,null,current);
  assert.equal(blank.dots.length,0);
  assert.ok(blank.labels.includes("No samples in view"));
  const canvas = strip(240);
  draw(canvas,{time_s,values},empty,measured,current);
  assert.ok(canvas.dots.length<=2*canvas.clientWidth);
  assert.equal(new Set(canvas.dots.map(d=>d.y)).size,2);
  assert.ok(canvas.dots.every(d=>d.color==="#2457db"));
});

test("narrow step windows retain identical source coordinates over the full slider range",()=>{
  const prepared = {time_s:[0,0.5,1,1.5,2],values:[0,1e-6,5e-6,2e-6,7e-6]};
  const original = {start:0.98,end:1.02,left:2,right:3,before:0.5,after:1.5};
  function coordinates(trial) {
    const canvas = strip();
    draw(canvas,prepared,original,trial,current,0.5);
    return canvas.dots.map(d=>[d.x,d.y]).sort(([x],[y])=>x-y);
  }
  const raw = coordinates(null);
  assert.equal(raw.length,3);
  assert.deepEqual(coordinates({start:0.48,end:0.52,left:1,right:2}),raw);
  assert.deepEqual(coordinates({start:1.48,end:1.52,left:3,right:4}),raw);
});
