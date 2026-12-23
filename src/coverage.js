(function(root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};

  // Matrix columns are shown in physical order. The instrument acquired
  // reversed rows in the opposite order, including alternating step scans.
  function acquiredColumn(params,row,col) {
    const reverse = (params.first_row_ltr === false) !==
      (params.scan_pattern === "serpentine" && row%2 === 1);
    return reverse ? params.cols-1-col : col;
  }

  function analyze(time,params,result) {
    const {rows,cols,sample_counts:counts,timing}=result;
    const line = result.method === "continuous_line";
    const propagated = line ? 0 : api.reconstruction.phaseRoundoff(params);
    const duration = line ? timing.bin_s : timing.window_width_s;
    const missing = new Int32Array(counts.length);
    const intervals = [0,0];
    const fullRows = [];
    let fullTiming = null;
    if (!line && duration < timing.point_period_s) {
      // Only offer the wider setting when ALL point intervals fit in a row.
      try {
        fullTiming=api.reconstruction.solvePhaseWindowTiming({
          ...params,window_mode:"fraction",window_fraction:1
        });
      } catch {
        fullTiming=null;
      }
    }
    function bounds(i,t) {
      const row = Math.floor(i/cols);
      const c = acquiredColumn(params,row,i%cols);
      if (line) {
        const a=t.row_starts_s[row];
        intervals[0]=a+(c/cols)*t.active_s;
        intervals[1]=c+1===cols ? t.row_ends_s[row] : a+((c+1)/cols)*t.active_s;
      } else {
        api.reconstruction.phaseInterval(params,t,row,c,intervals,0);
      }
    }
    function cut(edge,width) {
      return api.math.timeCut(edge,width,propagated);
    }
    function at(edge,width) {
      return api.math.lowerBound(time,cut(edge,width));
    }
    function widerCount(i) {
      if (!fullTiming) return 0;
      bounds(i,fullTiming);
      const w=fullTiming.window_width_s;
      return at(intervals[1],w)-at(intervals[0],w);
    }
    function detail(i,includeIndices=false) {
      bounds(i,timing);
      const [start,end]=intervals;
      const left=at(start,duration),right=at(end,duration);
      return {
        row:Math.floor(i/cols),col:i%cols,start,end,
        ...(includeIndices ? {left,right} : {}),
        before:left ? time[left-1] : null,after:right<time.length ? time[right] : null,
        outside:cut(end,duration)<=time[0] || cut(start,duration)>time[time.length-1],
        widerCount:counts[i]===0 ? widerCount(i) : 0
      };
    }

    let total=0,outside=0,recoverable=0,partialRows=0,outsideRows=0;
    for (let r=0;r<rows;r++) {
      let gaps=0, beyond=0;
      for (let c=0;c<cols;c++) {
        const i=r*cols+c;
        if (counts[i]!==0) continue;
        missing[total++]=i;
        gaps++;
        bounds(i,timing);
        if (cut(intervals[1],duration)<=time[0] || cut(intervals[0],duration)>time[time.length-1]) beyond++;
        if (widerCount(i)>0) recoverable++;
      }
      outside+=beyond;
      if (gaps===cols) {
        fullRows.push(r);
        if (beyond===cols) outsideRows++;
      } else if (gaps) partialRows++;
    }
    return {method:result.method,missing:missing.subarray(0,total),fullRows,partialRows,outsideRows,outside,recoverable,detail};
  }

  // Optional visualization only. Never change a measured value, extrapolate
  // across a line end or borrow a reading from the return or the next row.
  function preview(result,maxGap) {
    if (![0,1,3,5].includes(maxGap)) throw new Error("Unsupported gap preview length.");
    const {rows,cols,values,sample_counts:counts}=result;
    if (!maxGap) return {values,estimated:0};
    const out=values.slice();
    let estimated=0;
    for (let row=0;row<rows;row++) {
      const first=row*cols,last=first+cols;
      let i=first;
      while (i<last) {
        if (counts[i]!==0) { i++; continue; }
        const start=i;
        while (i<last && counts[i]===0) i++;
        const n=i-start;
        if (start===first || i===last || n>maxGap) continue;
        const a=values[start-1],b=values[i];
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        for (let k=0;k<n;k++) {
          const fraction=(k+1)/(n+1);
          out[start+k]=(1-fraction)*a+fraction*b;
        }
        estimated+=n;
      }
    }
    return {values:out,estimated};
  }

  api.coverage=Object.freeze({acquiredColumn,analyze,preview});
})(typeof window!=="undefined"?window:globalThis);
