const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/plotting.js");
require("../src/interactive_plot.js");
const {plotting, interactivePlot} = globalThis.MapReconstructionWeb;

function recorder() {
  const text = [], bands = [], images = [];
  const ctx = {
    setTransform(){}, clearRect(){}, save(){}, restore(){}, translate(){}, rotate(){},
    beginPath(){}, moveTo(){}, lineTo(){}, stroke(){}, strokeRect(){}, setLineDash(){},
    fillRect(x,y,w,h){ bands.push({x,y,w,h,color:this.fillStyle}); },
    fillText(label,x,y){ text.push({label,x,y}); },
    measureText(label){ return {width:6*label.length}; },
    drawImage(source){ images.push([source.width,source.height]); },
    createImageData(w,h){ return {data:new Uint8ClampedArray(4*w*h)}; },
    putImageData(){},
  };
  return {
    text, bands, images, clientWidth:792, clientHeight:540,
    addEventListener(){}, getContext(){ return ctx; },
    getBoundingClientRect(){ return {left:0, top:0}; },
    setPointerCapture(){}, releasePointerCapture(){}, style:{},
  };
}

function drawMap(t, options) {
  const canvas = recorder();
  const oldDocument = globalThis.document;
  globalThis.document = {createElement:recorder};
  t.after(() => {
    if (oldDocument) globalThis.document = oldDocument;
    else delete globalThis.document;
  });
  const values = Float64Array.from({length:32}, (_,i) => i);
  const snapshot = values.slice();
  const viewport = plotting.drawHeatmap(canvas, values, 4, 8, {...options,colorbar:false});
  assert.deepEqual(values, snapshot);
  return {
    viewport,
    x:canvas.text.filter(item => item.y === viewport.bottom+7).map(item => item.label),
    y:canvas.text.filter(item => item.x === viewport.left-7).map(item => item.label),
    axes:canvas.text.slice(-2).map(item => item.label),
    images:canvas.images,
  };
}

test("calibrated map labels span outer edges with physical aspect and a discrete count raster", t => {
  const result = drawMap(t, {axisUnit:"mm", widthMm:4, heightMm:4, counts:true, smooth:true});
  assert.deepEqual(result.x, ["0","1","2","3","4"]);
  assert.deepEqual(result.y, result.x);
  assert.deepEqual(result.axes, ["X / mm","Y / mm"]);
  assert.equal(result.viewport.plotWidth, result.viewport.plotHeight);
  assert.deepEqual(result.images, [[8,4]]);
});

test("micrometre labels follow pan, zoom and flipped row order", t => {
  const view = {xMin:2,xMax:6,yMin:0.5,yMax:2.5};
  const result = drawMap(t, {axisUnit:"µm", widthMm:4, heightMm:2, flipY:true, view});
  assert.deepEqual(result.x, ["1000","1500","2000","2500","3000"]);
  assert.deepEqual(result.y, ["1750","1500","1250","1000","750"]);
  assert.deepEqual(result.axes, ["X / µm","Y / µm"]);
  assert.equal(result.viewport.plotWidth,result.viewport.plotHeight*2);
});

test("one calibrated dimension leaves the other axis in indices", t => {
  const result = drawMap(t, {axisUnit:"mm",widthMm:4,heightMm:null,flipY:true});
  assert.deepEqual(result.axes, ["X / mm","Row"]);
  assert.deepEqual(result.y, ["4","3","2","1"]);
  assert.equal(result.viewport.plotWidth,result.viewport.plotHeight*2);
});

test("pixel mode keeps the original index axes when physical dimensions are available", t => {
  const result = drawMap(t, {axisUnit:"px",widthMm:4,heightMm:4});
  assert.deepEqual(result.axes, ["Column","Row"]);
  assert.deepEqual(result.y, ["1","2","3","4"]);
  assert.equal(result.viewport.plotWidth,result.viewport.plotHeight*2);
});

