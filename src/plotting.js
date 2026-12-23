(function (root) {
  "use strict";

  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};

  function clearCanvas(canvas) {
    const context = canvas.getContext("2d");
    const ratio = Math.max(1, root.devicePixelRatio || 1);
    const width = Math.max(1, Math.floor(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.floor(canvas.clientHeight * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    return context;
  }

  function traceDataBounds(timeS, series) {
    let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
    for (let index = 0; index < timeS.length; index += 1) {
      const x = timeS[index];
      if (!Number.isFinite(x)) continue;
      xMin = Math.min(xMin, x); xMax = Math.max(xMax, x);
      for (const item of series) {
        const scale = Number.isFinite(item.scale) ? item.scale : 1;
        const y = item.values[index] * scale;
        if (!Number.isFinite(y)) continue;
        yMin = Math.min(yMin, y); yMax = Math.max(yMax, y);
      }
    }
    if (!Number.isFinite(xMin) || !Number.isFinite(yMin)) return null;
    if (xMax === xMin) { xMin -= 0.5; xMax += 0.5; }
    if (yMax === yMin) {
      const pad = Math.max(Math.abs(yMin) * 0.01, 1e-12);
      yMin -= pad; yMax += pad;
    } else {
      const pad = (yMax - yMin) * 0.05;
      yMin -= pad; yMax += pad;
    }
    return Object.freeze({ xMin, xMax, yMin, yMax });
  }

  // Fit only visible traces. Keep the requested time span, even after
  // changing a baseline, engineering unit or polarity.
  function fitVisibleY(time,series,xMin,xMax) {
    const first=api.math.lowerBound(time,xMin),last=api.math.upperBound(time,xMax);
    let lo=Infinity,hi=-Infinity;
    for(const item of series) {
      for(let i=first;i<last;i++) {
        const y=item.values[i]*(item.scale??1);
        if(Number.isFinite(y)) {lo=Math.min(lo,y);hi=Math.max(hi,y);}
      }
    }
    const pad=Math.max((hi-lo)*0.08,Math.abs(hi)*1e-6,1e-12);
    return lo===Infinity ? {xMin,xMax} : {xMin,xMax,yMin:lo-pad,yMax:hi+pad};
  }

  function traceViewport(width, height, timeS, series, view) {
    const data = traceDataBounds(timeS, series);
    if (!data) return null;
    const requested = view || {};
    const xMin = Number.isFinite(requested.xMin) ? requested.xMin : data.xMin;
    const xMax = Number.isFinite(requested.xMax) ? requested.xMax : data.xMax;
    const yMin = Number.isFinite(requested.yMin) ? requested.yMin : data.yMin;
    const yMax = Number.isFinite(requested.yMax) ? requested.yMax : data.yMax;
    if (!(xMin < xMax) || !(yMin < yMax)) return null;
    const margin = { left: 68, right: 24, top: 25, bottom: 46 };
    const plotWidth = Math.max(1, width - margin.left - margin.right);
    const plotHeight = Math.max(1, height - margin.top - margin.bottom);
    return Object.freeze({
      xMin, xMax, yMin, yMax, data,
      left: margin.left, right: margin.left + plotWidth,
      top: margin.top, bottom: margin.top + plotHeight,
      plotWidth, plotHeight,
    });
  }

  function xToPixel(value, viewport) {
    return viewport.left + (value - viewport.xMin) / (viewport.xMax - viewport.xMin) * viewport.plotWidth;
  }
  function yToPixel(value, viewport) {
    return viewport.top + (1 - (value - viewport.yMin) / (viewport.yMax - viewport.yMin)) * viewport.plotHeight;
  }
  function pixelToX(pixel, viewport) {
    return viewport.xMin + (pixel - viewport.left) / viewport.plotWidth * (viewport.xMax - viewport.xMin);
  }
  function pixelToY(pixel, viewport) {
    return viewport.yMax - (pixel - viewport.top) / viewport.plotHeight * (viewport.yMax - viewport.yMin);
  }

  function formatTick(value, span) {
    const number=Number(value);
    if(!Number.isFinite(number))return String(number);
    if(number===0)return "0";
    const magnitude=Math.abs(number);
    const scale=Math.abs(Number(span));
    if(magnitude<1e-3||magnitude>=1e5||(Number.isFinite(scale)&&scale>0&&scale<1e-3)){
      return number.toExponential(3).replace(/\.0+e/,"e").replace(/(\.\d*?[1-9])0+e/,"$1e").replace("e+","e");
    }
    return Number(number.toPrecision(5)).toString();
  }

  function traceEnvelopeIndices(timeS, values, viewport, maxBuckets) {
    const length=Math.min(timeS ? timeS.length : 0, values ? values.length : 0);
    if(!length||!viewport)return [];
    const bucketCount=Math.max(1,Math.floor(maxBuckets||viewport.plotWidth||1));
    const buckets=Array.from({length:bucketCount},()=>null);
    const span=viewport.xMax-viewport.xMin;
    for(let index=0;index<length;index+=1){
      const x=timeS[index];
      if(!Number.isFinite(x)||x<viewport.xMin||x>viewport.xMax)continue;
      const rawBucket=Math.floor((x-viewport.xMin)/span*bucketCount);
      const bucketIndex=Math.max(0,Math.min(bucketCount-1,rawBucket));
      const value=values[index];
      let bucket=buckets[bucketIndex];
      if(!bucket){
        bucket=buckets[bucketIndex]={first:index,last:index,min:index,max:index,gap:null};
      }
      bucket.last=index;
      if(!Number.isFinite(value)){
        if(bucket.gap==null)bucket.gap=index;
        continue;
      }
      if(!Number.isFinite(values[bucket.min])||value<values[bucket.min])bucket.min=index;
      if(!Number.isFinite(values[bucket.max])||value>values[bucket.max])bucket.max=index;
    }
    const output=[];
    let previous=-1;
    for(const bucket of buckets){
      if(!bucket)continue;
      const candidates=[bucket.first,bucket.min,bucket.max,bucket.gap,bucket.last]
        .filter(index=>index!=null)
        .sort((a,b)=>a-b);
      for(const index of candidates){
        if(index!==previous){
          output.push(index);
          previous=index;
        }
      }
    }
    return output;
  }

  // Windows are chronological. Start one row before the left edge so that
  // zooming into a return interval still shows the corresponding flyback.
  function drawLineWindows(context, viewport, windows) {
    let low = 0, high = windows.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (windows[mid].start < viewport.xMin) low = mid + 1;
      else high = mid;
    }
    const active = "rgba(16,185,129,.12)";
    const flyback = "rgba(100,116,139,.20)";
    const warning = "rgba(234,88,12,.20)";
    function band(start, end, color) {
      const left = xToPixel(Math.max(viewport.xMin, start), viewport);
      const right = xToPixel(Math.min(viewport.xMax, end), viewport);
      if (!(right > left)) return;
      context.fillStyle = color;
      context.fillRect(left, viewport.top, right - left, viewport.plotHeight);
    }
    // At very high density, group subpixel rows per screen column. A warning
    // takes priority so it is still visible until the user zooms in.
    function tick(x, width) {
      context.fillStyle = "#ea580c";
      context.fillRect(x, viewport.top, Math.min(4, width), Math.min(5, viewport.plotHeight));
    }
    let column = -1, flagged = false, partial = false;
    function flushColumn() {
      if (column < 0) return;
      context.fillStyle = flagged ? warning : active;
      context.fillRect(column, viewport.top, 1, viewport.plotHeight);
      if (partial && !flagged) tick(column, 1);
    }
    const secondsPerPixel = (viewport.xMax - viewport.xMin) / viewport.plotWidth;
    for (let i = Math.max(0, low - 1); i < windows.length; i += 1) {
      const row = windows[i];
      if (row.start >= viewport.xMax) break;
      if (!(row.end > row.start)) continue;
      const next = row.next > row.end ? row.next : row.end;
      if (next <= viewport.xMin) continue;
      if (next - row.start < secondsPerPixel) {
        const x = Math.floor(xToPixel(Math.max(viewport.xMin, row.start), viewport));
        if (x !== column) {
          flushColumn();
          column = x;
          flagged = false;
          partial = false;
        }
        flagged = flagged || row.warning;
        partial = partial || row.partial;
        continue;
      }
      const bins = row.partial;
      const width = bins && (row.end - row.start) / bins.cols;
      if (bins && width >= secondsPerPixel) {
        // Inspect only visible bins, in acquisition order. Coalesce equal
        // neighbors so fractional pixel edges don't stripe a solid band.
        const first = Math.max(0, Math.floor((viewport.xMin - row.start) / width));
        const last = Math.min(bins.cols, Math.ceil((viewport.xMax - row.start) / width));
        let run = first, color = active;
        for (let c = first; c < last; c += 1) {
          const index = i * bins.cols + (bins.rtl ? bins.cols - 1 - c : c);
          const nextColor = bins.counts[index] === 0 ? warning : active;
          if (nextColor !== color) {
            band(row.start + run * width, row.start + c * width, color);
            run = c;
            color = nextColor;
          }
        }
        band(row.start + run * width, row.start + last * width, color);
      } else {
        band(row.start, row.end, row.warning ? warning : active);
        if (bins && row.end > viewport.xMin) {
          const x = xToPixel(Math.max(viewport.xMin, row.start), viewport);
          tick(x, xToPixel(Math.min(viewport.xMax, row.end), viewport) - x);
        }
      }
      band(row.end, next, flyback);
    }
    flushColumn();
  }

  // Start, end and next-row anchors can occupy a few pixels in a full-trace
  // view. Lay their draggable labels out in the margin in acquisition order.
  const markerFont = "700 11px Inter, Arial, sans-serif";
  function lineMarkerLabels(context, viewport, markers) {
    const labels = [];
    context.save();
    context.font = markerFont;
    for (const marker of markers) {
      const value = Number(marker.value);
      if (!Number.isFinite(value) || value < viewport.xMin || value > viewport.xMax) continue;
      const label = String(marker.label || marker.id || "");
      labels.push({marker, label, x:xToPixel(value, viewport), width:context.measureText(label).width+8});
    }
    context.restore();
    labels.sort((a,b) => a.x - b.x);
    let left = viewport.left;
    for (const box of labels) {
      box.left = Math.max(left, box.x - box.width / 2);
      left = box.left + box.width + 3;
    }
    let right = viewport.right;
    for (let i = labels.length - 1; i >= 0; i -= 1) {
      const box = labels[i];
      box.left = Math.min(box.left, right - box.width);
      right = box.left - 3;
    }
    return labels;
  }

  function drawTraces(canvas, timeS, series, options) {
    const context = clearCanvas(canvas);
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!timeS || !timeS.length || !series || !series.length) return null;
    const viewport = traceViewport(width, height, timeS, series, options && options.view);
    if (!viewport) return null;
    const margin = { left: viewport.left, right: width - viewport.right, top: viewport.top, bottom: height - viewport.bottom };
    const plotWidth = viewport.plotWidth, plotHeight = viewport.plotHeight;
    const { xMin, xMax, yMin, yMax } = viewport;
    const xPixel = value => xToPixel(value, viewport);
    const yPixel = value => yToPixel(value, viewport);

    if (options && options.lineWindows && options.lineWindows.length) {
      drawLineWindows(context, viewport, options.lineWindows);
    }
    if (options && options.regions) {
      for (const region of options.regions) {
        const start = Math.max(xMin, Math.min(xMax, Number(region.start_s)));
        const end = Math.max(xMin, Math.min(xMax, Number(region.end_s)));
        if (!(start < end)) continue;
        const left = xPixel(start), right = xPixel(end);
        context.fillStyle = region.color || "rgba(245,158,11,.14)";
        context.fillRect(left, viewport.top, Math.max(1, right - left), plotHeight);
      }
    }

    context.strokeStyle = "#e3e8f2";
    context.lineWidth = 1;
    context.fillStyle = "#68738a";
    context.font = "12px Inter, Arial, sans-serif";
    context.textAlign = "right";
    context.textBaseline = "middle";
    for (let tick = 0; tick <= 5; tick += 1) {
      const fraction = tick / 5, y = margin.top + fraction * plotHeight;
      context.beginPath(); context.moveTo(margin.left, y); context.lineTo(margin.left + plotWidth, y); context.stroke();
      context.fillText(formatTick(yMax - fraction * (yMax - yMin), yMax - yMin), margin.left - 8, y, margin.left - 29);
    }
    context.textAlign = "center";
    context.textBaseline = "top";
    for (let tick = 0; tick <= 5; tick += 1) {
      const fraction = tick / 5, x = margin.left + fraction * plotWidth;
      context.fillText(formatTick(xMin + fraction * (xMax - xMin), xMax - xMin), x, margin.top + plotHeight + 9);
    }

    const colors = ["#275fe6", "#d97706", "#168a62", "#7c3aed"];
    const envelopeBuckets = Math.max(320, Math.floor(plotWidth));
    series.forEach(function (item, seriesIndex) {
      context.strokeStyle = item.color || colors[seriesIndex % colors.length];
      context.lineWidth = item.width || 1.35;
      context.setLineDash(item.dash || []);
      context.beginPath();
      let started = false;
      const indices = traceEnvelopeIndices(timeS, item.values, viewport, envelopeBuckets);
      const dots = item.samples && indices.length <= Math.max(12,plotWidth/3);
      let lastTime;
      for (const index of indices) {
        const scale = Number.isFinite(item.scale) ? item.scale : 1;
        const value = item.values[index] * scale;
        if (!Number.isFinite(value)) { started = false; continue; }
        const x = xPixel(timeS[index]), y = yPixel(value);
        const gap=item.gap;
        const crossesGap=gap && lastTime<gap.start && timeS[index]>=gap.end;
        if (!started || crossesGap) { context.moveTo(x, y); started = true; }
        else context.lineTo(x, y);
        lastTime=timeS[index];
      }
      context.stroke();
      if (dots) {
        context.fillStyle = item.color || colors[seriesIndex % colors.length];
        const scale = Number.isFinite(item.scale) ? item.scale : 1;
        for (const index of indices) {
          const value=item.values[index]*scale;
          if (!Number.isFinite(value)) continue;
          context.fillRect(xPixel(timeS[index])-1.6,yPixel(value)-1.6,3.2,3.2);
        }
      }
      const sel=item.selected;
      if(sel && sel.right>sel.left) {
        const scale=item.scale??1;
        context.save();
        context.fillStyle=item.dotColor||"#d7401d";
        for(let i=sel.left;i<sel.right;i++) {
          const x=xPixel(timeS[i]),y=yPixel(item.values[i]*scale);
          if(x<viewport.left || x>viewport.right || y<viewport.top || y>viewport.bottom)continue;
          context.fillRect(x-2.6,y-2.6,5.2,5.2);
        }
        context.restore();
      }
    });
    context.setLineDash([]);

    if (options && options.markers) {
      context.save();
      context.font = markerFont;
      context.textBaseline = "top";
      const lineMode = Boolean(options.lineWindows);
      for (const marker of options.markers) {
        const value = Number(marker.value);
        if (!Number.isFinite(value) || value < xMin || value > xMax) continue;
        const x = xPixel(value);
        context.strokeStyle = marker.color || "#dc2626";
        context.lineWidth = 1.5;
        context.setLineDash(marker.dash || []);
        context.beginPath();
        context.moveTo(x, viewport.top);
        context.lineTo(x, viewport.bottom);
        context.stroke();
        context.setLineDash([]);
        if (lineMode) continue;
        const label = String(marker.label || marker.id || "");
        const width = context.measureText(label).width + 8;
        const left = Math.max(viewport.left, Math.min(viewport.right - width, x - width / 2));
        context.fillStyle = marker.color || "#dc2626";
        context.fillRect(left, viewport.top + 3, width, 18);
        context.fillStyle = "#fff";
        context.textAlign = "center";
        context.fillText(label, left + width / 2, viewport.top + 6);
      }
      if (lineMode) {
        for (const box of lineMarkerLabels(context, viewport, options.markers)) {
          const center = box.left + box.width / 2;
          context.fillStyle = context.strokeStyle = box.marker.color || "#dc2626";
          context.lineWidth = 1;
          context.beginPath();
          context.moveTo(center, viewport.top - 5);
          context.lineTo(box.x, viewport.top);
          context.stroke();
          context.fillRect(box.left, viewport.top - 23, box.width, 18);
          context.fillStyle = "#fff";
          context.textAlign = "center";
          context.fillText(box.label, center, viewport.top - 20);
        }
      }
      context.restore();
    }

    context.fillStyle = "#344054";
    context.textAlign = "center";
    context.textBaseline = "bottom";
    context.fillText("Elapsed time / s", margin.left + plotWidth / 2, height - 7);
    context.save();
    context.translate(15, margin.top + plotHeight / 2);
    context.rotate(-Math.PI / 2);
    context.fillText((options && options.yLabel) || "Signal", 0, 0);
    context.restore();
    return viewport;
  }

  function drawTrace(canvas, timeS, values, options) {
    drawTraces(canvas, timeS, [{ values }], options);
  }

  const PALETTES = Object.freeze({
    Viridis: Object.freeze([[68,1,84],[59,82,139],[33,145,140],[94,201,98],[253,231,37]]),
    Plasma: Object.freeze([[13,8,135],[126,3,168],[204,71,120],[248,149,64],[240,249,33]]),
    Inferno: Object.freeze([[0,0,4],[87,15,109],[187,55,84],[249,142,8],[252,255,164]]),
    Magma: Object.freeze([[0,0,4],[81,18,124],[183,55,121],[251,135,97],[252,253,191]]),
    Cividis: Object.freeze([[0,32,77],[40,80,113],[87,117,119],[149,151,111],[253,234,69]]),
    Grayscale: Object.freeze([[0,0,0],[255,255,255]]),
  });

  function paletteStops(name, inverted) {
    const source = PALETTES[name] || PALETTES.Viridis;
    const stops = source.map(rgb => rgb.slice());
    if (inverted) stops.reverse();
    return stops;
  }

  function heatmapBounds(values, options) {
    // A dense map can exceed the engine's argument limit for Math.min(...values).
    let minimum = Infinity, maximum = -Infinity;
    for (const value of values || []) {
      if (!Number.isFinite(value)) continue;
      minimum = Math.min(minimum, value);
      maximum = Math.max(maximum, value);
    }
    if (minimum === Infinity) return null;
    const requested = options && options.levels;
    if (requested && Number.isFinite(requested.minimum) && Number.isFinite(requested.maximum) && requested.minimum < requested.maximum) {
      minimum = requested.minimum;
      maximum = requested.maximum;
    } else if (maximum === minimum) { minimum -= 0.5; maximum += 0.5; }
    return Object.freeze({ minimum, maximum });
  }

  function heatmapDisplayIndex(index, rows, cols, flipY) {
    const row = Math.floor(index / cols), col = index % cols;
    const displayRow = flipY ? rows - 1 - row : row;
    return displayRow * cols + col;
  }

  function physicalExtent(mm, unit) {
    const scale = unit === "mm" ? 1 : unit === "µm" ? 1000 : 0;
    const extent = mm * scale;
    return Number.isFinite(extent) && extent > 0 ? extent : null;
  }

  function heatmapViewport(width,height,rows,cols,view,options) {
    if(!(rows>0)||!(cols>0))return null;
    const requested=view||{};
    let xMin=Number.isFinite(requested.xMin)?requested.xMin:0;
    let xMax=Number.isFinite(requested.xMax)?requested.xMax:cols;
    let yMin=Number.isFinite(requested.yMin)?requested.yMin:0;
    let yMax=Number.isFinite(requested.yMax)?requested.yMax:rows;
    if(!(xMin<xMax)||!(yMin<yMax))return null;
    xMin=Math.max(0,Math.min(cols,xMin));xMax=Math.max(0,Math.min(cols,xMax));
    yMin=Math.max(0,Math.min(rows,yMin));yMax=Math.max(0,Math.min(rows,yMax));
    if(!(xMin<xMax)||!(yMin<yMax))return null;
    const xExtent=physicalExtent(options&&options.widthMm,options&&options.axisUnit);
    const yExtent=physicalExtent(options&&options.heightMm,options&&options.axisUnit);
    const margin={left:yExtent?70:48,right:94,top:32,bottom:44};
    const availableWidth=Math.max(1,width-margin.left-margin.right);
    const availableHeight=Math.max(1,height-margin.top-margin.bottom);
    // Keep view/pan coordinates in bin units; only physical displays with
    // both axes calibrated have enough information to scale pixel aspect.
    const pitchRatio=xExtent&&yExtent?(xExtent/cols)/(yExtent/rows):1;
    const aspect=(xMax-xMin)/(yMax-yMin)*pitchRatio;
    let plotWidth=availableWidth,plotHeight=plotWidth/aspect;
    if(plotHeight>availableHeight){
      plotHeight=availableHeight;
      plotWidth=plotHeight*aspect;
    }
    const left=margin.left+(availableWidth-plotWidth)/2;
    const top=margin.top+(availableHeight-plotHeight)/2;
    return Object.freeze({
      xMin,xMax,yMin,yMax,xExtent,yExtent,
      fullXMin:0,fullXMax:cols,fullYMin:0,fullYMax:rows,
      left,right:left+plotWidth,top,bottom:top+plotHeight,
      plotWidth,plotHeight,width,height,rows,cols,
    });
  }

  function mapPixelToData(x,y,viewport) {
    return Object.freeze({
      x:viewport.xMin+(x-viewport.left)/viewport.plotWidth*(viewport.xMax-viewport.xMin),
      y:viewport.yMin+(y-viewport.top)/viewport.plotHeight*(viewport.yMax-viewport.yMin),
    });
  }

  function mapIndexTicks(min,max,total,maxTicks) {
    const limit=Math.max(2,Math.floor(maxTicks||5));
    const first=Math.max(0,Math.ceil(min-0.5));
    const last=Math.min(total-1,Math.floor(max-0.5));
    if(last<first)return [];
    const count=last-first+1;
    if(count<=limit){
      return Array.from({length:count},(_,offset)=>{
        const index=first+offset;
        return Object.freeze({index,coordinate:index+0.5,label:index+1});
      });
    }
    const step=Math.max(1,Math.ceil((count-1)/(limit-1)));
    const indices=[];
    for(let index=first;index<=last;index+=step)indices.push(index);
    if(indices[indices.length-1]!==last)indices.push(last);
    return indices.map(index=>Object.freeze({index,coordinate:index+0.5,label:index+1}));
  }

  // Physical spans are measured edge to edge. The center of bin i (zero
  // based) is at (i + 0.5) * extent / total. Labels follow the visible crop.
  function mapAxisTicks(min, max, total, extent, reversed, pixels, spacing) {
    if (!extent) {
      const ticks = mapIndexTicks(min, max, total, 5);
      return reversed ? ticks.map(t => ({coordinate:t.coordinate, label:total-t.index})) : ticks;
    }
    const intervals = pixels >= 4 * spacing ? 4 : pixels >= 2 * spacing ? 2 : 1;
    const span = (max - min) / total * extent;
    return Array.from({length:intervals + 1}, (_, i) => {
      const coordinate = min + (max - min) * (i / intervals);
      const value = (reversed ? total - coordinate : coordinate) / total * extent;
      const precision = Math.max(5, Math.ceil(Math.log10(total / (max - min))) + 3);
      const label = precision > 5 ? String(Number(value.toPrecision(precision))) : formatTick(value, span);
      return {coordinate, label};
    });
  }

  function bilinearValue(values, rows, cols, rowCoordinate, colCoordinate) {
    if(!values||rows<1||cols<1||values.length!==rows*cols)return NaN;
    const row=Math.max(0,Math.min(rows-1,Number(rowCoordinate)));
    const col=Math.max(0,Math.min(cols-1,Number(colCoordinate)));
    if(!Number.isFinite(row)||!Number.isFinite(col))return NaN;
    const r0=Math.floor(row),r1=Math.min(rows-1,r0+1);
    const c0=Math.floor(col),c1=Math.min(cols-1,c0+1);
    const fy=row-r0,fx=col-c0;
    const samples=[
      [values[r0*cols+c0],(1-fx)*(1-fy)],
      [values[r0*cols+c1],fx*(1-fy)],
      [values[r1*cols+c0],(1-fx)*fy],
      [values[r1*cols+c1],fx*fy],
    ];
    let value=0,total=0;
    for(const sample of samples){
      const weight=sample[1];
      if(weight<=1e-12)continue;
      if(!Number.isFinite(sample[0]))return NaN;
      value+=sample[0]*weight;
      total+=weight;
    }
    return total>0?value/total:NaN;
  }

  function smoothHeatmapRaster(values, rows, cols, viewport, width, height, flipY) {
    const rasterWidth=Math.max(2,Math.floor(width));
    const rasterHeight=Math.max(2,Math.floor(height));
    const output=new Float64Array(rasterWidth*rasterHeight);
    output.fill(NaN);
    const raster=Object.freeze({values:output,width:rasterWidth,height:rasterHeight});
    if(!values||rows<1||cols<1||values.length!==rows*cols)return raster;
    for(let y=0;y<rasterHeight;y+=1){
      const dataY=viewport.yMin+(y+0.5)/rasterHeight*(viewport.yMax-viewport.yMin);
      const rowCoordinate=(flipY?rows-dataY:dataY)-0.5;
      const displayRow=Math.floor(dataY);
      const sourceRow=flipY?rows-1-displayRow:displayRow;
      for(let x=0;x<rasterWidth;x+=1){
        const dataX=viewport.xMin+(x+0.5)/rasterWidth*(viewport.xMax-viewport.xMin);
        // The pixel view determines the missing-data mask. A missing neighbor
        // prevents interpolation, but must not erase a measured bin.
        const owner=values[sourceRow*cols+Math.floor(dataX)];
        if(!Number.isFinite(owner))continue;
        const smooth=bilinearValue(values,rows,cols,rowCoordinate,dataX-0.5);
        output[y*rasterWidth+x]=Number.isFinite(smooth)?smooth:owner;
      }
    }
    return raster;
  }

  function drawHeatmap(canvas, values, rows, cols, options) {
    const context=clearCanvas(canvas);
    if(!rows||!cols||!values||values.length!==rows*cols)return null;
    const limits=heatmapBounds(values,options);
    if(!limits)return null;
    const viewport=heatmapViewport(canvas.clientWidth,canvas.clientHeight,rows,cols,options&&options.view,options);
    if(!viewport)return null;
    const minimum=limits.minimum,maximum=limits.maximum;
    const stops=(options&&options.counts)
      ? [[239,246,255],[96,165,250],[23,62,140]]
      : paletteStops(
          options&&options.palette?options.palette:"Viridis",
          Boolean(options&&options.inverted),
        );
    function colorAt(fraction){
      const t=Math.max(0,Math.min(1,fraction))*(stops.length-1);
      const left=Math.floor(t),right=Math.min(stops.length-1,left+1),f=t-left;
      return [0,1,2].map(channel=>Math.round(stops[left][channel]*(1-f)+stops[right][channel]*f));
    }
    const flipY=Boolean(options&&options.flipY);
    const smooth=Boolean(options&&options.smooth)&&!(options&&options.counts);
    const source=document.createElement("canvas");
    let sourceValues,sourceWidth,sourceHeight;
    if(smooth){
      const maxSide=900;
      const raster=smoothHeatmapRaster(
        values,rows,cols,viewport,
        Math.max(2,Math.min(maxSide,Math.round(viewport.plotWidth))),
        Math.max(2,Math.min(maxSide,Math.round(viewport.plotHeight))),
        flipY,
      );
      sourceValues=raster.values;sourceWidth=raster.width;sourceHeight=raster.height;
    }else{
      sourceValues=new Float64Array(rows*cols);
      sourceValues.fill(NaN);
      for(let index=0;index<values.length;index+=1){
        sourceValues[heatmapDisplayIndex(index,rows,cols,flipY)]=values[index];
      }
      sourceWidth=cols;sourceHeight=rows;
    }
    source.width=sourceWidth;source.height=sourceHeight;
    const sourceContext=source.getContext("2d");
    const image=sourceContext.createImageData(sourceWidth,sourceHeight);
    const missing=/^#[0-9a-f]{6}$/i.test(options?.missingColor) ?
      options.missingColor.slice(1).match(/../g).map(c=>parseInt(c,16)) : null;
    for(let index=0;index<sourceValues.length;index+=1){
      const target=index*4,value=sourceValues[index];
      if(!Number.isFinite(value)){
        if(missing) {image.data.set(missing,target);image.data[target+3]=255;}
        continue;
      }
      const color=colorAt((value-minimum)/(maximum-minimum));
      image.data[target]=color[0];image.data[target+1]=color[1];image.data[target+2]=color[2];image.data[target+3]=255;
    }
    sourceContext.putImageData(image,0,0);
    context.imageSmoothingEnabled=false;
    if(smooth){
      context.drawImage(source,viewport.left,viewport.top,viewport.plotWidth,viewport.plotHeight);
    }else{
      context.drawImage(
        source,
        viewport.xMin,viewport.yMin,viewport.xMax-viewport.xMin,viewport.yMax-viewport.yMin,
        viewport.left,viewport.top,viewport.plotWidth,viewport.plotHeight,
      );
    }

    context.save();
    context.strokeStyle="#94a3b8";
    context.lineWidth=1;
    context.strokeRect(viewport.left+.5,viewport.top+.5,viewport.plotWidth-1,viewport.plotHeight-1);
    context.fillStyle="#68738a";
    context.font="12px Inter, Arial, sans-serif";
    context.textBaseline="top";
    context.textAlign="center";
    const xTicks=mapAxisTicks(viewport.xMin,viewport.xMax,cols,viewport.xExtent,false,viewport.plotWidth,56);
    for(const tick of xTicks){
      const x=viewport.left+(tick.coordinate-viewport.xMin)/(viewport.xMax-viewport.xMin)*viewport.plotWidth;
      context.beginPath();context.moveTo(x,viewport.bottom);context.lineTo(x,viewport.bottom+4);context.stroke();
      context.fillText(String(tick.label),x,viewport.bottom+7);
    }
    context.textBaseline="middle";
    context.textAlign="right";
    const yTicks=mapAxisTicks(viewport.yMin,viewport.yMax,rows,viewport.yExtent,flipY,viewport.plotHeight,24);
    for(const tick of yTicks){
      const y=viewport.top+(tick.coordinate-viewport.yMin)/(viewport.yMax-viewport.yMin)*viewport.plotHeight;
      context.beginPath();context.moveTo(viewport.left-4,y);context.lineTo(viewport.left,y);context.stroke();
      context.fillText(String(tick.label),viewport.left-7,y);
    }
    context.fillStyle="#344054";
    context.textAlign="center";
    context.textBaseline="bottom";
    const xLabel=viewport.xExtent?"X / "+options.axisUnit:(options&&options.xLabel)||"Column";
    const yLabel=viewport.yExtent?"Y / "+options.axisUnit:(options&&options.yLabel)||"Row";
    context.fillText(xLabel,viewport.left+viewport.plotWidth/2,canvas.clientHeight-4);
    context.save();
    context.translate(12,viewport.top+viewport.plotHeight/2);
    context.rotate(-Math.PI/2);
    context.fillText(yLabel,0,0);
    context.restore();

    if(!options||options.colorbar!==false){
      const scale=options&&Number.isFinite(options.scale)?options.scale:1;
      const unit=options&&options.unit?String(options.unit):"";
      const barX=viewport.right+18,barY=viewport.top,barW=11,barH=viewport.plotHeight;
      const gradient=context.createLinearGradient(0,barY,0,barY+barH);
      stops.forEach((rgb,index)=>{
        const fraction=stops.length===1?0:index/(stops.length-1);
        const reversed=stops[stops.length-1-index];
        gradient.addColorStop(fraction,"rgb("+reversed.join(",")+")");
      });
      context.fillStyle=gradient;
      context.fillRect(barX,barY,barW,barH);
      context.strokeStyle="#94a3b8";
      context.strokeRect(barX+.5,barY+.5,barW-1,barH-1);
      context.fillStyle="#4b5870";
      context.font="11px ui-monospace,SFMono-Regular,Menlo,Consolas,DejaVu Sans Mono,monospace";
      context.textAlign="left";
      context.textBaseline="top";
      context.fillText(formatTick(maximum*scale,(maximum-minimum)*scale),barX+16,barY,canvas.clientWidth-barX-20);
      context.textBaseline="bottom";
      context.fillText(formatTick(minimum*scale,(maximum-minimum)*scale),barX+16,barY+barH,canvas.clientWidth-barX-20);
      if(unit){
        context.save();
        context.translate(barX+34,barY+barH/2);
        context.rotate(-Math.PI/2);
        context.textAlign="center";context.textBaseline="bottom";
        context.fillText(unit,0,0);
        context.restore();
      }
    }
    context.restore();
    return viewport;
  }

  function drawHistogram(canvas, histogram, options) {
    const context=clearCanvas(canvas);
    if(!histogram||!histogram.counts.length)return;
    const scale=options&&Number.isFinite(options.scale)?options.scale:1;
    const unit=options&&options.unit?String(options.unit):"";
    const width=canvas.clientWidth,height=canvas.clientHeight;
    const margin={left:58,right:26,top:54,bottom:50};
    const pw=Math.max(1,width-margin.left-margin.right),ph=Math.max(1,height-margin.top-margin.bottom);
    const maxCount=histogram.counts.reduce((max,n)=>Math.max(max,n),1);
    const minimum=histogram.minimum*scale,maximum=histogram.maximum*scale;
    const span=maximum-minimum;
    const stops=paletteStops(
      options&&options.palette?options.palette:"Viridis",
      Boolean(options&&options.inverted),
    );
    function colorAt(fraction){
      const t=Math.max(0,Math.min(1,fraction))*(stops.length-1);
      const left=Math.floor(t),right=Math.min(stops.length-1,left+1),f=t-left;
      return [0,1,2].map(channel=>Math.round(stops[left][channel]*(1-f)+stops[right][channel]*f));
    }

    context.font="12px Inter, Arial, sans-serif";
    context.lineWidth=1;
    context.textBaseline="middle";

    for(let tick=0;tick<=4;tick+=1){
      const fraction=tick/4;
      const y=margin.top+(1-fraction)*ph;
      const count=maxCount*fraction;
      context.strokeStyle="#e3e8f2";
      context.beginPath();context.moveTo(margin.left,y);context.lineTo(margin.left+pw,y);context.stroke();
      context.fillStyle="#68738a";
      context.textAlign="right";
      context.fillText(formatTick(count,maxCount),margin.left-7,y);
    }

    for(let tick=0;tick<=4;tick+=1){
      const fraction=tick/4;
      const x=margin.left+fraction*pw;
      const value=minimum+fraction*span;
      context.strokeStyle="#edf1f6";
      context.beginPath();context.moveTo(x,margin.top);context.lineTo(x,margin.top+ph);context.stroke();
      context.fillStyle="#68738a";
      context.textAlign="center";
      context.textBaseline="top";
      context.fillText(formatTick(value,span),x,margin.top+ph+7);
      context.textBaseline="middle";
    }

    for(let i=0;i<histogram.counts.length;i+=1){
      const x0=margin.left+i*pw/histogram.counts.length;
      const x1=margin.left+(i+1)*pw/histogram.counts.length;
      const barHeight=histogram.counts[i]/maxCount*ph;
      const rgb=colorAt((i+0.5)/histogram.counts.length);
      context.fillStyle="rgb("+rgb.join(",")+")";
      context.fillRect(x0+0.5,margin.top+ph-barHeight,Math.max(1,x1-x0-1),barHeight);
    }

    context.strokeStyle="#94a3b8";
    context.strokeRect(margin.left+.5,margin.top+.5,pw-1,ph-1);

    context.fillStyle="#344054";
    context.font="12px Inter, Arial, sans-serif";
    context.textAlign="center";
    context.textBaseline="bottom";
    context.fillText(unit?"Value / "+unit:"Value",margin.left+pw/2,height-4);
    context.save();
    context.translate(13,margin.top+ph/2);
    context.rotate(-Math.PI/2);
    context.fillText("Count",0,0);
    context.restore();

    context.fillStyle="#4b5870";
    context.font="11px ui-monospace,SFMono-Regular,Menlo,Consolas,DejaVu Sans Mono,monospace";
    context.textAlign="right";
    context.textBaseline="top";
    const suffix=unit?" "+unit:"";
    context.fillText(
      "n="+histogram.shown_count+
      "  mean="+formatTick(histogram.mean*scale,span)+suffix+
      "  median="+formatTick(histogram.median*scale,span)+suffix,
      width-margin.right,
      32, Math.max(100,width-margin.right-14)
    );
  }

  api.plotting = Object.freeze({
    clearCanvas, fitVisibleY, drawTrace, drawTraces, lineMarkerLabels,
    traceDataBounds, traceViewport, traceEnvelopeIndices, xToPixel, yToPixel, pixelToX, pixelToY, formatTick,
    paletteStops, heatmapBounds, heatmapDisplayIndex, heatmapViewport, mapIndexTicks, mapPixelToData, bilinearValue, smoothHeatmapRaster, drawHeatmap, drawHistogram
  });
})(typeof window !== "undefined" ? window : globalThis);
