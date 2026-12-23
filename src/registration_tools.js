(function(root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const byId = id => document.getElementById(id);
  const number = id => byId(id).valueAsNumber;
  const phase = x => x - Math.floor(x);

  // The simplified controls are a different representation of the same
  // anchors. Switching panels never writes rounded values back to the model.
  function basicTiming(p) {
    const line = (p.row_b_s - p.row_a_s) / p.rows_apart;
    const point = (p.point_b_s - p.point_a_s) / p.points_apart;
    return {
      line, point,
      start:p.row_a_s - line * (p.row_offset + phase(p.y_phase_fraction)),
      center:point * (p.x_period_offset + phase(p.x_phase_fraction))
    };
  }

  function editBasic(p, key, value) {
    const current = basicTiming(p);
    if (!Number.isFinite(value)) return null;
    if (key === "line" || key === "start") {
      const line = key === "line" ? value : current.line;
      const start = key === "start" ? value : current.start;
      const a = start + line * (p.row_offset + phase(p.y_phase_fraction));
      if (!(line > 0) || !Number.isFinite(a)) return null;
      return {"row-a":a, "row-b":a + line * p.rows_apart};
    }
    if (key === "point" && value > 0) {
      return {"point-b":p.point_a_s + value * p.points_apart};
    }
    if (key === "center" && value >= 0 && current.point > 0) {
      const n = value / current.point;
      return {"x-period-offset":Math.floor(n), "x-phase":phase(n)};
    }
    return null;
  }

  // Reuse the solver and exact half-open cuts. No values are aggregated and
  // no display interpolation enters the comparison.
  function compareWindows(time, params) {
    const rec = api.reconstruction;
    const current = rec.solvePhaseWindowTiming(params);
    const selected = current.window_width_s / current.point_period_s;
    const fractions = [0.25, 0.5, 0.65, 0.8, 1];
    if (!fractions.some(f => Math.abs(f-selected)<1e-12)) fractions.push(selected);
    const total = params.rows * params.cols;
    const bounds = [0,0], propagated = rec.phaseRoundoff(params);
    return fractions.sort((a,b)=>a-b).map(fraction => {
      const active = Math.abs(selected-fraction)<1e-12;
      let timing = current;
      if (!active) {
        try {
          timing = rec.solvePhaseWindowTiming({...params, window_mode:"fraction", window_fraction:fraction});
        } catch { return {fraction, invalid:true}; }
      }
      const cut = edge => api.math.timeCut(edge, timing.window_width_s, propagated);
      let empty=0, single=0, used=0, index=0;
      for (let r=0; r<params.rows; r++) {
        for (let c=0; c<params.cols; c++) {
          rec.phaseInterval(params,timing,r,c,bounds,0);
          const a=cut(bounds[0]), b=cut(bounds[1]);
          while (index<time.length && time[index]<a) index++;
          const from=index;
          while (index<time.length && time[index]<b) index++;
          const n=index-from;
          if (!n) empty++;
          if (n===1) single++;
          used+=n;
        }
      }
      return {fraction,active,total,empty,single,mean_count:used/total};
    });
  }

  function overviewRange(mode, a, b, origin, x, minimum) {
    if (mode==="left") return [clamp(x,0,b-minimum),b];
    if (mode==="right") return [a,clamp(x,a+minimum,1)];
    if (mode==="move") {
      const width=b-a;
      const left=clamp(a+x-origin,0,1-width);
      return [left,left+width];
    }
    return Math.abs(origin-x)<minimum ? null : [Math.min(origin,x),Math.max(origin,x)];
  }

  function create({state,controller,schedule,sync,renderTrace,closeInspection,lines,setControl}) {
    const step=byId("step-registration"), stage=byId("stage-3");
    const isLine=()=>byId("reconstruction-method").value==="continuous_line";
    const advancedGroups=Array.from(step.querySelectorAll(".parameter-group:not(#phase-registration)"));
    const heading=step.querySelector("h2");
    heading.textContent="Step timing";
    heading.insertAdjacentHTML("afterend",`
      <div id="step-level" role="group" aria-label="Step registration controls">
        <button id="step-basic" type="button" aria-pressed="true">Basic</button>
        <button id="step-advanced" type="button" aria-pressed="false">Advanced</button>
      </div>
      <div id="step-basic-fields" class="two-column">
        <label class="field"><span>First row start / s</span><input id="basic-start" type="number" step="any"></label>
        <label class="field"><span>Line period / s</span><input id="basic-line-period" type="number" step="any" min="0"></label>
        <label class="field"><span>Center delay / s</span><input id="basic-center" type="number" step="any" min="0"></label>
        <label class="field"><span>Point period / s</span><input id="basic-point-period" type="number" step="any" min="0"></label>
      </div>`);
    step.insertAdjacentHTML("beforeend",`
      <details id="step-advisor"><summary>Compare sampling windows</summary>
        <div id="step-window-table"></div>
        <p class="line-note">Select a width to apply it. Coverage counts measured pixels. Single counts pixels with one reading. Wider windows may include transitions.</p>
      </details>`);
    const recommend=byId("recommend-registration-button");
    const actions=document.createElement("div");
    actions.id="registration-actions";
    recommend.before(actions);
    actions.append(recommend);
    actions.insertAdjacentHTML("beforeend",`<button id="registration-undo" disabled type="button" class="text-button" title="Undo the last registration change, including automatic timing and marker drags.">Undo</button>`);
    byId("registration-reset-x").insertAdjacentHTML("afterend",`
      <button id="registration-previous" type="button" title="Go back one trace view without changing registration." disabled>Previous view</button>
      <span class="step-fit-group">
        <button id="registration-fit-y" type="button" title="Zoom to both line markers YA and YB.">Fit Y</button>
        <button id="registration-fit-x" type="button" title="Zoom to both point markers XA and XB.">Fit X</button>
        <label>Line <input id="step-line-index" aria-label="Selected step line" type="number" step="1" min="1" value="1"></label>
      </span>
      <button id="registration-fit-line" type="button" title="Zoom to the selected line and its boundaries.">Fit line</button>`);
    controller.canvas.insertAdjacentHTML("beforebegin",`<canvas id="trace-overview" tabindex="0" aria-label="Full time trace. Drag a range to zoom, drag its handles to resize, or move the selection. Arrow keys pan, plus and minus zoom, Home resets."
      title="Full time trace · drag to select, move or resize · double-click for full range"></canvas>`);

    const help={
      "map-rows":"Number of measured scan lines. Exclude return passes.",
      "map-cols":"Points per Step row or output bins per Continuous forward line.",
      "scan-pattern":"Use serpentine only if successive rows alternate direction.",
      "first-row-direction":"Physical direction of the first measurement. L → R starts at column 1.",
      "line-width":"Physical distance in millimeters traversed during the active part of the forward pass.",
      "line-height":"Full Y extent of the map in millimeters, measured edge to edge.",
      "line-axis":"Use physical axes when the corresponding extent is calibrated.",
      "line-aggregation":"Combine readings within a bin. Median reduces sensitivity to outliers.",
      "line-index":"Select a forward line starting at 1 to inspect its offset or fit its time range.",
      "basic-start":"Absolute time when the first row starts. Editing this shifts YA and YB together.",
      "basic-center":"Time from the start of each row to the first sampling center. This sets X offset and X phase.",
      "basic-line-period":"Time between consecutive row starts, including return travel. Editing this keeps the first row start fixed.",
      "basic-point-period":"Time between consecutive point centers, including travel and dwell. Editing this moves XB and preserves the X phase.",
      "row-a":"YA is a reference time on a row. Its row offset and phase locate the first row.",
      "row-b":"YB marks the same point in a later row. The time difference divided by Rows apart gives the line period.",
      "rows-apart":"Number of row intervals between YA and YB.",
      "row-offset":"Number of complete rows before the row containing YA. The first row is 0.",
      "y-phase":"Fraction of one row between its start and YA. A value of 0.5 means halfway through.",
      "point-a":"XA marks a point timing feature. Its separation from XB sets the point period.",
      "point-b":"XB marks a later point with the same timing feature. Its distance from XA is divided by Points apart.",
      "points-apart":"Number of point intervals between XA and XB.",
      "x-period-offset":"Number of complete point periods before the first sampling center.",
      "x-phase":"Additional fraction of a point period before the first center. 0.5 places the center halfway through.",
      "window-mode":"Use a fraction of each point period or a fixed duration in seconds.",
      "window-fraction":"A value of 0.65 uses the middle 65% around each center. A value of 1 uses the full period.",
      "window-duration":"Seconds of data around each center. The duration cannot exceed a point period.",
      "phase-aggregation":"Combine readings within the same window. Median is less sensitive to outliers.",
      "line-start":"Absolute start time of the first forward pass before any drift correction.",
      "line-period":"Time from one forward start to the next, including idle and flyback.",
      "line-active":"Duration of constant-speed forward motion. Exclude acceleration, idle time and return travel.",
      "line-speed":"Enter the stage speed after setting width to calculate the active duration.",
      "line-drift":"Use fixed timing, estimate offsets from the return signal or edit offsets manually by line.",
      "line-offset":"Positive offsets shift this line later. Offsets must not make adjacent forward passes overlap.",
      "step-line-index":"Select a row, starting with 1, then choose Fit line."
    };
    for (const [id,text] of Object.entries(help)) {
      const input=byId(id);
      input.title=text;
      input.setAttribute("aria-description",text);
      input.closest("label").title=text;
    }

    const basic={line:"basic-line-period",point:"basic-point-period",start:"basic-start",center:"basic-center"};
    function anchors() {
      const p={};
      for (const name of ["row-a","row-b","point-a","point-b","rows-apart","points-apart","row-offset","x-period-offset","x-phase","y-phase"]) {
        const suffix=name.endsWith("-phase") ? "_fraction" : /-(a|b)$/.test(name) ? "_s" : "";
        p[name.replaceAll("-","_")+suffix]=number(name);
      }
      return p;
    }
    function linkFields(skip) {
      const computed=basicTiming(anchors());
      for (const [name,id] of Object.entries(basic)) {
        if (id!==skip) setControl(id,Number.isFinite(computed[name]) ? Number(computed[name].toPrecision(13)) : null);
      }
    }
    function level(advanced) {
      for (const group of advancedGroups) group.hidden=!advanced;
      byId("step-basic-fields").hidden=advanced;
      byId("step-basic").setAttribute("aria-pressed",String(!advanced));
      byId("step-advanced").setAttribute("aria-pressed",String(advanced));
      linkFields();
    }
    byId("step-basic").onclick=()=>level(false);
    byId("step-advanced").onclick=()=>level(true);
    level(false);

    function showComparison() {
      if (!byId("step-advisor").open || isLine()) return;
      const table=byId("step-window-table");
      if (state.reconstruction?.method!=="dual_offset_phase_window" || !state.prepared) {
        table.textContent="Set valid timing to compare windows.";
        return;
      }
      const p=state.reconstructionParams;
      const candidates=compareWindows(state.prepared.time_s,p);
      const pct=x=>api.inspection.percent(x,1);
      table.innerHTML='<table><thead><tr><th>Width</th><th>Coverage</th><th>Single</th><th>Mean n</th></tr></thead><tbody>'+
        candidates.map(a=>{
          const label=pct(a.fraction);
          if (a.invalid) return '<tr><td>'+label+'</td><td colspan="3">Does not fit</td></tr>';
          const title=a.active ? "Current width" : "Apply "+label+" of each point period";
          return '<tr><td><button type="button" class="text-button" data-fraction="'+a.fraction+'" title="'+title+'" '+
            (a.active?'disabled':'')+'>'+label+'</button></td><td>'+pct(1-a.empty/a.total)+'</td><td>'+
            pct(a.single/a.total)+'</td><td>'+a.mean_count.toFixed(2)+'</td></tr>';
        }).join("")+'</tbody></table>';
    }
    byId("step-advisor").addEventListener("toggle",showComparison);

    const tracked=[
      "reconstruction-method","map-rows","map-cols","scan-pattern","first-row-direction",
      "row-a","row-b","rows-apart","row-offset","y-phase","point-a","point-b","points-apart","x-period-offset","x-phase",
      "window-mode","window-fraction","window-duration","phase-aggregation",
      "line-width","line-height","line-axis","line-start","line-period","line-active","line-drift","line-aggregation","line-lock"
    ];
    const undo=byId("registration-undo"), history=[];
    let last=null, group=null;
    function snapshot() {
      const fields=tracked.map(id=>id==="line-lock" ? byId(id).checked : byId(id).value);
      // Editing a later line first leaves holes in the offsets array.
      // Compare every index so a subsequent edit of an earlier line is undoable.
      return {fields,offsets:Array.from(lines.snapshotOffsets()),stepOffsets:state.stepOffsets};
    }
    function changed(a,b) {
      return a.stepOffsets!==b.stepOffsets || a.fields.some((v,i)=>v!==b.fields[i]) || a.offsets.length!==b.offsets.length ||
        a.offsets.some((v,i)=>!Object.is(b.offsets[i],v));
    }
    function record(key) {
      const next=snapshot();
      if (last && changed(last,next)) {
        if (!key || key!==group) {
          history.push(last);
          if (history.length>24) history.shift();
        }
        group=key;
      }
      last=next;
      undo.disabled=!history.length;
    }
    function applyEdit() {
      byId("registration-recommendation").hidden=true;
      sync();
      renderTrace();
      schedule(0);
    }
    undo.onclick=()=>{
      const entry=history.pop();
      if (!entry) return;
      closeInspection();
      tracked.forEach((id,i)=>setControl(id,entry.fields[i]));
      lines.restoreOffsets(entry.offsets);
      state.stepOffsets=entry.stepOffsets;
      group=null;
      last=entry;
      undo.disabled=!history.length;
      linkFields();
      applyEdit();
    };
    for (const [key,id] of Object.entries(basic)) {
      const input=byId(id);
      input.addEventListener("input",()=>{
        const edits=editBasic(anchors(),key,number(id));
        if (!edits) return;
        state.stepOffsets=null;
        for (const [target,value] of Object.entries(edits)) setControl(target,value);
        linkFields(id);
        applyEdit();
      });
      input.addEventListener("blur",()=>linkFields());
    }
    byId("step-window-table").addEventListener("click",event=>{
      const fraction=event.target.dataset.fraction;
      if (!fraction) return;
      setControl("window-mode","fraction");
      setControl("window-fraction",fraction);
      record();
      applyEdit();
    });
    function afterEdit(event) {
      const id=event.target.id;
      if (!tracked.includes(id) && !Object.values(basic).includes(id) && id!=="line-offset" && id!=="line-speed") return;
      if (event.type==="input" && event.target.tagName==="SELECT") return;
      record(event.target.type==="number" ? id : null);
      if (event.type==="change") group=null;
      if (advancedGroups.some(g=>g.contains(event.target))) linkFields();
    }
    stage.addEventListener("input",afterEdit);
    stage.addEventListener("change",afterEdit);
    stage.addEventListener("focusout",()=>{group=null;});
    controller.canvas.addEventListener("pointerup",()=>{
      record("marker");
      group=null;
    });

    const previous=byId("registration-previous"), views=[];
    const overview=byId("trace-overview");
    let lastView=null, suppress=false, drag=null, gesture=false, wheelAt=-Infinity, cached=null;
    const px=event=>clamp((event.clientX-overview.getBoundingClientRect().left)/overview.clientWidth,0,1);
    function viewChanged(view) {
      if (!view) return;
      if (last && !suppress && !gesture && lastView && Object.keys(view).some(k=>view[k]!==lastView[k])) {
        const wheel=performance.now()-wheelAt<120;
        if (!wheel || !views.length || performance.now()-views[views.length-1].time>350) {
          views.push({view:lastView,time:wheel ? performance.now() : -Infinity});
          if (views.length>30) views.shift();
        } else views[views.length-1].time=performance.now();
        gesture=Boolean(drag || controller.drag?.type==="pan");
      }
      lastView=view;
      previous.disabled=!views.length;
      paintOverview();
    }
    controller.canvas.addEventListener("wheel",()=>{wheelAt=performance.now();},true);
    for (const name of ["pointerup","pointercancel"]) {
      controller.canvas.addEventListener(name,()=>{gesture=false;group=null;});
    }
    previous.onclick=()=>{
      const entry=views.pop();
      if (!entry) return;
      suppress=true;
      try {
        closeInspection();
        controller.setView(entry.view);
      } finally { suppress=false; previous.disabled=!views.length; }
    };
    function fit(a,b) {
      if (![a,b].every(Number.isFinite)) return;
      closeInspection();
      const pad=Math.abs(b-a)*0.1 || 0.1;
      controller.setView({xMin:Math.min(a,b)-pad,xMax:Math.max(a,b)+pad});
    }
    byId("registration-fit-y").onclick=()=>fit(number("row-a"),number("row-b"));
    byId("registration-fit-x").onclick=()=>fit(number("point-a"),number("point-b"));
    const selected=byId("step-line-index");
    function selectRow(row) {
      if (isLine()) lines.selectRow(row);
      else selected.value=clamp(row+1,1,Math.max(1,number("map-rows")||1));
    }
    selected.onchange=()=>selectRow(Math.trunc(number("step-line-index")||1)-1);
    byId("registration-fit-line").onclick=()=>{
      const m=state.reconstruction;
      if (!m) return;
      const r=clamp(Math.trunc(number(isLine()?"line-index":"step-line-index")||1)-1,0,m.rows-1);
      const timing=m.timing;
      const a=timing.row_starts_s?.[r] ?? timing.row0_s+r*timing.row_period_s;
      fit(a,timing.row_starts_s?.[r+1] ?? a+timing.row_period_s);
    };

    // Cache one min/max envelope of the prepared signal per canvas size.
    // Moving the selection only repaints the overlay on this full-trace image.
    function paintOverview() {
      const w=overview.clientWidth, h=overview.clientHeight;
      if (!w || !h) return;
      if (overview.width!==w) overview.width=w;
      if (overview.height!==h) overview.height=h;
      const ctx=overview.getContext("2d");
      ctx.clearRect(0,0,w,h);
      const t=state.prepared?.time_s;
      if (!t?.length || t[t.length-1]<=t[0]) { cached=null; return; }
      const start=t[0], span=t[t.length-1]-start;
      if (cached?.source!==state.prepared || cached.w!==w || cached.h!==h) {
        const strip=document.createElement("canvas");
        strip.width=w;
        strip.height=h;
        const ink=strip.getContext("2d");
        const values=state.prepared.values;
        const lo=new Float64Array(w).fill(Infinity), hi=new Float64Array(w).fill(-Infinity);
        let min=Infinity, max=-Infinity;
        for (let i=0;i<t.length;i++) {
          const x=Math.min(w-1,Math.floor(w*(t[i]-start)/span)), y=values[i];
          if (!Number.isFinite(y)) continue;
          lo[x]=Math.min(lo[x],y); hi[x]=Math.max(hi[x],y);
          min=Math.min(min,y); max=Math.max(max,y);
        }
        const py=v=>max===min ? h/2 : 3+(max-v)/(max-min)*(h-6);
        ink.strokeStyle="#398373";
        ink.beginPath();
        for (let x=0;x<w;x++) if (lo[x]<=hi[x]) {
          ink.lineTo(x+0.5,py(lo[x]));
          ink.lineTo(x+0.5,py(hi[x]));
        }
        ink.stroke();
        cached={source:state.prepared,w,h,strip,start,span};
      }
      ctx.drawImage(cached.strip,0,0);
      const left=clamp(((lastView?.xMin??start)-start)/span,0,1);
      const right=clamp(((lastView?.xMax??start+span)-start)/span,0,1);
      cached.left=left; cached.right=right;
      ctx.fillStyle="rgba(215,225,238,0.64)";
      ctx.fillRect(0,0,w*left,h);
      ctx.fillRect(w*right,0,w*(1-right),h);
      ctx.fillStyle="rgba(39,95,230,.08)";
      ctx.fillRect(w*left,0,w*(right-left),h);
      ctx.strokeStyle="#376bc8";
      ctx.strokeRect(w*left+0.5,0.5,Math.max(1,w*(right-left)-1),h-1);
      ctx.fillStyle="#376bc8";
      for (const x of [left,right]) ctx.fillRect(clamp(w*x-2,0,w-4),h/4,4,h/2);
    }
    function hit(x) {
      const {left,right,w}=cached;
      if (Math.abs(x-(left+right)/2)<Math.min(3/w,(right-left)/3) && right-left<1) return "move";
      if (Math.abs(x-left)*w<6) return "left";
      if (Math.abs(x-right)*w<6) return "right";
      return x>left && x<right && right-left<1 ? "move" : "draw";
    }
    function go(a,b) {
      const {start,span}=cached;
      const xMin=start+a*span, xMax=start+b*span;
      if (xMax>xMin) controller.setView({...controller.view,xMin,xMax});
    }
    overview.onpointerdown=event=>{
      if (!cached || event.button!==0) return;
      closeInspection();
      const origin=px(event);
      drag={a:cached.left,b:cached.right,origin,mode:hit(origin)};
      overview.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    overview.onpointermove=event=>{
      if (!cached) return;
      if (!drag) {
        const mode=hit(px(event));
        overview.style.cursor=mode==="move" ? "grab" : mode==="draw" ? "crosshair" : "ew-resize";
        return;
      }
      const range=overviewRange(drag.mode,drag.a,drag.b,drag.origin,px(event),1/cached.w);
      if (range) go(...range);
    };
    overview.onpointerup=overview.onpointercancel=()=>{
      gesture=false;
      drag=null;
    };
    overview.ondblclick=()=>{closeInspection();controller.fullX();};
    overview.onkeydown=event=>{
      if (!cached || !["Home","ArrowLeft","ArrowRight","+","=","-"].includes(event.key)) return;
      event.preventDefault();
      closeInspection();
      if (event.key==="Home") {controller.fullX();return;}
      const {left,right,w}=cached;
      const pan=event.key.startsWith("Arrow");
      const width=clamp((right-left)*(pan?1:event.key==="-"?1.5:0.65),1/w,1);
      const delta=pan ? width*(event.key==="ArrowLeft"?-0.2:0.2) : 0;
      const a=clamp((left+right-width)/2+delta,0,1-width);
      go(a,a+width);
    };
    new ResizeObserver(paintOverview).observe(overview);

    function refresh() {
      record(controller.drag?.type==="marker" ? "marker" : null);
      linkFields(document.activeElement?.id);
      selected.max=Math.max(1,number("map-rows")||1);
      if (Number(selected.value)>Number(selected.max)) selected.value=selected.max;
      byId("registration-fit-line").disabled=!state.reconstruction;
      showComparison();
      lastView=controller.resolvedView();
      paintOverview();
    }
    function reset() {
      history.length=views.length=0;
      group=last=lastView=drag=cached=null;
      gesture=false;
      undo.disabled=previous.disabled=true;
      selected.value=1;
      byId("step-advisor").open=false;
    }
    refresh();
    return {refresh,viewChanged,reset,selectRow,checkpoint:()=>record(null)};
  }

  api.registrationTools=Object.freeze({create,basicTiming,editBasic,compareWindows,overviewRange});
})(typeof window!=="undefined"?window:globalThis);
