const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/plotting.js");
require("../src/analysis_tools.js");
const {analysisTools: tools, plotting} = globalThis.MapReconstructionWeb;
const viewport = plotting.heatmapViewport(560,500,3,4);
const map = {rows:3,cols:4,sample_counts:Int32Array.from([1,1,1,0, 1,0,1,2, 1,1,1,1])};
const values = Float64Array.from([1,2,3,99, 0,77,NaN,-1, 5,6,7,8]);
const snapshot = values.slice();

test("ROI includes measured pixel centers, retaining zeros and separating gaps from exclusions",()=>{
  const shape = tools.shapeFor("rectangle",[{x:4,y:2},{x:0,y:0}],viewport);
  const s = tools.statistics(map,values,shape);
  assert.equal(s.n,5);
  assert.equal(s.missing,2);
  assert.equal(s.excluded,1);
  assert.equal(s.mean,1);
  assert.ok(Math.abs(s.std-Math.sqrt(2))<1e-12);
  assert.ok(Math.abs(s.uniformity-100*(1-Math.sqrt(2)))<1e-10);
  assert.deepEqual(values,snapshot);
});

test("zero mean leaves relative uniformity undefined",()=>{
  const shape=tools.shapeFor("rectangle",[{x:0,y:1},{x:1,y:2}],viewport);
  const s=tools.statistics(map,values,shape);
  assert.equal(s.mean,0);
  assert.equal(s.std,0);
  assert.ok(Number.isNaN(s.uniformity));
});

test("ROI circles use the calibrated pitch of each axis",()=>{
  const v=plotting.heatmapViewport(540,480,3,4,null,{widthMm:8,heightMm:3,axisUnit:"mm"});
  const shape=tools.shapeFor("circle",[{x:1.5,y:1.5},{x:2.5,y:1.5}],v);
  assert.equal(shape.rx,1);
  assert.equal(shape.ry,2);
  const s=tools.statistics(map,values,shape);
  assert.equal(s.n,3);
  assert.equal(s.missing,1);
  assert.equal(s.excluded,1);
});

test("concave polygon ROI measures only its interior and boundaries",()=>{
  const shape=tools.shapeFor("polygon",[{x:0,y:0},{x:3,y:0},{x:3,y:1},{x:1,y:1},{x:1,y:3},{x:0,y:3}],viewport);
  const s=tools.statistics(map,values,shape);
  assert.equal(s.n,5);
  assert.equal(s.mean,2.2);
  assert.equal(s.missing,0);
});

test("pointer mapping accounts for a panned, zoomed and flipped display",()=>{
  const v=plotting.heatmapViewport(600,550,10,15,{xMin:6,xMax:10,yMin:3,yMax:5});
  const x=v.left+v.plotWidth/4, y=v.top+v.plotHeight/4;
  assert.deepEqual(tools.pointAt(v,x,y,false),{x:7,y:3.5});
  assert.deepEqual(tools.pointAt(v,x,y,true),{x:7,y:6.5});
});

test("line profiles preserve unmeasured and excluded positions with increasing raw indices",()=>{
  assert.deepEqual(Array.from(tools.profile(map,values,true,1)),[0,NaN,NaN,-1]);
  assert.deepEqual(Array.from(tools.profile(map,values,false,1)),[2,NaN,6]);
  assert.deepEqual(values,snapshot);
});

test("histogram range highlights measured finite values including both endpoints",()=>{
  const selected=Array.from(values.keys()).filter(i=>tools.inRange(map,values,i,[0,77]));
  assert.deepEqual(selected,[0,1,2,4,8,9,10,11]);
  assert.ok(tools.inRange(map,values,1,[2,2]));
  assert.deepEqual(values,snapshot);
});

test("comparison uses acquisition indices, measured zeros and signed engineering-unit changes",()=>{
  const raw={...map,values:Float64Array.from(values,v=>v*1e-6)};
  const processed={values:Float64Array.from(raw.values,v=>v+2.25e-6),is_dimensionless:false};
  const current={unit:"µA",label:"Current",scale:1e6};
  const at=(row,col)=>tools.comparisonReadout(raw,processed,{row,col},current,current);
  assert.equal(at(1,3),"Row 2 · Col 4 · 2 samples · Before -1 µA · After 1.25 µA · Δ 2.25 µA");
  assert.match(at(1,0),/Before 0 µA/);
  assert.match(at(0,3),/No samples/);
  processed.values[0]=NaN;
  assert.equal(at(0,0),"Row 1 · Col 1 · 1 sample · Before 1 µA · After excluded by processing");
});

test("comparison never subtracts log or normalized data, even for an unlabeled input",()=>{
  const raw={...map,values};
  const processed={values:Float64Array.from(values,v=>Math.log10(Math.abs(v))),is_dimensionless:true};
  const unit={unit:"",label:"Signal",scale:1},target={...unit,label:"log10(|Signal|)"};
  assert.equal(tools.comparisonReadout(raw,processed,{row:0,col:1},unit,target),
    "Row 1 · Col 2 · 1 sample · Before 2 · After 0.30103 (log10(|Signal|))");
  assert.deepEqual(values,snapshot);
});

test("paired cursor moves in screen directions and stays on the map across Flip Y",()=>{
  const cell={row:1,col:0};
  assert.deepEqual(tools.stepPixel(cell,"ArrowUp",map,false),{row:0,col:0});
  assert.deepEqual(tools.stepPixel(cell,"ArrowUp",map,true),{row:2,col:0});
  assert.deepEqual(tools.stepPixel(cell,"ArrowDown",map,true),{row:0,col:0});
  assert.deepEqual(tools.stepPixel(cell,"ArrowLeft",map,true),cell);
  assert.deepEqual(tools.stepPixel(cell,"ArrowRight",map,true),{row:1,col:1});
  assert.deepEqual(tools.stepPixel({row:2,col:3},"ArrowRight",map,false),{row:2,col:3});
});