test("zoomed registration clips active and return bands while preserving markers and regions", () => {
  const canvas = recorder();
  const controller = new interactivePlot.TracePlotController(canvas);
  controller.setData([0,5,10,15], [{values:[1,3,2,1]}], {
    lineWindows:[
      {start:0,end:3,next:5}, {start:5,end:8,next:10,warning:true}, {start:10,end:13}
    ],
    markers:[{value:6,label:"Start"}],
    regions:[{start_s:5,end_s:6,color:"purple"}]
  });
  canvas.bands.length = 0;
  canvas.text.length = 0;
  controller.setView({xMin:4,xMax:11});
  const [return1, flagged, return2, active, region] = canvas.bands;
  assert.deepEqual([return1, flagged, return2, active].map(b => [b.x,b.w]),
    [[68,100],[168,300],[468,200],[668,100]]);
  assert.equal(return1.color,return2.color);
  assert.equal(new Set([flagged.color,return1.color,active.color]).size,3);
  assert.equal(region.color,"purple");
  assert.ok(canvas.text.some(item => item.label === "Start"));
});

test("partial lines mark only empty bins in acquisition order, including reversed lines", () => {
  const counts = Int32Array.from([1,1,1,1, 2,0,1,2, 0,0,0,0]);
  for (const rtl of [false,true]) {
    const canvas = recorder();
    const lineWindows = [
      {start:0,end:4}, {start:4,end:8,partial:{counts,cols:4,rtl}},
      {start:8,end:12,warning:true}
    ];
    plotting.drawTraces(canvas,[0,12],[{values:[0,1]}],{lineWindows,view:{xMin:4,xMax:11}});
    const [left,gap,right,missing] = canvas.bands;
    assert.deepEqual([gap.x,gap.w],[rtl?268:168,100]);
    assert.equal(gap.color,missing.color);
    assert.equal(left.color,right.color);
    assert.notEqual(left.color,gap.color);
  }
});

test("subpixel gaps use a top tick on green without scanning the counts array", () => {
  const counts = new Proxy({}, {get(){ throw new Error("Unnecessary lookup"); }});
  const canvas = recorder();
  const lineWindows = [
    {start:0,end:1,partial:{counts,cols:100000}}, {start:1,end:2}, {start:2,end:3,warning:true}
  ];
  plotting.drawTraces(canvas,[0,3],[{values:[0,1]}],{lineWindows});
  const [partial,tick,full,missing] = canvas.bands;
  assert.equal(partial.color,full.color);
  assert.notEqual(partial.color,missing.color);
  assert.equal(tick.y,partial.y);
  assert.ok(tick.h <= 5 && tick.w <= 4);
});

test("overview limits subpixel timeline draws to the screen width and keeps warnings", () => {
  const canvas = recorder();
  const lineWindows = Array.from({length:12000},(_,i) =>
    ({start:i,end:i+0.75,next:i+1,warning:i===9}));
  const view = plotting.drawTraces(canvas,[0,12000],[{values:[0,1]}],{lineWindows});
  assert.ok(canvas.bands.length <= view.plotWidth);
  assert.notEqual(canvas.bands[0].color,canvas.bands[1].color);
});

test("crowded line anchors have separate draggable labels with no initial time jump", () => {
  const canvas = recorder();
  const moves = [];
  const controller = new interactivePlot.TracePlotController(canvas, {
    onMarkerMove:(...args) => moves.push(args)
  });
  const markers = [{id:"Start",value:0},{id:"End",value:3},{id:"Next",value:5}];
  controller.setData([0,700],[{values:[1,2]}],{markers,lineWindows:[{start:0,end:3,next:5}]});
  const labels = canvas.text.filter(item => markers.some(m => m.id === item.label));
  assert.equal(labels.length,3);
  assert.ok(labels[1].x - labels[0].x > 25);
  assert.ok(labels[2].x - labels[1].x > 25);
  const event = {clientX:labels[1].x,clientY:labels[1].y+4,pointerId:1,preventDefault(){}};
  controller._pointerDown(event);
  controller._pointerMove(event);
  controller._pointerUp({...event,clientX:event.clientX+2});
  assert.deepEqual(moves,[["End",3,false],["End",5,true]]);
});

test("large sample count maps can be scaled without a spread argument overflow", () => {
  const counts = new Int32Array(1_000_000);
  counts[999_999] = 4;
  assert.deepEqual(plotting.heatmapBounds(counts),{minimum:0,maximum:4});
});
