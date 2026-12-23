(function(root) {
  "use strict";
  const api = root.MapReconstructionWeb;
  const byId = id => document.getElementById(id);
  const field = name => byId("line-" + name);
  const read = name => field(name).valueAsNumber;
  const write = (name, value) => { field(name).value = value ?? ""; };
  const percent = (count, total) => api.inspection.percent(count,total);
  const isLine = () => byId("reconstruction-method").value === "continuous_line";
  const rows = () => byId("map-rows").valueAsNumber;
  const index = () => Math.min(rows()-1, Math.max(0, Math.trunc(read("index")||1)-1));
  const digits = x => Number(x.toPrecision(9));
  const timingNames = ["start","period","active"];
  const optional = name => field(name).value === "" ? null : read(name);

  function create({state, schedule, renderTrace, zoom, clearNote}) {
    let offsets = [];
    const stepTitle = byId("recommend-registration-button").title;
    const stepHint = byId("registration-hint").textContent;

    function reset(params) {
      offsets = params ? Array.from(params.offsets_s) : [];
      for (const name of timingNames) write(name,params?.[name+"_s"]);
      for (const name of ["width","height"]) write(name,params?.[name+"_mm"]);
      write("aggregation",params?.aggregation || "median");
      write("axis",params?.axis_unit || "px");
      write("drift",params?.drift_mode || "fixed");
      write("index",1);
      field("lock").checked = Boolean(params);
      clearNote();
      sync();
    }

    function sync() {
      const active = isLine();
      for (const id of ["line-registration","line-geometry","line-exports","line-legend","line-pattern"]) {
        byId(id).hidden = !active;
      }
      for (const id of ["step-registration","step-legend","step-pattern"]) byId(id).hidden = active;
      byId("stage-3").classList.toggle("continuous-mode",active);
      byId("reconstruction-summary").hidden = active;
      byId("registration-hint").textContent = active
        ? "Drag Start, End or Next · zoom to inspect a line" : stepHint;
      const button = byId("recommend-registration-button");
      button.title = active ? "Estimates line timing. Check forward duration against stage speed before quantitative use." : stepTitle;
      button.setAttribute("aria-label",button.title);
      button.textContent = active ? "Recommend line timing" : "Recommend registration";
      if (!active) return;
      field("index").max = Number.isInteger(rows()) && rows()>0 ? rows() : 1;
      field("speed").disabled = !(read("width")>0);
      if (document.activeElement!==field("speed")) {
        write("speed",read("width")>0 && read("active")>0 ? digits(read("width")/read("active")) : null);
      }
      const manual=field("drift").value==="manual";
      field("offset").disabled=!manual;
      if (document.activeElement!==field("offset") || !manual) {
        write("offset",field("drift").value==="fixed" ? 0 : digits(1000*(offsets[index()]||0)));
      }
    }

    function params() {
      const count = rows();
      if (timingNames.some(name=>!Number.isFinite(read(name)))) {
        throw new Error("Recommend line timing or enter start, cycle and active duration.");
      }
      if (!Number.isInteger(count) || count<1 || count>1000000) throw new Error("Enter a valid row count.");
      return api.continuous.normalizeParams({
        rows:count, cols:byId("map-cols").valueAsNumber,
        scan_pattern:"same_direction",first_row_ltr:byId("first-row-direction").value==="ltr",
        start_s:read("start"),period_s:read("period"),active_s:read("active"),
        width_mm:optional("width"),height_mm:optional("height"),axis_unit:field("axis").value,
        drift_mode:field("drift").value,aggregation:field("aggregation").value,
        offsets_s:offsets.length ? Array.from({length:count},(_,r)=>offsets[r]??0) : null
      });
    }

    function note(message, label) {
      const node=byId("registration-recommendation");
      node.hidden=false;
      node.className="recommendation-note recommendation-"+label;
      node.textContent=message;
    }

    function fit(p, ratio) {
      const {time_s,values}=state.prepared;
      const result=api.lineRegistration.adaptive(time_s,values,p,ratio);
      offsets=result.offsets_s;
      return "Matched "+result.matched+" of "+p.rows+" lines.";
    }

    function recommend() {
      const {time_s,values}=state.prepared;
      const hold=field("lock").checked;
      if (hold && !(read("active")>0)) throw new Error("Enter the duration to hold, or clear Hold duration.");
      const rec=api.lineRegistration.recommend(time_s,values,{rows:rows(),active_s:hold ? read("active") : null});
      for (const name of timingNames) write(name,hold && name==="active" ? rec.active_s : digits(rec[name+"_s"]));
      offsets=[];
      write("index",1);
      write("drift","fixed");
      let detail = "Fixed cycle.";
      if (rec.ratio && rec.confidence_label!=="low") {
        try {
          detail=fit(params(),rec.ratio);
          write("drift","adaptive");
        } catch { detail="Fixed cycle. Check alignment."; }
      }
      sync();
      note(rec.confidence_label.toUpperCase()+" confidence · "+detail+
        (hold ? " Duration held." : " Forward duration is an estimate. Verify with stage speed."),rec.confidence_label);
      schedule(0);
    }

    function traceConfig() {
      const p=state.reconstructionParams;
      const result=state.reconstruction;
      if (!p || result?.method!=="continuous_line") return {lineWindows:[],markers:[]};
      const {row_starts_s:starts,row_ends_s:ends}=result.timing;
      const r=index();
      const markers=[
        {id:"line-start",label:"Start",value:starts[r],color:"#087451"},
        {id:"line-active",label:"End",value:ends[r],color:"#c25a14"}
      ];
      if (r+1<p.rows) markers.push({id:"line-period",label:"Next",value:starts[r+1],color:"#275fe6"});
      const bins={counts:result.sample_counts,cols:p.cols,rtl:p.first_row_ltr===false};
      return {
        markers,
        lineWindows:starts.map((start,i)=>{
          const empty=result.qc.rows[i].empty;
          return {start,end:ends[i],next:starts[i+1],warning:empty===p.cols,
            partial:empty>0 && empty<p.cols ? bins : null};
        })
      };
    }

    function moveMarker(id,value,finished) {
      const r=index();
      const mode=field("drift").value;
      const delta=i=>mode==="fixed"?0:(offsets[i]||0);
      const base=read("start")+r*read("period");
      if (id==="line-start") {
        if (mode==="manual") offsets[r]=value-base;
        else write("start",value-r*read("period")-delta(r));
      } else if (id==="line-active") {
        write("active",Math.max(1e-9,value-base-delta(r)));
        field("lock").checked=true;
      } else if (id==="line-period") {
        const period=value-base-delta(r+1);
        write("period",period);
        write("start",base-r*period);
      }
      clearNote();
      sync();
      schedule(finished?0:30);
    }

    function showLine() {
      const timing=state.reconstruction?.timing;
      const r=index();
      if (!timing?.row_starts_s || !Number.isFinite(timing.row_starts_s[r])) return;
      const start=timing.row_starts_s[r];
      const cycle=timing.row_period_s;
      zoom({xMin:start-0.1*cycle,xMax:start+1.12*cycle});
    }

    function selectRow(row) {
      write("index",row+1);
      sync();
      inspect();
    }

    function inspect() {
      const qc=state.reconstruction?.qc;
      const r=index(), row=qc?.rows[r];
      field("selection").textContent=Number.isInteger(r) && r>=0 ? "Line "+(r+1) : "";
      field("row-stats").textContent=row ?
        (row.empty===state.reconstruction.cols ? "No readings across this line" :
          row.empty+" / "+state.reconstruction.cols+" bins missing · "+row.single+" single · "+
          (row.max_gap_s*1000).toFixed(1)+" ms max gap") : "";
    }

    function advice() {
      const p=state.reconstructionParams;
      if (!field("advisor").open || !isLine() || !p || state.reconstruction?.method!=="continuous_line") return;
      const sizes=Array.from(new Set([0.5,2/3,0.8,1,1.25].map(f=>Math.max(1,Math.round(p.cols*f)))))
        .filter(c=>c*p.rows<=api.reconstruction.MAX_RECONSTRUCTION_PIXELS);
      const list=api.continuous.advise(state.prepared.time_s,p,sizes);
      field("advice").innerHTML=list.map(a=>
        '<tr><td><button class="text-button" type="button" data-cols="'+a.cols+'" '+
        (a.cols===p.cols?'disabled':'')+'>'+a.cols+'</button></td><td>'+a.mean_count.toFixed(2)+
        '</td><td>'+a.empty+" ("+percent(a.empty,a.total)+")"+'</td><td>'+percent(a.single,a.total)+'</td></tr>').join("");
    }

    function render() {
      const p=state.reconstructionParams;
      const result=state.reconstruction;
      const ready=result?.method==="continuous_line" && isLine();
      field("export").disabled=byId("counts-export").disabled=!ready;
      field("qc").hidden=!ready;
      field("worst").disabled=field("zoom").disabled=!ready;
      inspect();
      if (!ready) {
        field("times").textContent="Set the forward interval to cover constant-speed travel only.";
        return;
      }
      const {qc,timing}=result;
      const n=p.rows*p.cols;
      field("times").textContent="Flyback + idle ≈ "+(p.period_s-p.active_s).toPrecision(4)+
        " s · "+(timing.bin_s*1000).toPrecision(4)+" ms per column";
      field("metrics").innerHTML=[
        [percent(qc.empty,n),"Empty bins"],[percent(qc.single,n),"Single"],[qc.median_count,"Median n"]
      ].map(([value,label])=>"<div><strong>"+value+"</strong>"+label+"</div>").join("");
      advice();
    }

    function bind() {
      byId("reconstruction-method").addEventListener("change",()=>{
        clearNote();
        sync();
        schedule(0);
      });
      field("drift").addEventListener("change",()=>{
        clearNote();
        if (field("drift").value==="adaptive") {
          try { note(fit(params())+" Check offsets against the trace.","medium"); }
          catch(error) {
            write("drift",state.reconstructionParams?.drift_mode==="manual" ? "manual" : "fixed");
            note(error.message,"low");
          }
        }
        sync();
        schedule(0);
      });
      for (const name of ["width","height","axis",...timingNames,"speed","offset","aggregation"]) {
        const input=field(name);
        input.addEventListener(input.tagName==="SELECT"?"change":"input",()=>{
          if (name==="offset") offsets[index()]=read(name)/1000;
          if (name==="active" || name==="speed") field("lock").checked=true;
          if (name==="speed") write("active",read("speed")>0 ? read("width")/read("speed") : null);
          if (timingNames.includes(name) || name==="speed" || name==="offset") {
            clearNote();
            if (field("drift").value==="adaptive") {
              note("Using saved offsets. Switch to Fixed, then Adaptive to fit again.","medium");
            }
          }
          sync();
          schedule(65);
        });
      }
      byId("map-rows").addEventListener("input",()=>{
        if (offsets.length && offsets.length!==rows()) {
          offsets=[];
          write("drift","fixed");
        }
        if (read("index")>rows()) write("index",1);
      });
      field("index").addEventListener("input",()=>{
        if (!Number.isInteger(read("index")) || index()+1!==read("index")) return;
        sync();
        inspect();
        renderTrace();
      });
      field("index").addEventListener("change",()=>write("index",index()+1));
      field("zoom").addEventListener("click",showLine);
      field("worst").addEventListener("click",()=>{
        const list=state.reconstruction.qc.rows;
        write("index",1+list.reduce((max,row,i)=>row.max_gap_s>list[max].max_gap_s ? i : max,0));
        sync();
        inspect();
        renderTrace();
        showLine();
      });
      field("advisor").addEventListener("toggle",advice);
      field("advice").addEventListener("click",event=>{
        const cols=event.target.dataset.cols;
        if (!cols) return;
        byId("map-cols").value=cols;
        schedule(0);
      });
      sync();
    }
    return {bind,params,selectRow,reset,sync,recommend,render,traceConfig,moveMarker,
      snapshotOffsets:()=>offsets.slice(), restoreOffsets:values=>{ offsets=values.slice(); }};
  }
  api.lineControls=Object.freeze({create,isLine});
})(window);
