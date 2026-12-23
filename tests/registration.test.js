const test=require("node:test");
const assert=require("node:assert/strict");
require("../src/registration.js");
const r=globalThis.MapReconstructionWeb.registrationRecommendation;

function syntheticTrace({rows=24,cols=30,rowPeriod=5,pointPeriod=0.15,dt=0.005,centerOffset=0.42}={}){
  const duration=rows*rowPeriod;
  const count=Math.floor(duration/dt)+1;
  const time=new Float64Array(count),values=new Float64Array(count);
  for(let i=0;i<count;i+=1){
    const t=i*dt;
    time[i]=t;
    const row=Math.floor(t/rowPeriod);
    const phase=t-row*rowPeriod;
    let value=-2+0.03*Math.sin(t*0.7);
    for(let col=0;col<cols;col+=1){
      const center=centerOffset+col*pointPeriod;
      if(Math.abs(phase-center)<pointPeriod*0.34){
        value=1+0.11*(col%7)+0.02*(row%5);
        break;
      }
    }
    values[i]=value;
  }
  return {time,values};
}

test("registration recommendation recovers map-like row and point periods",()=>{
  const source=syntheticTrace();
  const rec=r.recommend(source.time,source.values,{rows:24,cols:30},{windowFraction:0.5});
  assert.ok(Math.abs(rec.row_period_s-5)/5<0.08,"row period="+rec.row_period_s);
  assert.ok(Math.abs(rec.point_period_s-0.15)/0.15<0.08,"point period="+rec.point_period_s);
  assert.equal(rec.rows_apart,10);
  assert.equal(rec.points_apart,5);
  assert.ok(rec.x_phase_fraction>=0&&rec.x_phase_fraction<1);
  assert.ok(rec.confidence>=0&&rec.confidence<=1);
});

test("recommended lattice lands near stable synthetic pixel centers",()=>{
  const source=syntheticTrace({rows:18,cols:20,rowPeriod:4,pointPeriod:0.18,centerOffset:0.36});
  const rec=r.recommend(source.time,source.values,{rows:18,cols:20},{windowFraction:0.45});
  const rowPeriod=(rec.row_b_s-rec.row_a_s)/rec.rows_apart;
  const pointPeriod=(rec.point_b_s-rec.point_a_s)/rec.points_apart;
  const firstCenter=rec.row_a_s+(rec.x_period_offset+rec.x_phase_fraction)*pointPeriod;
  let error=0,count=0;
  for(let row=0;row<6;row+=1){
    for(let col=0;col<20;col+=1){
      const predicted=firstCenter+row*rowPeriod+col*pointPeriod;
      const phase=((predicted%4)+4)%4;
      const expected=0.36+col*0.18;
      error+=Math.abs(phase-expected);
      count+=1;
    }
  }
  assert.ok(error/count<0.14,"mean center error="+error/count);
});

test("invalid geometry is rejected before recommendation",()=>{
  const source=syntheticTrace();
  assert.throws(()=>r.recommend(source.time,source.values,{rows:0,cols:30}),/Rows and Columns/);
});

test("80 by 80 step scans keep enough samples for a point-period search", () => {
  const {time,values}=syntheticTrace({rows:80,cols:80,rowPeriod:9,pointPeriod:0.1,dt:0.01});
  const rec=r.recommend(time,values,{rows:80,cols:80});
  assert.ok(Math.abs(rec.row_period_s-9)<0.05,rec.row_period_s);
  assert.ok(Math.abs(rec.point_period_s-0.1)<0.005,rec.point_period_s);
});

require("../src/shared.js");
require("../src/reconstruction.js");
const solver=globalThis.MapReconstructionWeb.reconstruction;

// Irregular sampling with leading and trailing idle time, finite moves
// between dwell plateaus and either a quiet or a high-contrast return.
function staircase({fly=false,rows=32,cols=40,X=.19,Y=8.24,head=3.12,tail=2.3,
                    dt=.008,start=0,jitter=0,drift=0}={}){
  const time=[],values=[];
  let seed=807;
  const rand=()=>((seed=seed*16807%2147483647)/2147483647);
  for(let t=0;t<head+rows*Y+tail;t+=dt*(.6+.8*rand())){
    const row=Math.floor((t-head)/Y);
    const x=t-head-row*Y-jitter*X*Math.sin(row*.7)-drift*X*Math.sin((t-head)/Y*6);
    const c=Math.floor(x/X);
    const level=k=>Math.sin(k*.55)+.1*Math.cos(k*.25+row)+.3*((k+row)%3);
    const transition=Math.min(1,Math.max(0,((x/X-c)-.88)/.12));
    let value=0;
    if(row>=0&&row<rows){
      if(c>=0&&c<cols)value=(1-transition)*level(c)+transition*level(c+1);
      else if(fly)value=8*Math.sin(80*x);
    }
    time.push(t+start);
    values.push(value+(rand()-.5)*.025);
  }
  return {time,values,rows,cols,target:head+start+.44*X,Y,X};
}

for(const [name,settings] of [
  ["a quiet return",{}],
  ["a fast return and irregular dwell times",{fly:true,jitter:.25,drift:.10}],
  ["a nonzero recording origin",{start:3000,fly:true,head:1.9,tail:.7}],
  ["high-contrast ringing during the return",{cols:80,X:.1,Y:9,head:.3,tail:.4,dt:.01,fly:true}],
  ["a scan without a return interval",{head:0,tail:0,X:.2,Y:8}]
]){
  test("absolute first and last step centers stay aligned with "+name,()=>{
    const {time,values,rows,cols,target,Y,X}=staircase(settings);
    const p=r.recommend(time,values,{rows,cols});
    const timing=solver.solvePhaseWindowTiming({rows,cols,...p});
    const first=timing.row0_s+timing.first_window_center_phase_s;
    const last=first+(rows-1)*timing.row_period_s+(cols-1)*timing.point_period_s;
    assert.ok(Math.abs(first-target)<.2*X,"first center "+first);
    assert.ok(Math.abs(last-(target+(rows-1)*Y+(cols-1)*X))<.2*X,"last center "+last);
    assert.ok(Math.abs(first-p.point_a_s)<1e-10);
    if(settings.jitter)assert.notEqual(p.confidence_label,"high");
  });
}

test("fixed duration takes precedence over an inactive fraction and never stretches the point period",()=>{
  const {time,values,rows,cols}=staircase({fly:true});
  const options={windowMode:"fixed_duration",windowDuration:.12,windowFraction:0};
  const p=r.recommend(time,values,{rows,cols},options);
  const timing=solver.solvePhaseWindowTiming({rows,cols,...p,window_mode:"fixed_duration",window_duration_s:.12});
  assert.equal(timing.window_width_s,.12);
  assert.throws(()=>r.recommend(time,values,{rows,cols},{...options,windowDuration:1}),/acquisition width/);
});

test("flat channels and sparse inputs give a diagnostic instead of arbitrary timing",()=>{
  const time=Array.from({length:500},(_,i)=>i/20);
  assert.throws(()=>r.recommend(time,time.map(()=>0),{rows:5,cols:10}),/contrast/);
  assert.throws(()=>r.recommend(time,time,{rows:25,cols:20}),/Too few/);
  assert.throws(()=>r.recommend(time,time,{rows:1,cols:10}),/manual timing/);
});
