const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/plotting.js");
require("../src/figure_export.js");
const f = globalThis.MapReconstructionWeb.figureExport;

const options = {
  minimum: 0, maximum: 2, palette: "Grayscale", inverted: false, flipY: true,
  missingColor: "#eebb33", scale: 1e6, width: 1200, height: 900,
  axisUnit: "mm", widthMm: 4, heightMm: 2, title: "Test <A> & B", label: "Current (µA)",
  ticks: [0,1,2],
};

test("figure pixels use display units, missing swatch, clipping, flip Y and palette direction", () => {
  const values = Float64Array.from([0, NaN, 1e-6, 3e-6]);
  const result = f.mapPixels(values, 2, 2, options);
  assert.deepEqual([...result.rgba], [
    128,128,128,255, 255,255,255,255,
    0,0,0,255, 238,187,51,255,
  ]);
  assert.equal(result.absent, 1);
  const inverse = f.mapPixels(values, 2, 2, {...options, inverted: true, flipY: false});
  assert.deepEqual([...inverse.rgba.slice(0,8)], [255,255,255,255,238,187,51,255]);
  assert.ok(Number.isNaN(values[1]));
  assert.throws(() => f.mapPixels([NaN], 1, 1, options), /finite processed/);
});

test("ticks are bounded, ordered and keep distinct values at large offsets", () => {
  assert.deepEqual(f.colorTicks(-2, 2, 3), [-2,0,2]);
  assert.deepEqual(f.colorTicks(-1, 1, 5, "-1, 0, 0.1, 1"), [-1,0,0.1,1]);
  assert.equal(new Set(f.tickLabels([1, 1+1e-8, 1+2e-8])).size, 3);
  assert.throws(() => f.colorTicks(0, 1, 5, "0,1,0.5"), /increase/);
  assert.throws(() => f.colorTicks(0, 1, 5, "0,2"), /increase/);
  assert.throws(() => f.colorTicks(0, 0, 3), /minimum/);
  assert.throws(() => f.checkSize(5000,5000), /megapixels/);
  assert.deepEqual(f.axisTicks(2, 0, true, 4), [{text:"1", fraction:0.75}, {text:"2",fraction:0.25}]);
  assert.deepEqual(f.axisTicks(60, 2, true, 2).map(t => t.fraction), [1,0.5,0]);
});

test("SVG embeds a local raster with editable labels, calibration and colorbar", () => {
  const pixels = f.mapPixels([0,NaN,1e-6,2e-6], 2, 2, options);
  const tiles = [{x:0,y:0,w:1,h:1,url:"data:image/png;base64,abc"}];
  const svg = f.figureSvg(2,2,options,pixels,tiles);
  assert.match(svg, /<image .*xlink:href="data:image\/png;base64,/);
  assert.match(svg, /<text .*Test &lt;A&gt; &amp; B<\/text>/);
  assert.match(svg, /Current \(µA\)/);
  assert.match(svg, /<linearGradient id="colorbar"/);
  assert.match(svg, /Missing \(1\)/);
  assert.match(svg, /X \/ mm/);
  assert.match(svg, /Y \/ mm/);
  assert.doesNotMatch(svg, /\bNaN\b|\bInfinity\b/);
  assert.throws(() => f.figureSvg(2,2,{...options,ticks:[0,0.001,2]},pixels,tiles),/overlap/);
});

test("baseline TIFF stores one lossless RGB strip and matching X/Y DPI", () => {
  const bytes = f.tiffBytes([255,0,0,255, 4,5,6,255], 2,1,600);
  const v = new DataView(bytes.buffer);
  assert.deepEqual([...bytes.slice(0,8)], [73,73,42,0,8,0,0,0]);
  const tags = {};
  for (let i=0; i<v.getUint16(8,true); i++) {
    const p = 10 + i*12;
    tags[v.getUint16(p,true)] = v.getUint32(p+8,true);
  }
  assert.equal(tags[256],2);
  assert.equal(tags[257],1);
  assert.equal(tags[259],1);
  assert.equal(tags[262],2);
  assert.equal(tags[279],6);
  assert.equal(tags[282],tags[283]);
  assert.equal(v.getUint32(tags[282],true), 600);
  assert.equal(v.getUint32(tags[282]+4,true), 1);
  assert.deepEqual([...bytes.subarray(tags[273])], [255,0,0,4,5,6]);
});

test("PNG pHYs replaces previous DPI without changing the image stream", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
  const once = await f.pngWithDpi(png, 300).arrayBuffer();
  const next = Buffer.from(await f.pngWithDpi(new Uint8Array(once), 600).arrayBuffer());
  assert.equal(next.length,png.length+21);
  assert.equal(next.toString("ascii",37,41),"pHYs");
  assert.equal(next.readUInt32BE(41),23622);
  assert.equal(next.readUInt32BE(45),23622);
  assert.equal(next[49],1);
  assert.deepEqual(next.subarray(54),png.subarray(33));
});
