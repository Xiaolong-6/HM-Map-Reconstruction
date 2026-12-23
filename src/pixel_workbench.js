(function(root) {
  "use strict";
  const api=root.MapReconstructionWeb=root.MapReconstructionWeb||{};
  const byId=id=>document.getElementById(id);
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(n,hi));

  // Keep the entire trial outside appState. Both maps use the same physical
  // grid, aggregation, display units and color limits. Only time changes.
  function simulate(prepared, signal, params, original, ms) {
    const shifted=api.windowPreview.shiftParams(params,ms/1000);
    const data={timeS:prepared.time_s,signals:{[signal]:prepared.values}};
    const run=original.method==="continuous_line" ? api.continuous.reconstruct : api.reconstruction.reconstructPhaseWindow;
    const map=run(data,signal,shifted);
    const coverage=api.coverage.analyze(data.timeS,shifted,map);
    let minimum=Infinity,maximum=-Infinity;
    for(const values of [original.values,map.values]) {
      for(const value of values) {
        if(!Number.isFinite(value))continue;
        minimum=Math.min(minimum,value);
        maximum=Math.max(maximum,value);
      }
    }
    const levels=minimum<maximum ? {minimum,maximum} : null;
    return {map,params:shifted,coverage,levels};
  }

  function create({state,select,apply,displayUnit,pending,refreshMaps,getView,renderTrace}) {
    const panel=byId("pixel-inspector"), source=byId("pixel-source"), plot=byId("px-plot");
    const slider=byId("px-slider"), field=byId("px-ms"), undo=byId("px-discard");
    const accept=byId("px-apply"), mode=byId("px-trace-mode"), stage=byId("stage-3");
    let cell=null, trial=null, candidate=null, timer=null, missing=0, full=false, failure="";
    const dirty=()=>!!(trial || timer!==null || failure);
    const stepMs=()=>1000*(state.reconstruction.timing.bin_s??state.reconstruction.timing.point_period_s);
    const format=v=>Number.isFinite(v) ? Number((v*displayUnit().scale).toPrecision(6)).toString() : "—";

    function draw() {
      if(!cell || source.hidden || !plot.clientWidth || !plot.clientHeight)return;
      api.windowPreview.draw(plot,state.prepared,cell,candidate,displayUnit(),stepMs()/2000);
    }
    new ResizeObserver(draw).observe(plot);

    function layout() {
      const open=!!cell;
      panel.hidden=!open;
      source.hidden=!open||full;
      byId("timing-tools").hidden=!source.hidden;
      mode.hidden=!open||dirty();
      mode.textContent=full?"Sample window":"Full trace tools";
      mode.setAttribute("aria-pressed",String(full));
      stage.classList.toggle("inspecting",open);
      stage.classList.toggle("shifting",dirty());
      byId("preview-status").hidden=!dirty();
      panel.setAttribute("aria-busy",String(timer!==null));
      byId("px-edges").hidden=!trial;
      byId("gap-preview").disabled=dirty();
      byId("gap-widen").disabled=dirty();
      // Keep other registration edits and saves from racing a pending preview.
      stage.querySelector(".control-panel").inert=dirty();
      byId("quality").inert=dirty();
      undo.disabled=!dirty();
      accept.disabled=!trial || timer!==null || pending();
      byId("open-inspector").hidden=open;
    }

    function update() {
      layout();
      if(!cell)return;
      const m=state.reconstruction;
      candidate=trial ? api.inspection.pixel(trial.coverage,trial.map,state.prepared.values,cell.row,cell.col) : null;
      byId("px-row").max=m.rows;
      byId("px-col").max=m.cols;
      byId("px-row").value=cell.row+1;
      byId("px-col").value=cell.col+1;
      byId("px-aggregate").textContent=state.reconstructionParams.aggregation;
      byId("px-unit").textContent=displayUnit().unit||"Value";
      byId("px-count").textContent=cell.count;
      byId("px-value").textContent=format(cell.value);
      byId("px-empty").textContent=missing.toLocaleString("en-US");
      byId("px-trial-count").textContent=candidate?.count??"—";
      byId("px-trial-value").textContent=format(candidate?.value);
      byId("px-trial-empty").textContent=trial?.coverage.missing.length.toLocaleString("en-US")??"—";
      const note=byId("px-note"), current=candidate||cell;
      note.classList.toggle("caution",!!failure || current.count<2);
      note.textContent=failure || (timer!==null ? (trial?"Updating · showing last preview":"Recalculating preview…") :
        !current.count ? (current.outside?"Outside recording":"No samples in window") :
        current.count===1 ? "One sample · verify timing" :
        trial ? "Check alignment before applying" : "Arrow keys move the crosshair");
      draw();
    }

    function discard() {
      const wasDirty=dirty();
      clearTimeout(timer);
      timer=trial=candidate=null;
      failure="";
      slider.value=field.value=0;
      update();
      if(wasDirty)refreshMaps();
    }
    function inspect(selection,totalMissing) {
      if(selection?.row==null) {
        cell=null;
        full=false;
        discard();
      } else {
        cell=selection;
        missing=totalMissing;
        slider.title="±"+Number((stepMs()/2).toPrecision(5))+" ms · half a pixel period";
        update();
      }
    }

    function preview(ms) {
      if(!cell || pending())return;
      clearTimeout(timer);
      timer=null;
      failure="";
      full=false;
      if(ms===0) {
        discard();
        return;
      }
      if(!Number.isFinite(ms) || Math.abs(ms)>stepMs()*.5000000001) {
        failure="Enter a shift within ±"+Number((stepMs()/2).toPrecision(5))+" ms";
        const drawn=!!trial;
        trial=null;
        if(drawn)refreshMaps();
      } else {
        // Keep the last pair on screen during a drag. A stale trial cannot
        // be applied, and the sample count map need not be redrawn per tick.
        timer=setTimeout(()=>{
          timer=null;
          if(!cell||pending()){discard();return;}
          try {
            trial=simulate(state.prepared,state.signal,state.reconstructionParams,state.reconstruction,ms);
          } catch(error) {
            trial=null;
            failure=error.message||String(error);
          }
          update();
          refreshMaps();
        },75);
      }
      update();
    }

    slider.addEventListener("input",()=>{
      if(!cell)return;
      field.value=Number((stepMs()*slider.valueAsNumber/100).toPrecision(12));
      preview(field.valueAsNumber);
    });
    field.addEventListener("input",()=>{
      if(!cell)return;
      const ms=field.valueAsNumber;
      slider.value=Number.isFinite(ms)?100*ms/stepMs():0;
      preview(ms);
    });
    undo.onclick=discard;
    accept.onclick=()=>{
      if(!trial||!cell||timer!==null||pending())return;
      const {params}=trial,{row,col}=cell;
      discard();
      apply(params,row,col);
    };
    mode.onclick=()=>{
      full=!full;
      layout();
      if(full)renderTrace();
      else draw();
    };
    for(const id of ["px-row","px-col"]) {
      const input=byId(id);
      const commit=()=>{
        if(!cell)return;
        const read=(name,n,max)=>clamp(Math.trunc(byId(name).valueAsNumber||n+1),1,max)-1;
        select(read("px-row",cell.row,state.reconstruction.rows),read("px-col",cell.col,state.reconstruction.cols));
      };
      input.addEventListener("change",commit);
      input.addEventListener("keydown",event=>{if(event.key==="Enter")commit();});
    }
    function move(dr,dc) {
      const view=getView(),m=state.reconstruction;
      if(!m||pending())return;
      const y=view ? Math.floor((view.yMin+view.yMax)/2) : Math.floor(m.rows/2);
      const x=view ? Math.floor((view.xMin+view.xMax)/2) : Math.floor(m.cols/2);
      const r=cell?.row??(state.flipY ? m.rows-1-y : y);
      select(clamp(r+(state.flipY?-dr:dr),0,m.rows-1),clamp((cell?.col??x)+dc,0,m.cols-1));
    }
    byId("open-inspector").onclick=()=>move(0,0);
    for(const name of ["map-canvas","count-canvas"]) {
      const canvas=byId(name);
      canvas.addEventListener("pointerdown",()=>canvas.focus({preventScroll:true}));
    }
    document.addEventListener("keydown",event=>{
      if(state.activeStage!==3 || event.defaultPrevented || event.altKey || event.shiftKey ||
        event.target.closest("input,textarea,select,[contenteditable],dialog") || byId("trace-overview")===event.target)return;
      if(event.metaKey||event.ctrlKey) {
        if(event.key.toLowerCase()==="z") {
          event.preventDefault();
          if(dirty())discard();
          else byId("registration-undo").click();
        }
        return;
      }
      const onMap=event.target===byId("map-canvas")||event.target===byId("count-canvas");
      if(!cell&&!onMap)return;
      const direction={ArrowUp:[-1,0],ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1]}[event.key];
      if(direction || (event.key==="Enter"&&onMap)) {
        event.preventDefault();
        move(...(direction||[0,0]));
      }
    });
    return {inspect,discard,dirty,draw,get trial(){return trial;}};
  }
  api.pixelWorkbench=Object.freeze({create,simulate});
})(typeof window!=="undefined"?window:globalThis);
