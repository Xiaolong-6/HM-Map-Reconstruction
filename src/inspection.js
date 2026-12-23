(function(root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};
  function percent(count,total) {
    if (!total || !count) return "0%";
    if (count === total) return "100%";
    const n=100*count/total;
    if (n<0.001) return "<0.001%";
    if (n>99.999) return ">99.999%";
    return Number(n.toFixed(n<1 || n>99 ? 3 : 2))+"%";
  }

  // This is the longest pause between consecutive source readings, including
  // any return motion. It need not overlap a missing forward window.
  function longestInterval(time) {
    if(time.length<2) return null;
    let end=1;
    for(let i=2;i<time.length;i++) {
      if(time[i]-time[i-1]>time[end]-time[end-1]) end=i;
    }
    return {start:time[end-1],end:time[end],duration:time[end]-time[end-1]};
  }

  function summarize(map,processed) {
    let single=0, measured=0, invalid=0;
    for(let i=0;i<map.sample_counts.length;i++) {
      if (!map.sample_counts[i]) continue;
      measured++;
      if (map.sample_counts[i]===1) single++;
      if (processed && !Number.isFinite(processed.values[i])) invalid++;
    }
    return {total:map.values.length,measured,missing:map.values.length-measured,single,invalid};
  }

  function stats(series,left,right) {
    if (left===right) return null;
    const values=series.slice(left,right);
    const mean=api.math.mean(values);
    let sum=0;
    for(const v of values) sum+=(v-mean)**2;
    return {mean, median:api.math.median(values), std:Math.sqrt(sum/values.length)};
  }

  function pixel(report,matrix,values,row,col) {
    const index=row*matrix.cols+col;
    const d=report.detail(index,true);
    const count=matrix.sample_counts[index];
    return {...d,index,count,value:matrix.values[index],stats:stats(values,d.left,d.right)};
  }

  function formatTime(t) {
    return t==null ? "none" : Number(t.toPrecision(14))+" s";
  }

  function formatMs(t) {
    return Number((1000*t).toPrecision(5))+" ms";
  }

  function describe(cell,unit) {
    const {row,col,start,end,before,after,outside,widerCount,count}=cell;
    const head="Row "+(row+1)+" · Col "+(col+1)+" · ["+formatTime(start)+", "+formatTime(end)+") · ";
    if(!count) {
      const reason=widerCount ? widerCount+(widerCount===1?" reading":" readings")+" in the full step window." :
        outside ? "Outside the recorded time range." : "No timestamp in this window.";
      return head+reason+" Previous "+formatTime(before)+" · Next "+formatTime(after)+"."+
        (before!=null && after!=null ? " Interval "+formatMs(after-before)+"." : "");
    }
    const format=v=>api.displayUnits.formatDisplayValue(v,unit);
    return head+count+(count===1?" sample":" samples")+" · Mean "+format(cell.stats.mean)+
      " · Median "+format(cell.stats.median)+" · Std "+format(cell.stats.std)+" · Prepared values";
  }

  function panel(host,summary,gap,windowSeconds,analysis,missingAction,gapAction,compareAction) {
    host.hidden=!summary;
    host.replaceChildren();
    if (!summary) return;
    function metric(name,value,title,warn=false,action) {
      const box=document.createElement(action?"button":"div");
      if(action) {
        box.type="button";
        box.addEventListener("click",action);
      }
      box.title=title;
      box.className="metric"+(warn?" attention":"");
      const label=document.createElement("span");
      label.textContent=name;
      const number=document.createElement("strong");
      number.textContent=value;
      box.append(label,number);
      host.append(box);
    }
    const {measured,total,missing,single,invalid}=summary;
    metric("Valid pixels",measured+" / "+total,"Reconstructed pixels containing one or more measured samples");
    metric("Missing pixels",missing+" ("+percent(missing,total)+")","Windows with no timestamps. Click to inspect the first missing pixel.",missing>0,missing ? missingAction : null);
    metric("Single sample",single+" ("+percent(single,total)+")","Only one reading contributed. Fraction of all requested pixels.");
    metric("Max raw gap",gap?formatMs(gap.duration):"—","Longest interval between consecutive input timestamps anywhere in the recording, including idle and flyback. Click to locate it.",false,gap?.duration>0 ? gapAction : null);
    if(analysis) {
      metric("Processing invalid",invalid+" ("+percent(invalid,measured)+")","Measured pixels made non-finite by processing. Percentage of measured pixels.",invalid>0);
    } else {
      metric("Window / pixel",formatMs(windowSeconds),"Duration of a single pixel's sampling window");
      if (compareAction) metric("Compare",compareAction.label+" ↗","View measured coverage at different settings",false,compareAction.run);
    }
  }

  function crosshair(canvas,view,cell,flipped) {
    if (!cell || !view || cell.row==null) return;
    const x=cell.col+0.5,y=flipped ? view.rows-cell.row-0.5 : cell.row+0.5;
    if(x<view.xMin || x>view.xMax || y<view.yMin || y>view.yMax) return;
    const px=view.left+(x-view.xMin)*view.plotWidth/(view.xMax-view.xMin);
    const py=view.top+(y-view.yMin)*view.plotHeight/(view.yMax-view.yMin);
    const ctx=canvas.getContext("2d");
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(view.left,py);ctx.lineTo(view.right,py);
    ctx.moveTo(px,view.top);ctx.lineTo(px,view.bottom);
    ctx.lineWidth=3;ctx.strokeStyle="rgba(255,255,255,.92)";ctx.stroke();
    ctx.lineWidth=1.2;ctx.strokeStyle="#121a39";ctx.stroke();
    ctx.strokeRect(px-4,py-4,8,8);
    ctx.restore();
  }

  function hover(canvas,controller,state,unit,analysis,getPreview,getTrial) {
    const tip=document.getElementById("pixel-tip");
    const hide=()=>{ tip.hidden=true; };
    for(const name of ["pointerleave","pointerdown","wheel","pointercancel"]) canvas.addEventListener(name,hide);
    canvas.addEventListener("pointermove",e=>{
      const trial=getTrial?.();
      const m=trial || state.reconstruction;
      if(e.buttons || !m || (analysis && !state.processed)) return hide();
      const p=controller.cellAt(e);
      if(!p) return hide();
      const i=p.row*m.cols+p.col, count=m.sample_counts[i];
      const value=analysis?state.processed.values[i]:m.values[i];
      const display=unit();
      const f=v=>api.displayUnits.formatDisplayValue(v,display);
      let label=count ? (Number.isFinite(value)?"Measured":"Invalid after processing") : "Empty sampling window";
      if (!count && getPreview) {
        const estimate=getPreview()?.values[i];
        if (Number.isFinite(estimate)) label+=" · estimate "+f(estimate);
      }
      tip.textContent="Row "+(p.row+1)+"   Column "+(p.col+1)+"\n"+
        (analysis?"Processed":trial?"Timing preview":display.label)+"  "+(Number.isFinite(value)?f(value):"No data")+
        "\nSamples  "+count+"\n"+label;
      tip.hidden=false;
      tip.style.left=Math.max(6,Math.min(innerWidth-tip.offsetWidth-6,e.clientX+15))+"px";
      tip.style.top=Math.max(6,e.clientY+tip.offsetHeight+22<innerHeight?e.clientY+15:e.clientY-tip.offsetHeight-12)+"px";
    });
  }

  api.inspection=Object.freeze({percent,longestInterval,summarize,stats,pixel,describe,formatMs,formatTime,panel,crosshair,hover});
})(typeof window!=="undefined"?window:globalThis);
