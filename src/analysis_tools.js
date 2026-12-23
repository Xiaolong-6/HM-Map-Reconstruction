(function(root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const fmt = value => Number.isFinite(value) ? Number(value.toPrecision(6)).toString() : "—";

  // Selections live in the unflipped matrix, in units of bin widths. The
  // center of column c, row r is (c + 0.5, r + 0.5), regardless of zoom.
  function pointAt(v, x, y, flip) {
    const p = api.plotting.mapPixelToData(clamp(x,v.left,v.right),clamp(y,v.top,v.bottom),v);
    return {x:p.x,y:flip ? v.rows-p.y : p.y};
  }

  function shapeFor(type, points, v) {
    const [a,b] = points;
    if (type === "circle") {
      const sx = v.plotWidth/(v.xMax-v.xMin), sy = v.plotHeight/(v.yMax-v.yMin);
      const radius = Math.hypot((b.x-a.x)*sx,(b.y-a.y)*sy);
      const rx = radius/sx, ry = radius/sy;
      return {type,cx:a.x,cy:a.y,rx,ry,left:a.x-rx,right:a.x+rx,top:a.y-ry,bottom:a.y+ry};
    }
    const xs=points.map(p=>p.x), ys=points.map(p=>p.y);
    return {type,points,left:Math.min(...xs),right:Math.max(...xs),top:Math.min(...ys),bottom:Math.max(...ys)};
  }

  function inside(shape,x,y) {
    if (shape.type === "rectangle") return true; // Caller has already applied the bounds.
    if (shape.type === "circle") {
      return ((x-shape.cx)/shape.rx)**2+((y-shape.cy)/shape.ry)**2 <= 1+1e-12;
    }
    let odd=false;
    const points=shape.points;
    for (let i=0,j=points.length-1; i<points.length; j=i++) {
      const a=points[i], b=points[j];
      const cross=(x-a.x)*(b.y-a.y)-(y-a.y)*(b.x-a.x);
      if (Math.abs(cross)<1e-10 && (x-a.x)*(x-b.x)<=0 && (y-a.y)*(y-b.y)<=0) return true;
      if ((a.y>y)!==(b.y>y) && x<a.x+(b.x-a.x)*(y-a.y)/(b.y-a.y)) odd=!odd;
    }
    return odd;
  }

  function statistics(map,values,shape) {
    const x0=Math.max(0,Math.ceil(shape.left-0.5)), x1=Math.min(map.cols-1,Math.floor(shape.right-0.5));
    const y0=Math.max(0,Math.ceil(shape.top-0.5)), y1=Math.min(map.rows-1,Math.floor(shape.bottom-0.5));
    let n=0, missing=0, excluded=0, mean=0, m2=0;
    for (let row=y0;row<=y1;row++) {
      for (let col=x0;col<=x1;col++) {
        if (!inside(shape,col+0.5,row+0.5)) continue;
        const i=row*map.cols+col;
        if (!map.sample_counts[i]) { missing++; continue; }
        if (!Number.isFinite(values[i])) { excluded++; continue; }
        const delta=values[i]-mean;
        mean+=delta/(++n);
        m2+=delta*(values[i]-mean);
      }
    }
    const std=n ? Math.sqrt(Math.max(0,m2/n)) : NaN;
    const uniformity=n && mean!==0 ? 100*(1-std/Math.abs(mean)) : NaN;
    return {n,missing,excluded,mean:n?mean:NaN,std,uniformity};
  }

  function profile(map,values,horizontal,index) {
    const n=horizontal?map.cols:map.rows;
    const line=new Float64Array(n);
    for(let k=0;k<n;k++){
      const i=horizontal ? index*map.cols+k : k*map.cols+index;
      line[k]=map.sample_counts[i] && Number.isFinite(values[i]) ? values[i] : NaN;
    }
    return line;
  }

  function inRange(map,values,i,range) {
    return map.sample_counts[i]>0 && Number.isFinite(values[i]) && values[i]>=range[0] && values[i]<=range[1];
  }

  // Both maps are indexed in acquisition coordinates. Read the underlying
  // pixels even when the displayed colors are smoothed or clipped.
  function comparable(processed,raw,display) {
    return !processed.is_dimensionless && raw.unit===display.unit && raw.scale===display.scale;
  }

  function comparisonReadout(map,processed,cell,raw,display) {
    const {row,col}=cell,i=row*map.cols+col,n=map.sample_counts[i];
    const prefix="Row "+(row+1)+" · Col "+(col+1)+" · ";
    if(!n)return prefix+"No samples in the reconstruction window";
    const before=map.values[i],after=processed.values[i];
    const value=(x,d)=>fmt(x*d.scale)+(d.unit?" "+d.unit:"");
    const pair=prefix+n+(n===1?" sample":" samples")+" · Before "+value(before,raw)+" · After ";
    if(!Number.isFinite(after))return pair+"excluded by processing";
    if(!comparable(processed,raw,display))return pair+value(after,display)+" ("+display.label+")";
    return pair+value(after,display)+" · Δ "+value(after-before,display);
  }

  function stepPixel(cell,key,map,flip) {
    const dy=(key==="ArrowDown"?1:key==="ArrowUp"?-1:0)*(flip?-1:1);
    const dx=key==="ArrowRight"?1:key==="ArrowLeft"?-1:0;
    return {row:clamp(cell.row+dy,0,map.rows-1),col:clamp(cell.col+dx,0,map.cols-1)};
  }

  // Draw independent segments to preserve missing bins and isolated readings.
  function drawProfile(canvas,line,horizontal,extent,unit,display) {
    const ctx=api.plotting.clearCanvas(canvas);
    const left=68, top=46, width=Math.max(1,canvas.clientWidth-left-28);
    const height=Math.max(1,canvas.clientHeight-top-50);
    let minimum=Infinity,maximum=-Infinity;
    for (const value of line) if (Number.isFinite(value)) {
      minimum=Math.min(minimum,value);maximum=Math.max(maximum,value);
    }
    ctx.font="11px Inter, Arial, sans-serif";
    ctx.textAlign="center"; ctx.fillStyle="#52637d";
    if(minimum===Infinity) {
      ctx.fillText("No finite readings along this line",left+width/2,top+height/2);
      return;
    }
    if(minimum===maximum){
      const pad=Math.max(0.5/display.scale,Math.abs(minimum)*0.02);
      minimum-=pad; maximum+=pad;
    }
    const span=maximum-minimum;
    const x=i=>left+(i+0.5)*width/line.length;
    const y=v=>top+height*(maximum-v)/span;
    const position=i=>extent ? (i+0.5)*extent/line.length : i+1;
    const intervals=Math.min(line.length-1,width>=320?4:2);
    ctx.strokeStyle="#e0e7f2";
    ctx.textBaseline="middle";
    for(let t=0;t<=4;t++){
      const py=top+height*t/4;
      ctx.beginPath();ctx.moveTo(left,py);ctx.lineTo(left+width,py);ctx.stroke();
      ctx.textAlign="right";
      ctx.fillText(api.plotting.formatTick((maximum-span*t/4)*display.scale,span*display.scale),left-7,py,58);
      if(t<=intervals){
        const i=intervals ? Math.round((line.length-1)*t/intervals):0;
        ctx.textAlign="center";
        ctx.fillText(fmt(position(i)),x(i),top+height+14,58);
      }
    }
    ctx.textAlign="center";
    ctx.fillText(extent ? (horizontal?"X / ":"Y / ")+unit : horizontal?"Column":"Row",left+width/2,top+height+35);
    ctx.save();ctx.translate(14,top+height/2);ctx.rotate(-Math.PI/2);
    ctx.fillText(display.unit || "Value",0,0);ctx.restore();
    ctx.strokeStyle=ctx.fillStyle="#215bd2";
    ctx.lineWidth=1.6;
    ctx.beginPath();
    for(let i=0;i<line.length;i++){
      if(!Number.isFinite(line[i])) continue;
      const px=x(i),py=y(line[i]);
      if(Number.isFinite(line[i-1])) ctx.lineTo(px,py);
      else ctx.moveTo(px,py);
      if(line.length<=100 || (!Number.isFinite(line[i-1])&&!Number.isFinite(line[i+1]))){
        ctx.fillRect(px-1.6,py-1.6,3.2,3.2);
      }
    }
    ctx.stroke();
  }

  const help = {
    pan:"Choose a region of interest (ROI) or a profile. Drag across the distribution to highlight a value range.",
    rectangle:"Drag across the processed map to select a rectangle. Statistics use pixel centers.",
    circle:"Drag from the center to the rim of the circle. Statistics use pixel centers.",
    polygon:"Click vertices on the map. Click the first vertex or choose Finish to close the polygon.",
    horizontal:"Click or drag on the map to select a row. The profile follows increasing column number.",
    vertical:"Click or drag on the map to select a column. The profile follows increasing row number.",
    brush:"Drag across the histogram. Matching pixels appear in gold. Values and counts stay unchanged.",
    compare:"Click either map to pin a pixel. Arrow keys move it."
  };

  function create({state,controller,displayUnit,rawDisplayUnit,mapOptions,getSelection}) {
    const get=id=>document.getElementById(id);
    const host=get("analysis-tools"), mapCanvas=controller.canvas, hist=get("histogram-canvas");
    const grid=mapCanvas.closest(".analysis-grid"), right=hist.parentElement;
    host.innerHTML=`
      <div class="at-bar">
        <span class="at-group" role="group" aria-label="Region of interest">
          <b>ROI</b>
          <button type="button" data-at="rectangle">Rectangle</button>
          <button type="button" data-at="circle">Circle</button>
          <button type="button" data-at="polygon">Polygon</button>
        </span>
        <span class="at-group" role="group" aria-label="Line profile">
          <b>Profile</b>
          <button type="button" data-at="horizontal">Horizontal</button>
          <button type="button" data-at="vertical">Vertical</button>
        </span>
        <button type="button" data-at="brush">Brush range</button>
        <button type="button" data-at="compare">Before / after</button>
        <button type="button" id="at-reset">Clear</button>
      </div>
      <div class="at-info">
        <span id="at-polygon" hidden><button type="button" id="at-finish">Finish</button>
          <button type="button" id="at-undo">Undo point</button></span>
        <label id="at-index-box" hidden><span id="at-direction"></span>
          <input type="number" id="at-index" min="1" step="1"></label>
        <span class="at-group" id="at-compare-tools" hidden>
          <button type="button" id="at-lock" aria-pressed="false">Pin pixel</button>
          <button type="button" id="at-trace">Trace to source</button>
          <button type="button" id="at-scale" aria-pressed="false" title="Use processed color limits for both maps. Values beyond the limits saturate.">Match After scale</button>
        </span>
        <span id="at-help"></span>
      </div>
      <div id="at-results" role="status" hidden></div>`;
    function layer(parent,className) {
      const canvas=document.createElement("canvas");
      canvas.className=className;
      canvas.setAttribute("aria-hidden","true");
      parent.appendChild(canvas);
      return canvas;
    }
    const overlay=layer(mapCanvas.parentElement,"at-overlay");
    const brushOverlay=layer(right,"at-overlay");
    const alt=layer(right,"at-plot");
    const title=document.createElement("h3");
    title.className="at-title";right.appendChild(title);
    const before=new api.interactivePlot.HeatmapController(alt,{
      onViewChange:view=>{ if(mode==="compare")controller.setView(view,false); },
      onCellClick:pin
    });
    let mode="pan",points=[],closed=false,shape=null,index=0,range=null,drag=null;
    let source=null,revision=null,frame=0;
    let cell=null,pinned=false,matchScale=false,lastSelection=null,lastFlip=false;
    const buttons=host.querySelectorAll("button[data-at]");
    const isProfile=()=>mode==="horizontal"||mode==="vertical";
    const isShape=()=>mode==="rectangle"||mode==="circle"||mode==="polygon";
    const ready=()=>state.activeStage===4 && !!controller.values && !!state.processed && !!state.reconstruction;
    const summary=get("at-results");
    const trace=controller.options.onCellClick;
    const lock=get("at-lock"), scale=get("at-scale");
    controller.options.onCellClick=(r,c)=>mode==="compare"?pin(r,c):trace(r,c);

    function pin(row,col) {
      cell={row,col};
      pinned=true;
      const v=controller._viewport();
      const x=col+0.5,y=state.flipY?v.rows-row-0.5:row+0.5;
      if(x<v.xMin||x>v.xMax||y<v.yMin||y>v.yMax){
        const dx=(v.xMax-v.xMin)/2,dy=(v.yMax-v.yMin)/2;
        controller.setView({xMin:x-dx,xMax:x+dx,yMin:y-dy,yMax:y+dy});
      }
      compareDraw(controller._viewport());
    }

    function compareDraw(v) {
      if(!cell || !v || !ready())return;
      for(const [canvas,view] of [[overlay,v],[brushOverlay,before._viewport()]]){
        api.plotting.clearCanvas(canvas);
        api.inspection.crosshair(canvas,view,cell,state.flipY);
      }
      lock.setAttribute("aria-pressed",String(pinned));
      lock.textContent=pinned?"Unpin pixel":"Pin pixel";
      const readout=comparisonReadout(state.reconstruction,state.processed,cell,rawDisplayUnit(),displayUnit());
      if(summary.textContent!==readout)summary.textContent=readout;
    }

    for(const plot of [controller,before]) {
      const canvas=plot.canvas;
      canvas.addEventListener("pointermove",event=>{
        if(mode!=="compare" || !ready() || event.buttons || plot.drag)return;
        // Suppress the processed-only hover label while reading both maps.
        event.stopImmediatePropagation();
        const hit=plot.cellAt(event),tip=get("pixel-tip");
        tip.hidden=true;
        if(!hit)return;
        if(!pinned && (hit.row!==cell.row || hit.col!==cell.col)){
          cell=hit;
          compareDraw(controller._viewport());
        }
        if(canvas.parentElement.classList.contains("expanded")){
          tip.textContent=comparisonReadout(state.reconstruction,state.processed,hit,rawDisplayUnit(),displayUnit()).replaceAll(" · ","\n");
          tip.hidden=false;
          tip.style.left=clamp(event.clientX+15,6,innerWidth-tip.offsetWidth-6)+"px";
          tip.style.top=clamp(event.clientY+15,6,innerHeight-tip.offsetHeight-6)+"px";
        }
      },true);
      canvas.addEventListener("pointerleave",()=>{get("pixel-tip").hidden=true;});
      canvas.addEventListener("pointerdown",()=>{
        if(mode==="compare"){get("pixel-tip").hidden=true;canvas.focus({preventScroll:true});}
      },true);
      canvas.addEventListener("keydown",event=>{
        if(mode!=="compare" || !ready() || !cell)return;
        if(event.key==="Enter"){event.preventDefault();trace(cell.row,cell.col);return;}
        if(!["ArrowUp","ArrowLeft","ArrowRight","ArrowDown"].includes(event.key))return;
        event.preventDefault();
        get("pixel-tip").hidden=true;
        const next=stepPixel(cell,event.key,state.reconstruction,state.flipY);
        pin(next.row,next.col);
      });
    }

    function tools() {
      const distribution=state.histogram?.shown_count>0;
      const profileOn=isProfile(),compare=mode==="compare";
      for(const button of buttons){
        button.setAttribute("aria-pressed",String(mode===button.dataset.at));
        button.disabled=button.dataset.at==="brush" && !distribution;
      }
      get("at-reset").disabled=mode==="pan";
      get("at-help").textContent=help[mode];
      get("at-polygon").hidden=mode!=="polygon"||closed;
      get("at-index-box").hidden=!profileOn;
      if(profileOn){
        get("at-direction").textContent=mode==="horizontal"?"Row":"Column";
        get("at-index").max=mode==="horizontal"?controller.rows:controller.cols;
        get("at-index").value=index+1;
      }
      grid.classList.toggle("at-comparing",compare);
      right.classList.toggle("at-alternate",profileOn||compare);
      mapCanvas.classList.toggle("at-selecting",isShape()||profileOn);
      hist.classList.toggle("at-selecting",!!distribution);
      brushOverlay.hidden=mode!=="brush"&&!compare;
      overlay.hidden=!(profileOn || isShape() || mode==="brush" || compare);
      alt.hidden=title.hidden=!(profileOn||compare);
      get("at-compare-tools").hidden=!compare;
      for(const canvas of [mapCanvas,alt]){
        if(compare)canvas.tabIndex=0;
        else canvas.removeAttribute("tabindex");
      }
      alt.setAttribute("aria-hidden",String(!compare));
      if(compare){
        const d=rawDisplayUnit();
        alt.setAttribute("aria-label","Before processing. Arrow keys select a pixel. Enter traces the source.");
        mapCanvas.setAttribute("aria-label","After processing. Arrow keys select a pixel. Enter traces the source.");
        scale.hidden=!comparable(state.processed,d,displayUnit());
        if(scale.hidden)matchScale=false;
        scale.setAttribute("aria-pressed",String(matchScale));
        get("at-help").textContent=help.compare+(matchScale?" Colors clip at After limits.":" Independent color limits.");
        title.textContent="Before · Reconstructed"+(d.unit?" ("+d.unit+")":"");
        before.setData(state.reconstruction.values,controller.rows,controller.cols,mapOptions(d,matchScale?state.colorLimits:null));
      }else mapCanvas.setAttribute("aria-label","Processed map");
      // Reserve a result line before a drag so the map stays under the pointer.
      summary.hidden=mode==="pan";
    }

    function choose(next) {
      mode=next;
      points=[];closed=false;shape=null;range=null;drag=null;
      if(mode==="compare"){
        const v=controller._viewport(),selected=getSelection?.();
        lastSelection=selected;
        lastFlip=state.flipY;
        const displayRow=Math.floor((v.yMin+v.yMax)/2);
        pinned=selected?.row!=null && selected.col!=null;
        cell=pinned?{row:selected.row,col:selected.col}:
          {row:state.flipY?v.rows-1-displayRow:displayRow,col:Math.floor((v.xMin+v.xMax)/2)};
        get("pixel-tip").hidden=true;
      }
      if(isProfile()){
        const v=controller._viewport();
        const mid=(v.yMin+v.yMax)/2;
        index=Math.floor(mode==="horizontal" ? (state.flipY?v.rows-mid:mid) : (v.xMin+v.xMax)/2);
      }
      tools();
      refresh();
      if(mode==="compare" && pinned)pin(cell.row,cell.col);
    }
    function finish() {
      if(mode!=="polygon" || points.length<3)return;
      closed=true;get("at-polygon").hidden=true;
      refresh();
    }
    host.addEventListener("click",event=>{
      const button=event.target.closest("button");
      if(!button || !ready())return;
      if(button.dataset.at)choose(button.dataset.at===mode?"pan":button.dataset.at);
      if(button.id==="at-reset")choose("pan");
      if(button.id==="at-finish")finish();
      if(button.id==="at-undo"){points.pop();refresh();}
      if(button===scale){matchScale=!matchScale;tools();refresh();}
      if(button===lock){
        pinned=!pinned;
        compareDraw(controller._viewport());
        mapCanvas.focus({preventScroll:true});
      }
      if(button.id==="at-trace")trace(cell.row,cell.col);
    });
    get("at-index").addEventListener("change",event=>{
      const input=event.currentTarget;
      if(Number.isInteger(input.valueAsNumber))index=clamp(input.valueAsNumber,1,Number(input.max))-1;
      input.value=index+1;refresh();
    });
    document.addEventListener("keydown",event=>{
      if(!ready()||mode==="pan"||event.target.matches?.("input,textarea,select,button"))return;
      if(event.key==="Escape")choose("pan");
      if(event.key==="Enter"&&mode==="polygon")finish();
    });

    // The mask is a separate canvas. Its resolution is bounded by the plot,
    // even for very wide or tall maps. Histogram limits are in scientific units.
    const mask=document.createElement("canvas");
    function brush(ctx,v) {
      if(!range)return;
      const w=Math.ceil(v.plotWidth),h=Math.ceil(v.plotHeight);
      if(mask.width!==w||mask.height!==h){mask.width=w;mask.height=h;}
      const off=mask.getContext("2d"), image=off.createImageData(w,h);
      const values=state.processed.values, map=state.reconstruction;
      for(let y=0;y<h;y++){
        const displayRow=Math.floor(v.yMin+(y+0.5)/h*(v.yMax-v.yMin));
        const start=(state.flipY?v.rows-1-displayRow:displayRow)*v.cols;
        for(let x=0;x<w;x++){
          const i=start+Math.floor(v.xMin+(x+0.5)/w*(v.xMax-v.xMin));
          if(!map.sample_counts[i]||!Number.isFinite(values[i]))continue;
          const p=4*(y*w+x);
          if(inRange(map,values,i,range)){
            image.data[p]=255;image.data[p+1]=205;image.data[p+2]=36;image.data[p+3]=190;
          }else{
            image.data[p]=9;image.data[p+1]=21;image.data[p+2]=45;image.data[p+3]=150;
          }
        }
      }
      off.putImageData(image,0,0);
      ctx.drawImage(mask,v.left,v.top,v.plotWidth,v.plotHeight);
    }

    function overlayDraw(v) {
      if(!v||!ready()||state.reconstruction!==source)return;
      if(mode==="compare"){before.setView(v,false);compareDraw(v);return;}
      if(overlay.hidden)return;
      const ctx=api.plotting.clearCanvas(overlay);
      if(mode==="brush"){brush(ctx,v);return;}
      const sx=v.plotWidth/(v.xMax-v.xMin),sy=v.plotHeight/(v.yMax-v.yMin);
      const x=u=>v.left+(u-v.xMin)*sx;
      const y=u=>v.top+((state.flipY?v.rows-u:u)-v.yMin)*sy;
      ctx.save();ctx.beginPath();ctx.rect(v.left,v.top,v.plotWidth,v.plotHeight);ctx.clip();
      ctx.beginPath();
      if(isProfile()){
        if(mode==="horizontal"){ctx.moveTo(v.left,y(index+0.5));ctx.lineTo(v.right,y(index+0.5));}
        else {ctx.moveTo(x(index+0.5),v.top);ctx.lineTo(x(index+0.5),v.bottom);}
      } else if(shape && mode==="circle"){
        ctx.ellipse(x(shape.cx),y(shape.cy),shape.rx*sx,shape.ry*sy,0,0,2*Math.PI);
      } else if(shape && mode==="rectangle"){
        ctx.rect(x(shape.left),y(shape.top),x(shape.right)-x(shape.left),y(shape.bottom)-y(shape.top));
      } else if(mode==="polygon"){
        points.forEach((p,i)=>{if(!i)ctx.moveTo(x(p.x),y(p.y));else ctx.lineTo(x(p.x),y(p.y));});
        if(closed)ctx.closePath();
      }
      if(shape){ctx.fillStyle="rgba(255,255,255,.13)";ctx.fill("evenodd");}
      ctx.strokeStyle="#162641";ctx.lineWidth=3.5;ctx.stroke();
      ctx.strokeStyle="#fff";ctx.lineWidth=1.7;ctx.stroke();
      if(mode==="polygon"&&!closed){
        for(const p of points){
          ctx.beginPath();ctx.arc(x(p.x),y(p.y),4,0,Math.PI*2);
          ctx.fillStyle="#275fe6";ctx.fill();ctx.stroke();
        }
      }
      ctx.restore();
    }

    const priorDraw=controller.options.onDraw;
    controller.options.onDraw=v=>{
      if(priorDraw)priorDraw(v);
      overlayDraw(v);
    };

    function refresh() {
      if(!ready())return;
      const v=controller._viewport();
      if(!v)return;
      const map=state.reconstruction, values=state.processed.values;
      const d=displayUnit(), unit=d.unit?" "+d.unit:"";
      const scaled=x=>Number.isFinite(x)?fmt(x*d.scale)+unit:"—";
      let message="Hold Shift to pan. Clear returns to pixel inspection.";
      if(isShape()){
        get("at-finish").disabled=points.length<3;
        get("at-undo").disabled=!points.length;
        shape=points.length>=2 && (mode!=="polygon"||closed) ? shapeFor(mode,points,v):null;
        if(shape){
          const s=statistics(map,values,shape);
          const uniformity=Number.isFinite(s.uniformity)?fmt(s.uniformity)+"%":"—";
          message="Measured "+s.n+"  ·  Missing "+s.missing+"  ·  Excluded "+s.excluded+
            "  ·  Mean "+scaled(s.mean)+"  ·  Std dev "+scaled(s.std)+"  ·  Uniformity "+uniformity;
          get("at-help").textContent="Processed pixel centers · Population σ · Uniformity = 100 × (1 − σ / |mean|), undefined at zero mean.";
        } else if(mode==="polygon"){
          message=points.length+" vertices · Add at least three, then finish the region.";
        }
      } else if(isProfile()){
        const horizontal=mode==="horizontal";
        const line=profile(map,values,horizontal,index);
        get("at-index").value=index+1;
        title.textContent=(horizontal?"Row ":"Column ")+(index+1)+" · Profile"+(unit?" ("+d.unit+")":"");
        drawProfile(alt,line,horizontal,horizontal?v.xExtent:v.yExtent,controller.config.axisUnit,d);
        let count=0,min=Infinity,max=-Infinity;
        for(const value of line){
          if(!Number.isFinite(value))continue;
          count++;min=Math.min(min,value);max=Math.max(max,value);
        }
        message="Measured "+count+" / "+line.length+"  ·  Min "+scaled(min)+"  ·  Max "+scaled(max);
      } else if(mode==="brush"){
        const ctx=api.plotting.clearCanvas(brushOverlay);
        if(range&&state.histogram){
          const h=state.histogram;
          const x=value=>58+(value-h.minimum)/(h.maximum-h.minimum)*(hist.clientWidth-84);
          const left=x(range[0]),width=Math.max(1,x(range[1])-left);
          ctx.fillStyle="rgba(255,191,0,.30)";ctx.strokeStyle="#ac590b";ctx.lineWidth=1.5;
          ctx.fillRect(left,54,width,hist.clientHeight-104);
          ctx.strokeRect(left,54,width,hist.clientHeight-104);
          let selected=0,total=0;
          for(let i=0;i<values.length;i++){
            if(!map.sample_counts[i]||!Number.isFinite(values[i]))continue;
            total++;
            if(inRange(map,values,i,range))selected++;
          }
          message=scaled(range[0])+" to "+scaled(range[1])+"  ·  "+selected+" / "+total+" measured pixels highlighted";
        }
      }
      summary.textContent=message;
      overlayDraw(v);
    }

    function queue() {
      if(!frame)frame=root.requestAnimationFrame(()=>{frame=0;refresh();});
    }
    function position(event) {
      const rect=event.currentTarget.getBoundingClientRect();
      return {x:event.clientX-rect.left,y:event.clientY-rect.top};
    }
    function lineIndex(point,v){
      const row=state.flipY ? Math.ceil(point.y)-1 : Math.floor(point.y);
      return mode==="horizontal" ? clamp(row,0,v.rows-1) : clamp(Math.floor(point.x),0,v.cols-1);
    }
    function histogramValue(x){
      const h=state.histogram;
      return h.minimum+clamp((x-58)/Math.max(1,hist.clientWidth-84),0,1)*(h.maximum-h.minimum);
    }
    function begin(event){
      if(!ready()||event.button!==0||drag||event.shiftKey)return;
      const {x,y}=position(event), target=event.currentTarget;
      const v=controller._viewport();
      if(target===hist){
        if(!state.histogram?.shown_count || x<58 || x>hist.clientWidth-26 || y<54 || y>hist.clientHeight-50)return;
        if(mode!=="brush")choose("brush");
        drag={id:event.pointerId,start:histogramValue(x),target};
        range=[drag.start,drag.start];
      } else {
        if(!(isShape()||isProfile()) || x<v.left || x>v.right || y<v.top || y>v.bottom)return;
        const p=pointAt(v,x,y,state.flipY);
        if(mode==="polygon"){
          if(closed){points=[];closed=false;get("at-polygon").hidden=false;get("at-help").textContent=help.polygon;}
          const distance=q=>Math.hypot((q.x-p.x)*v.plotWidth/(v.xMax-v.xMin),(q.y-p.y)*v.plotHeight/(v.yMax-v.yMin));
          if(points.length>=3&&distance(points[0])<8)finish();
          else if(!points.length||distance(points[points.length-1])>2)points.push(p);
        } else {
          if(isProfile())index=lineIndex(p,v);
          else points=[p];
          drag={id:event.pointerId,target};
        }
      }
      event.stopImmediatePropagation();
      event.preventDefault();
      const tip=get("pixel-tip");
      if(tip)tip.hidden=true;
      if(drag)target.setPointerCapture(event.pointerId);
      queue();
    }
    function move(event){
      if(!drag||drag.id!==event.pointerId||drag.target!==event.currentTarget)return;
      event.stopImmediatePropagation();
      if(!ready()){drag=null;return;}
      const {x,y}=position(event);
      if(event.type==="pointercancel"){
        drag=null;choose("pan");return;
      }
      if(drag.target===hist){
        const value=histogramValue(x);
        range=[Math.min(drag.start,value),Math.max(drag.start,value)];
      } else {
        const v=controller._viewport(),p=pointAt(v,x,y,state.flipY);
        if(isProfile())index=lineIndex(p,v);
        else points[1]=p;
      }
      if(event.type==="pointerup"){
        drag=null;
        refresh();
      } else queue();
    }
    for(const canvas of [mapCanvas,hist]){
      canvas.addEventListener("pointerdown",begin,true);
      for(const type of ["pointermove","pointerup","pointercancel"])canvas.addEventListener(type,move,true);
    }
    mapCanvas.addEventListener("dblclick",e=>{
      if(mode==="polygon"){e.stopImmediatePropagation();finish();}
    },true);

    function render() {
      if(source!==state.reconstruction){
        source=state.reconstruction;
        points=[];closed=false;shape=null;range=null;drag=null;mode="pan";
        cell=null;pinned=false;matchScale=false;
      }
      if(!ready()){
        host.hidden=overlay.hidden=brushOverlay.hidden=alt.hidden=title.hidden=true;
        for(const canvas of [mapCanvas,alt])canvas.removeAttribute("tabindex");
        grid.classList.remove("at-comparing");
        right.classList.remove("at-alternate");
        if(!state.reconstruction)before.clear();
        return;
      }
      host.hidden=false;
      if(revision!==state.processed){
        range=null;drag=null;revision=state.processed;
      }
      if(mode==="brush"&&!state.histogram?.shown_count)mode="pan";
      tools();refresh();
      if(mode==="compare"){
        // Follow a newly inspected reconstruction pixel when returning from
        // Step 3, but keep a local pin across ordinary processing changes.
        const selected=getSelection?.();
        if(selected!==lastSelection && selected?.row!=null && selected.col!=null)pin(selected.row,selected.col);
        else if(pinned && state.flipY!==lastFlip)pin(cell.row,cell.col);
        lastSelection=selected;
        lastFlip=state.flipY;
      }
    }

    return Object.freeze({render});
  }

  api.analysisTools=Object.freeze({create,pointAt,shapeFor,statistics,profile,inRange,comparisonReadout,stepPixel});
})(typeof window!=="undefined"?window:globalThis);
