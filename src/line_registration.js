(function(root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const wrap = x => x - Math.floor(x);

  // The interpolation below is only used to locate candidate motion windows.
  // Binning always reads the original timestamps and measured values.
  function trace(time, values, rows) {
    if (!Number.isInteger(rows) || rows < 2 || rows > 4096) {
      throw new Error("Automatic line timing needs 2–4096 rows. Use manual timing for other sizes.");
    }
    const reg = api.registrationRecommendation;
    const sampled = reg.resampleUniform(time, values, Math.min(120000, Math.max(8192, rows * 640)));
    if (time.length < 16 * rows || sampled.normalized.length < 16 * rows) {
      throw new Error("Too few readings for automatic line timing. Set line timing manually.");
    }
    const { normalized: z, dt, tMin, tMax, duration } = sampled;
    const scale = api.math.quantile(z, 0.95) - api.math.quantile(z, 0.05);
    if (!(scale > 0)) throw new Error("Insufficient signal contrast. Enter line timing manually.");
    const y = Float64Array.from(z, x => x / scale);
    const edge = Float64Array.from(y, (x, j) => j ? Math.min(0.35, Math.abs(x - y[j-1])) : 0);
    const at = t => {
      const i = (t - tMin) / dt;
      const j = Math.floor(i);
      if (j < 0 || j >= y.length-1) return NaN;
      return y[j] + (i-j) * (y[j+1]-y[j]);
    };
    return { tMin, tMax, duration, dt, edge, at, rows };
  }

  // Integer-lag peak followed by a multi-line refinement. A small timing error
  // per cycle would otherwise accumulate over the full scan.
  function cadence(t) {
    const {edge, rows, duration, dt} = t;
    const expected = duration / rows / dt;
    const minLag = Math.max(8, Math.floor(0.57 * expected));
    const maxLag = Math.min(edge.length-8, Math.ceil(1.13 * expected));
    function similarity(lag) {
      let a=0, b=0, c=0;
      const step = Math.max(1, Math.floor((edge.length-lag) / 14000));
      for (let i=0; i+lag<edge.length; i+=step) {
        const x=edge[i], y=edge[i+lag];
        a+=x*x; b+=y*y; c+=x*y;
      }
      return a && b ? c / Math.sqrt(a*b) : 0;
    }
    function peak(lo, hi, step) {
      let best={lag:lo, score:-1};
      for (let lag=lo; lag<=hi; lag+=step) {
        const score=similarity(lag);
        if (score>best.score) best={lag,score};
      }
      return best;
    }
    const step = Math.max(1, Math.ceil((maxLag-minLag)/900));
    let best = peak(minLag, maxLag, step);
    if (step>1) best = peak(Math.max(minLag,best.lag-step), Math.min(maxLag,best.lag+step), 1);
    let lag = best.lag;
    const span = Math.min(10, Math.floor(rows / 4));
    for (let k=2; k<=span; k++) {
      const center = Math.round(k*lag);
      const radius = Math.max(2, Math.floor(lag*0.045));
      const refined = peak(center-radius, center+radius, Math.max(1,Math.floor(radius/100)));
      if (refined.score >= best.score*0.36) lag = refined.lag / k;
    }
    if (best.score<0.08) throw new Error("No reliable line cycle. Check row count or set line timing manually.");
    return { period:lag*dt, score:best.score };
  }

  // Match a compressed return to the following forward profile. Flat
  // regions are not timing evidence.
  function mirror(t, start, duration, ratio, count) {
    let a=0,b=0,aa=0,bb=0,ab=0,n=0;
    for (let j=0; j<count; j++) {
      const u=(j+0.5)*duration/count;
      const x=t.at(start+u), y=t.at(start-u/ratio);
      if (!Number.isFinite(x+y)) continue;
      a+=x; b+=y; aa+=x*x; bb+=y*y; ab+=x*y; n++;
    }
    if (n<count*0.8) return 0;
    aa-=a*a/n; bb-=b*b/n;
    if (Math.min(aa,bb)<0.0004*n) return 0;
    // A quiet retrace can falsely match a second feature inside the
    // forward pass. Check amplitude and offset as well as correlation.
    const balance=Math.min(aa,bb)/Math.max(aa,bb);
    if (balance<0.56) return 0;
    return 2*(ab-a*b/n)/(aa+bb+(a-b)*(a-b)/n);
  }

  // A long run of near-flat windows rules out a fast return that would
  // otherwise have to cross the device inside that interval.
  function idleRun(t, period) {
    const n=160;
    const quiet=[];
    const lines=Math.min(t.rows-1,64);
    for (let j=0; j<n; j++) {
      let flat=0, measured=0;
      for (let r=0; r<lines; r++) {
        const a=t.tMin+(Math.round(r*(t.rows-1)/lines)+j/n)*period;
        let lo=Infinity,hi=-Infinity;
        for (let k=-3;k<=3;k++) {
          const y=t.at(a+k*period/n);
          lo=Math.min(lo,y); hi=Math.max(hi,y);
        }
        if (Number.isFinite(hi-lo)) {
          measured++;
          if (hi-lo<0.035) flat++;
        }
      }
      quiet.push(measured>0 && flat>measured*0.68);
    }
    let longest=0, end=0, len=0;
    for (let j=0;j<2*n;j++) {
      len=quiet[j%n] ? len+1 : 0;
      if (len>longest) { longest=len; end=j+1; }
    }
    return {duration:Math.min(1,longest/n)*period, end:wrap(end/n)};
  }
  function matchReturn(t, period, knownActive) {
    // Look for a common reversal phase, but permit a few percent of line
    // jitter. Averaging the traces first would smear narrow features.
    const count=Math.min(t.rows-1,24);
    const n=360;
    const origins=Array.from({length:count}, (_,j) => t.tMin +
      Math.round((j+0.5)*(t.rows-1)/count)*period);
    let best={score:0,ratio:1,phase:0};
    function candidate(ratio) {
      const span=knownActive || period*ratio/(ratio+1)*0.88;
      if (span*(1+1/ratio)>period*1.04) return;
      const scores=new Float64Array(n);
      const radius=Math.floor(n*0.055);
      for (const origin of origins) {
        const profile=new Float64Array(n);
        for(let j=0;j<n;j++) {
          const corr=mirror(t,origin+j/n*period,span,ratio,64);
          if(corr<=0) continue;
          for(let k=-radius;k<=radius;k++) {
            const i=(j+k+n)%n;
            profile[i]=Math.max(profile[i],corr-0.18*Math.abs(k)/radius);
          }
        }
        for(let j=0;j<n;j++) scores[j]+=profile[j]/count;
      }
      for(let j=0;j<n;j++) if(scores[j]>best.score) best={score:scores[j],ratio,phase:j/n};
    }
    for (let k=1.5; k<=6.01; k+=0.25) candidate(k);
    const coarse=best;
    for (let k=-4;k<=4;k++) if (k) candidate(coarse.ratio+k*0.05);
    const idle=idleRun(t,period);
    // A blank interval comparable to the entire non-forward duration
    // indicates an idle return. Correlation then often matches two different
    // features of the same forward pass. Refuse that drift correction.
    if (idle.duration > Math.max(0.28*period,0.8*(period-(knownActive||0.6*period)))) {
      return {score:0,ratio:null};
    }
    const moving=period-idle.duration;
    const turnError=wrap(idle.end+moving/period/(1+best.ratio)-best.phase+0.5)-0.5;
    // A plateau inside the device is not necessarily a turnaround. Use a
    // detected pause only if it ends at the expected reverse pass.
    const activeFraction=Math.abs(turnError)<0.04 && idle.duration>period*0.03 ?
      moving/period : 0.88;
    best.active=period*activeFraction*best.ratio/(best.ratio+1);
    return best;
  }
  // With a quiet return, seek the contiguous interval that best separates
  // active and idle edge energy. This is a fallback, not a velocity estimate.
  function quietReturn(t, period, knownActive) {
    const n=128, sum = new Float64Array(n), counts=new Int32Array(n);
    for (let j=1; j<t.edge.length; j++) {
      const i=Math.floor(wrap(j*t.dt/period)*n);
      sum[i]+=Math.sqrt(t.edge[j]); counts[i]++;
    }
    const prefix=new Float64Array(2*n+1);
    for (let i=0;i<2*n;i++) prefix[i+1]=prefix[i]+sum[i%n]/Math.max(1,counts[i%n]);
    let best={score:-Infinity,phase:0,active:period*0.75};
    const knownBins=knownActive ? clamp(Math.round(knownActive/period*n),1,n-1) : 0;
    for (let len=knownBins||Math.ceil(n*0.40);len<=(knownBins||Math.floor(n*0.96));len++) {
      for (let j=0;j<n;j++) {
        const a=prefix[j+len]-prefix[j], b=prefix[n]-a;
        const score=(a/len-b/(n-len))*Math.sqrt(len*(n-len));
        if (score>best.score) best={score, phase:j/n, active:knownActive||len/n*period};
      }
    }
    return best;
  }

  function firstStart(t, period, active, phase) {
    const base=t.tMin+phase*period;
    const spare=t.tMax-base-(t.rows-1)*period-active;
    let best=-Infinity, start=base;
    // Rank whole-cycle choices by coverage of structured lines, ignoring
    // isolated leading/trailing transients. Favour the first complete run.
    for (let k=-1;k<=Math.max(0, Math.ceil(spare/period));k++) {
      const s=base+k*period;
      let score=0;
      for (let r=0;r<t.rows;r++) {
        const a=s+r*period;
        let energy=0;
        for (let j=0;j<64;j++) {
          const index=Math.round((a+(j+0.5)*active/64-t.tMin)/t.dt);
          energy+=Math.sqrt(t.edge[index]||0);
        }
        score+=Math.min(1,energy/5) - Math.max(0,t.tMin-a,a+active-t.tMax)/active;
      }
      if (score>best+1e-8) { best=score; start=s; }
    }
    return start;
  }

  function recommend(time, values, options) {
    const t=trace(time,values,options.rows);
    const {period,score}=cadence(t);
    const active=options.active_s;
    if (active!=null && (!Number.isFinite(active)||active<=0||active>period)) {
      throw new Error("Specified forward duration must be positive and fit the detected cycle.");
    }
    const fit=matchReturn(t,period,active);
    const mirrored=fit.score>=0.41;
    const quiet=mirrored ? null : quietReturn(t,period,active);
    const span=active || (mirrored ? fit.active : quiet.active);
    const phase=mirrored ? fit.phase : quiet.phase;
    return {
      start_s:firstStart(t,period,span,phase), period_s:period, active_s:span,
      ratio:mirrored ? fit.ratio : null, inferred:!active,
      confidence_label:score<0.25 || !mirrored ? "low" : (active && fit.score>0.72 ? "high" : "medium")
    };
  }

  function adaptive(time,values,params,ratio) {
    const {rows,start_s:start,period_s:period,active_s:active}=params;
    const t=trace(time,values,rows);
    if (!(active>0 && active<period && Number.isFinite(period) && Number.isFinite(start))) {
      throw new Error("Enter valid forward timing and leave room for flyback.");
    }
    const fit=ratio ? {ratio,score:1} : matchReturn(t,period,active);
    if (fit.score<0.41) throw new Error("Return correlation is weak. Use fixed or manual offsets.");
    const radius=Math.min(period*0.07,(period-active)*0.45);
    const step=Math.max(t.dt*0.25,radius/96);
    const anchors=[];
    for (let r=0;r<rows;r++) {
      let peak=0, offset=0;
      for (let j=-Math.floor(radius/step);j<=Math.floor(radius/step);j++) {
        const delta=j*step;
        const score=mirror(t,start+r*period+delta,active,fit.ratio,96) - 0.12*Math.abs(delta)/radius;
        if (score>peak) { peak=score; offset=delta; }
      }
      if (peak>0.50 && Math.abs(offset)<0.95*radius) anchors.push({r,offset});
    }
    if (anchors.length<Math.max(3,rows*0.35)) {
      throw new Error("Too few matched lines. Check timing, or use manual offsets.");
    }
    const typical=api.math.median(anchors.map(a=>a.offset));
    const filtered=anchors.map((a,i)=>({
      r:a.r,
      offset:api.math.median(anchors.slice(Math.max(0,i-1),i+2).map(b=>b.offset))-typical
    }));
    let j=0;
    const offsets=Array.from({length:rows},(_,r)=>{
      while(j+1<filtered.length && filtered[j+1].r<=r) j++;
      const a=filtered[j],b=filtered[j+1]||a;
      const f=clamp((r-a.r)/Math.max(1,b.r-a.r),0,1);
      return a.offset+(b.offset-a.offset)*f;
    });
    return {offsets_s:offsets, matched:anchors.length, ratio:fit.ratio};
  }

  api.lineRegistration=Object.freeze({recommend,adaptive});
})(typeof window!=="undefined"?window:globalThis);
