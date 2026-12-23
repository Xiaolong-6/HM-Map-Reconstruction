(function (root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};

  // A translation preserves both acquisition periods. Moving just YA would
  // instead change the line period and accumulate drift down the map.
  function shiftParams(params, seconds) {
    if (!Number.isFinite(seconds)) throw new Error("Window shift must be finite.");
    if (params.start_s != null) {
      return api.continuous.normalizeParams({...params, start_s:Number(params.start_s) + seconds});
    }
    const shifted = api.reconstruction.normalizePhaseWindowParams({
      ...params, row_a_s:Number(params.row_a_s) + seconds, row_b_s:Number(params.row_b_s) + seconds
    });
    api.reconstruction.solvePhaseWindowTiming(shifted);
    return shifted;
  }

  // Restrict work to the visible slice. For dense traces keep each screen
  // column's extrema, separately for accepted and excluded observations.
  function observations(prepared, cell, start, end, columns, scale) {
    const {time_s:time, values} = prepared;
    const first = api.math.lowerBound(time, start), last = api.math.upperBound(time, end);
    const dense = last - first > columns;
    const outside = [], inside = [];
    let lo = Infinity, hi = -Infinity, bucket = -1, series, min, max;
    function flush() {
      if (!series) return;
      series.push(min);
      if (max !== min) series.push(max);
    }
    for (let i=first; i<last; i++) {
      const v = values[i] * scale;
      if (!Number.isFinite(v)) continue;
      lo = Math.min(lo,v);
      hi = Math.max(hi,v);
      // Respect the solver's half-open cuts, including decimal timestamp ties.
      const target = i >= cell.left && i < cell.right ? inside : outside;
      if (!dense) { target.push(i); continue; }
      const column = Math.floor(columns * ((time[i]-start)/(end-start)));
      if (column !== bucket || target !== series) {
        flush();
        bucket = column;
        series = target;
        min = max = i;
      } else {
        if (values[i] < values[min]) min = i;
        if (values[i] > values[max]) max = i;
      }
    }
    flush();
    return {outside, inside, lo, hi};
  }

  function draw(canvas, prepared, originalCell, previewCell, displayUnit, maxShiftSeconds = 0) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const ctx = api.plotting.clearCanvas(canvas);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0,0,w,h);
    if (!prepared || !originalCell || w<120 || h<72) return;
    const cell = previewCell || originalCell;
    const origin = originalCell.start + (originalCell.end-originalCell.start)/2;
    const {start:a,end:b,before,after} = originalCell;
    const width = b-a;
    // Reserve the entire slider range so the source dots stay stationary as
    // the trial moves. Also include nearby bracketing timestamps, but do not
    // zoom out to the end of the recording for a distant empty window.
    const margin = width + 1.1*maxShiftSeconds;
    const start = Math.min(a-margin,cell.start-width,Math.max(a-4*width,(before ?? a)-width/4));
    const end = Math.max(b+margin,cell.end+width,Math.min(b+4*width,(after ?? b)+width/4));
    const span = end-start;
    if (!(width>0 && span>0 && Number.isFinite(span))) return;
    const scale = displayUnit?.scale ?? 1;
    const {lo,hi,inside,outside} = observations(prepared,cell,start,end,w,scale);
    const hasData = lo<=hi;
    const ink = "#465972", blue = "#2457db";
    const top = 24, bottom = h-33;
    const fmt = api.plotting.formatTick;
    ctx.font = "11px Inter, Arial, sans-serif";
    ctx.fillStyle = ink;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(displayUnit?.axisLabel || "Signal", 6, 9, w-12);
    const pad = hi===lo ? Math.abs(hi)*0.01 || 1 : Math.max((hi-lo)*0.12,Math.abs(hi)*1e-6);
    const yMin = lo-pad, yMax = hi+pad;
    const ys = hasData ? [yMax,yMin] : [];
    if (hasData && bottom-top>=40) ys.push(yMin+(yMax-yMin)/2);
    const labels = ys.map(v=>Math.abs(v) > 1000*(yMax-yMin) ? Number(v.toPrecision(8)).toString() : fmt(v,yMax-yMin));
    const left = Math.min(w*0.4,Math.max(28,...labels.map(t=>ctx.measureText(t).width))+10);
    const right = w-10;
    const x = t=>left+((t-start)/span)*(right-left);
    const y = v=>bottom-((v-yMin)/(yMax-yMin))*(bottom-top);
    function line(x1,y1,x2,y2,color) {
      ctx.beginPath();
      ctx.moveTo(x1,y1);
      ctx.lineTo(x2,y2);
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    ctx.fillStyle = "#eaf1ff";
    ctx.fillRect(x(cell.start),top,x(cell.end)-x(cell.start),bottom-top);
    ctx.fillStyle = ink;
    ctx.textAlign = "right";
    ys.forEach((value,i)=>{
      line(left,y(value),right,y(value),"#dfe6f0");
      ctx.fillText(labels[i],left-6,y(value),left-8);
    });
    if (cell.start!==originalCell.start || cell.end!==originalCell.end) {
      ctx.setLineDash([4,3]);
      for (const t of [originalCell.start,originalCell.end]) line(x(t),top,x(t),bottom,ink);
      ctx.setLineDash([]);
    }
    for (const t of [cell.start,cell.end]) line(x(t),top,x(t),bottom,blue);
    const [factor,suffix] = span>=10 ? [1,"s"] : span>=0.001 ? [1e3,"ms"] : [1e6,"µs"];
    const target = span*factor/Math.max(3,Math.floor((right-left)/80));
    const base = 10**Math.floor(Math.log10(target));
    const step = [5,2.5,2,1].find(n=>n*base<=target)*base;
    ctx.textAlign = "center";
    const zero = x(origin);
    const spacing = step/(span*factor)*(right-left);
    const ticks = spacing>0 ? Math.ceil((right-left)/spacing) : 0;
    for (let k=-ticks; k<=ticks; k++) {
      const px = zero+k*spacing;
      const label = fmt(k*step,span*factor), size = ctx.measureText(label).width;
      if (px<left || px>right || px+size/2>w-2 || (k && size+6>spacing)) continue;
      line(px,bottom,px,bottom+3,ink);
      ctx.fillText(label,px,bottom+11);
    }
    ctx.fillText("Time from original center ("+suffix+")",w/2,h-7,w-8);
    if (!hasData) {
      ctx.fillText("No samples in view",(left+right)/2,(top+bottom)/2,right-left-6);
      return;
    }
    // Discrete marks only: a connecting curve could suggest measured values
    // where the instrument produced no readings.
    for (const series of [outside,inside]) {
      const radius = series.length > (right-left)/5 ? 1.4 : series===inside ? 3.5 : 2.6;
      ctx.fillStyle = series===inside ? blue : "#8698ae";
      ctx.beginPath();
      for (const i of series) {
        const px = x(prepared.time_s[i]), py = y(prepared.values[i]*scale);
        ctx.moveTo(px+radius,py);
        ctx.arc(px,py,radius,0,Math.PI*2);
      }
      ctx.fill();
    }
  }

  api.windowPreview = Object.freeze({shiftParams,draw});
})(typeof window !== "undefined" ? window : globalThis);
