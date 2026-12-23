(function(root){
  "use strict";
  const api=root.MapReconstructionWeb=root.MapReconstructionWeb||{};

  const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));

  function median(values){
    if(!values.length)return NaN;
    const copy=Array.from(values).sort((a,b)=>a-b);
    const middle=Math.floor(copy.length/2);
    return copy.length%2?copy[middle]:(copy[middle-1]+copy[middle])/2;
  }

  function quantile(values,q){
    if(!values.length)return NaN;
    const copy=Array.from(values).sort((a,b)=>a-b);
    const position=clamp(q,0,1)*(copy.length-1);
    const left=Math.floor(position),right=Math.ceil(position);
    if(left===right)return copy[left];
    const fraction=position-left;
    return copy[left]*(1-fraction)+copy[right]*fraction;
  }

  function resampleUniform(time,values,maxSamples){
    const finite=[];
    const length=Math.min(time?time.length:0,values?values.length:0);
    for(let i=0;i<length;i+=1){
      const t=Number(time[i]),v=Number(values[i]);
      if(Number.isFinite(t)&&Number.isFinite(v))finite.push([t,v]);
    }
    if(finite.length<64)throw new Error("Registration recommendation needs at least 64 finite samples.");
    const tMin=finite[0][0],tMax=finite[finite.length-1][0],duration=tMax-tMin;
    if(!(duration>0))throw new Error("Registration recommendation needs a positive time span.");
    const count=Math.max(256,Math.min(Number(maxSamples)||6000,finite.length));
    const dt=duration/(count-1);
    const sampled=new Float64Array(count);
    let source=0;
    for(let i=0;i<count;i+=1){
      const target=tMin+i*dt;
      while(source+1<finite.length&&finite[source+1][0]<target)source+=1;
      const left=finite[source],right=finite[Math.min(finite.length-1,source+1)];
      if(right[0]===left[0])sampled[i]=left[1];
      else{
        const fraction=clamp((target-left[0])/(right[0]-left[0]),0,1);
        sampled[i]=left[1]+fraction*(right[1]-left[1]);
      }
    }
    const center=median(sampled);
    const deviations=Array.from(sampled,value=>Math.abs(value-center));
    const mad=median(deviations);
    const rms=Math.sqrt(Array.from(sampled,value=>(value-center)*(value-center)).reduce((a,b)=>a+b,0)/sampled.length);
    const scale=mad>0?1.4826*mad:(rms||1);
    const normalized=Float64Array.from(sampled,value=>(value-center)/scale);
    const edge=new Float64Array(count);
    for(let i=1;i<count;i+=1)edge[i]=Math.abs(normalized[i]-normalized[i-1]);
    const edgeCap=quantile(edge,0.98);
    if(Number.isFinite(edgeCap)&&edgeCap>0){
      for(let i=0;i<edge.length;i+=1)edge[i]=Math.min(edge[i],edgeCap);
    }
    const smoothed=new Float64Array(count);
    for(let i=0;i<count;i+=1){
      let sum=0,n=0;
      for(let j=Math.max(0,i-1);j<=Math.min(count-1,i+1);j+=1){sum+=edge[j];n+=1;}
      smoothed[i]=sum/n;
    }
    return Object.freeze({tMin,tMax,duration,dt,normalized,edge:smoothed});
  }

  // Suppress isolated large jumps without erasing steps in a mostly flat trace.
  // Limit this processing to Step. Continuous uses resampleUniform directly.
  function stepEdges(sampled){
    const y=sampled.normalized;
    const edge=new Float64Array(y.length);
    for(let i=1;i<edge.length;i++)edge[i]=Math.abs(y[i]-y[i-1]);
    const sorted=edge.slice().sort(), peak=sorted[sorted.length-1];
    if(!(peak>0))throw new Error("No signal contrast. Select the measured signal before recommending registration.");
    const q80=sorted[Math.floor(0.8*edge.length)],q97=sorted[Math.floor(0.97*edge.length)];
    // Two clipping levels. Preserve narrow, sparse transitions for X, and
    // use stronger clipping to estimate returns that span several points.
    const cap=Math.max(q80,0.005*q97,peak*1e-6);
    const fineCap=Math.max(cap,Math.min(0.3*q97,6*q80));
    function accumulate(limit){
      let sum=0;
      for(const value of edge)sum+=Math.min(limit,value);
      const prefix=new Float64Array(edge.length+1);
      for(let i=0;i<edge.length;i++)prefix[i+1]=prefix[i]+Math.min(limit,edge[i])*edge.length/sum;
      return profile(sampled,prefix);
    }
    const broad=accumulate(cap);
    return {broad,fine:fineCap===cap ? broad : accumulate(fineCap)};
  }

  function profile(sampled,prefix){
    const length=prefix.length-1;
    // The difference between samples i-1 and i is centred at i-1/2.
    function integral(t){
      const x=clamp((t-sampled.tMin)/sampled.dt+1,0,length);
      const i=Math.min(length-1,Math.floor(x));
      return prefix[i]+(prefix[i+1]-prefix[i])*(x-i);
    }
    function smooth(width){
      const out=new Float64Array(length);
      const w=Math.max(1,Math.round(width));
      for(let i=w;i<length;i++)out[i]=(prefix[i+1]-prefix[i+1-w])/w-1;
      return out;
    }
    return {integral,smooth};
  }

  // Check several repeats of each candidate. At the kth repeat a one-sample
  // lag error corresponds to only dt/k per period. Interpolate the correlation
  // peak, never the readings used for the map.
  function cadence(series,expected,minFactor,maxFactor,repeats){
    const lo=Math.max(2,expected*minFactor),hi=Math.min(series.length-16,expected*maxFactor);
    if(!(hi>lo))throw new Error("Too few samples for automatic step timing. Check the grid and signal.");
    const cache=new Map();
    let full=expected<100;
    function at(lag){
      if(!cache.has(lag)){
        let aa=0,bb=0,ab=0;
        const stop=series.length-lag;
        // Contiguous blocks avoid sampling just one phase of a regular
        // staircase. Re-evaluate the winning region with every sample.
        const block=full?stop:Math.max(1,Math.floor(stop/97));
        for(let j=0;j<stop;j+=block){
          const end=full?stop:Math.min(stop,j+block,j+100);
          for(let i=j;i<end;i++){
            const a=series[i],b=series[i+lag];
            aa+=a*a;bb+=b*b;ab+=a*b;
          }
        }
        cache.set(lag,aa&&bb?ab/Math.sqrt(aa*bb):0);
      }
      return cache.get(lag);
    }
    function similarity(period){
      let sum=0;
      for(let k=1;k<=repeats;k++){
        const lag=k*period,j=Math.round(lag),x=lag-j;
        const mid=at(j),left=at(j-1),right=at(j+1);
        sum+=mid+0.5*x*(right-left+x*(left+right-2*mid));
      }
      return clamp(sum/repeats,-1,1);
    }
    // A small preference for a full recording breaks ties between aliases.
    let best=lo,score=-Infinity;
    function testPeriod(p){
      if(p<lo||p>hi)return;
      const s=similarity(p)-0.07*Math.abs(1-p/expected);
      if(s>score){best=p;score=s;}
    }
    const step=Math.max(0.25,(hi-lo)/400);
    for(let p=lo;p<=hi;p+=step)testPeriod(p);
    testPeriod(hi);
    testPeriod(expected);
    if(!full){full=true;cache.clear();score=-Infinity;}
    for(let delta=Math.max(step,0.02*expected/repeats);delta>0.001;delta/=6){
      const center=best;
      for(let j=-7;j<=7;j++)testPeriod(center+j*delta/6);
    }
    return {lag:best,score:similarity(best)};
  }

  // Locate the gap between complete rows, allowing both a quiet pause and
  // a fast, high-contrast return. A phase modulo Y alone cannot tell which
  // columns belong to the return, or which row was recorded first.
  function locateTrain(sampled,edges,rows,cols,Y,X,width){
    const {tMin,tMax,dt}=sampled;
    const gap=Y-cols*X;
    const first=tMin+width/2, last=tMax-width/2-(rows-1)*Y-(cols-1)*X;
    if(last<first-dt*1.1)throw new Error("The estimated step grid extends beyond the trace. Check Rows and Columns.");
    const extent=Math.max(0,last-first);
    const stride=Math.max(1,Math.ceil(rows/128));
    const centers=[];
    let maxContrast=0;
    const n=clamp(Math.ceil(extent/X*16),1,4096);
    for(let i=0;i<=n;i++){
      const origin=first+extent*i/n;
      let gapSum=0,trainSum=0,count=0;
      for(let r=0;r<rows;r+=stride){
        const left=origin+r*Y-X/2;
        const right=left+cols*X;
        trainSum+=edges.integral(right)-edges.integral(left);
        if(r+1<rows){
          gapSum+=edges.integral(left+Y)-edges.integral(right);
          count++;
        }
      }
      const active=trainSum*dt/(Math.ceil(rows/stride)*cols*X);
      const contrast=gap>=0.45*X && count ? gapSum*dt/(count*gap)-active : 0;
      const evidence=Math.abs(contrast);
      maxContrast=Math.max(maxContrast,evidence);
      centers.push({origin,evidence,contrast,active});
    }
    // Score full windows, including the first and last column. A candidate
    // must not win merely by landing in a silent margin before the scan.
    const scoringWidth=Math.min(width,0.7*X);
    const rowCount=Math.min(rows,128);
    const colCount=Math.min(cols,Math.floor(4096/rowCount));
    const selected=new Float64Array(rowCount*colCount);
    for(let i=0;i<rowCount;i++){
      const row=Math.round(i*(rows-1)/(rowCount-1));
      for(let j=0;j<colCount;j++){
        const col=Math.round(j*(cols-1)/(colCount-1));
        selected[i*colCount+j]=row*Y+col*X;
      }
    }
    function stability(origin){
      let inner=0,total=0;
      for(let i=0;i<selected.length;i++){
        const center=origin+selected[i];
        inner+=edges.integral(center+scoringWidth/2)-edges.integral(center-scoringWidth/2);
        total+=edges.integral(center+X/2)-edges.integral(center-X/2);
      }
      return total>0 ? 1-inner*X/(total*scoringWidth) : -1;
    }
    function rank(candidate){
      const support=candidate.evidence/Math.max(0.35,maxContrast)*clamp((maxContrast-0.15)/0.3,0,1);
      const stabilityScore=stability(candidate.origin);
      return {...candidate,stability:stabilityScore,score:stabilityScore+0.38*support+0.08*Math.min(1,candidate.active)};
    }
    let best;
    for(const entry of centers){
      const candidate=rank(entry);
      if(!best||candidate.score>best.score)best=candidate;
    }
    return best;
  }

  function confidenceLabel(value){
    if(value>=0.72)return "high";
    if(value>=0.42)return "medium";
    return "low";
  }

  function recommend(time,values,geometry,options={}){
    const rows=Number(geometry&&geometry.rows),cols=Number(geometry&&geometry.cols);
    if(rows*cols>1000000)throw new Error("Map size exceeds the 1,000,000-pixel reconstruction limit.");
    if(!Number.isInteger(rows)||rows<1||!Number.isInteger(cols)||cols<1){
      throw new Error("Enter positive integer Rows and Columns before recommending registration.");
    }
    if(rows<2||cols<2)throw new Error("Automatic step timing needs at least two rows and two columns. Use manual timing for a single row or column.");
    const budget=Math.min(120000,Math.max(6000,rows*cols*24));
    const sampled=resampleUniform(time,values,Math.min(120000,options.maxSamples||budget));
    const {duration,dt}=sampled;
    const expected=duration/(rows*dt), nominal=expected/cols;
    if(nominal<2||Math.min(time.length,values.length)<2*rows*cols){
      throw new Error("Too few samples per point for automatic step registration. Check geometry or choose Continuous line for moving scans.");
    }
    const {broad:edges,fine}=stepEdges(sampled);
    const points=series=>cadence(series,nominal,0.55,1.015,Math.min(8,cols-1));
    let sharp=fine.smooth(nominal/12);
    let point=points(sharp);
    // A very fast apparent X clock may be ringing during the return.
    if(point.lag<0.7*nominal && fine!==edges){
      sharp=edges.smooth(nominal/12);
      point=points(sharp);
    }
    const broad=edges.smooth(point.lag);
    const repeats=Math.min(10,Math.floor(rows/2));
    const minFactor=Math.max(0.55,point.lag/nominal*0.98);
    const envelope=cadence(broad,expected,minFactor,1+0.5/rows,repeats);
    const detail=cadence(sharp,expected,minFactor,1+0.5/rows,repeats);
    // When individual steps lose phase across rows, follow the slower
    // envelope of the return instead of an adjacent point-lag maximum.
    const row=detail.score>0.38 && detail.score>0.7*envelope.score ? detail : envelope;
    let Y=row.lag*dt,X=point.lag*dt;
    if(point.score<0.08||row.score<0.05)throw new Error("No clear step cadence. Check the selected signal and grid, or set Step timing manually.");
    // With no return interval the point and row estimates describe one clock.
    if(Math.abs(Y-cols*X)<0.20*X){
      Y=Math.min(Y,duration/rows+dt/rows);
      X=Y/cols;
    }
    const fixed=options.windowMode==="fixed_duration";
    const fraction=Number(options.windowFraction??0.65);
    const width=fixed ? Number(options.windowDuration) : fraction*X;
    if(!(width>0&&width<=X))throw new Error("Choose a positive acquisition width no longer than the estimated point period ("+X.toPrecision(6)+" s).");
    if((cols-1)*X+width>Y+1e-10*X)throw new Error("Detected X period does not fit the requested number of columns inside one Y period.");
    const phase=locateTrain(sampled,row===detail ? fine : edges,rows,cols,Y,X,width);
    const centerOffset=(Y-(cols-1)*X)/2;
    const row0=phase.origin-centerOffset;
    const xCoordinate=centerOffset/X;
    const xOffset=Math.floor(xCoordinate);
    const rowsApart=Math.min(10,rows-1),pointsApart=Math.min(5,cols-1);
    const overall=clamp(Math.min(row.score*1.5,point.score*2,0.25+phase.stability),0,1);
    return Object.freeze({
      row_a_s:row0,row_b_s:row0+rowsApart*Y,rows_apart:rowsApart,row_offset:0,y_phase_fraction:0,
      point_a_s:phase.origin,point_b_s:phase.origin+pointsApart*X,points_apart:pointsApart,
      x_period_offset:xOffset,x_phase_fraction:xCoordinate-xOffset,
      row_period_s:Y,point_period_s:X,confidence:overall,confidence_label:confidenceLabel(overall),
      diagnostics:Object.freeze({row_correlation:row.score,point_correlation:point.score,
        center_stability:phase.stability,return_contrast:phase.contrast}),
    });
  }

  // Keep the single-period and phase helpers callable for existing clients.
  function estimatePeriod(series,dt,expected,minFactor,maxFactor){
    if(!(dt>0&&expected>0))throw new Error("Expected period must be positive.");
    const fit=cadence(series,expected/dt,minFactor,maxFactor,1);
    return Object.freeze({period_s:fit.lag*dt,best_lag:fit.lag,score:fit.score,confidence:clamp(fit.score,0,1)});
  }

  function estimateCenterPhase(sampled,Y,X,rows,cols){
    const fit=locateTrain(sampled,stepEdges(sampled).broad,rows,cols,Y,X,0.65*X);
    return Object.freeze({phase_s:(fit.origin-sampled.tMin)%Y,cost:1-fit.stability,confidence:clamp(fit.stability,0,1)});
  }

  api.registrationRecommendation=Object.freeze({resampleUniform,estimatePeriod,estimateCenterPhase,recommend,confidenceLabel});
})(typeof window!=="undefined"?window:globalThis);
