(function (root) {
  "use strict";

  const api = root.MapReconstructionWeb;
  const appVersion = "0.5.0";
  const state = {
    source: null,
    rawBytes: null,
    originalFilename: null,
    signal: null,
    prepared: null,
    reconstruction: null,
    reconstructionParams: null,
    stepOffsets: null,
    processed: null,
    histogram: null,
    colorLimits: null,
    flipY: false,
    mapViewMode: "pixel",
    pendingImport: null,
    activeStage: 1,
  };

  const byId = id => document.getElementById(id);
  let prepPlotController = null;
  let registrationPlotController = null;
  let rawMapController = null;
  let countMapController = null;
  let processedMapController = null;
  let registrationTools, analysisTools, workbench;
  let reconstructionTimer = null;
  let reconstructionQueued = false;
  const isLine = api.lineControls.isLine;
  const lines = api.lineControls.create({
    state, schedule:scheduleReconstruction, renderTrace:renderRegistrationTrace,
    zoom:view=>registrationPlotController.setView(view),
    clearNote:()=>renderRegistrationRecommendation(null)
  });

  function mapAxes() {
    const p = state.reconstructionParams;
    return isLine() && p ? {widthMm:p.width_mm, heightMm:p.height_mm, axisUnit:p.axis_unit}
      : {xLabel:"Column", yLabel:"Row"};
  }

  function setStatus(id, message, kind) {
    const node = byId(id);
    node.textContent = message;
    node.className = "status" + (kind ? " " + kind : "");
  }

  function escapeHtml(text) {
    return String(text)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  let cachedUnit=null;
  function rawDisplayUnit() {
    const values = state.source && state.signal ? state.source.signals[state.signal] : null;
    if (values && cachedUnit?.values===values && cachedUnit.signal===state.signal) return cachedUnit.unit;
    const unit=api.displayUnits.displayUnitForSignal(state.signal || "", values);
    cachedUnit=values ? {values,signal:state.signal,unit} : null;
    return unit;
  }

  function processingShapeFromControls() {
    return {
      transform: byId("map-transform").value,
      normalization: byId("map-normalization").value,
      value_scale: byId("value-scale").value,
    };
  }

  function normalizationReferenceScale(config) {
    const transform = config.transform || "raw";
    return ["raw", "absolute", "negate"].includes(transform) ? rawDisplayUnit().scale : 1;
  }

  function processingDisplayScale(config) {
    const current = config || processingShapeFromControls();
    if (
      current.transform === "custom" ||
      current.normalization !== "none" ||
      current.value_scale === "log10"
    ) return 1;
    return rawDisplayUnit().scale;
  }

  function currentDisplayUnit() {
    const raw = rawDisplayUnit();
    if (!state.processed) return raw;
    if (state.processed.is_dimensionless) {
      return api.displayUnits.displayUnit(state.processed.value_label, "", 1);
    }
    return api.displayUnits.displayUnit(
      state.processed.value_label,
      raw.unit,
      raw.scale,
    );
  }

  function withUnit(label, unit) {
    return unit ? label + " (" + unit + ")" : label;
  }

  function updateDisplayUnitLabels() {
    const raw = rawDisplayUnit();
    const shape = processingShapeFromControls();
    const referenceUnit = normalizationReferenceScale(shape) === raw.scale ? raw.unit : "";
    const displayUnit = processingDisplayScale(shape) === raw.scale ? raw.unit : "";

    byId("constant-baseline-label").textContent = withUnit("Constant baseline", raw.unit);
    byId("gate-min-label").textContent = withUnit("Gate min", raw.unit);
    byId("gate-max-label").textContent = withUnit("Gate max", raw.unit);
    byId("map-baseline-value-label").textContent = withUnit("Baseline value", raw.unit);
    byId("normalization-reference-label").textContent = withUnit("Reference", referenceUnit);
    byId("color-min-label").textContent = withUnit("Min", displayUnit);
    byId("color-max-label").textContent = withUnit("Max", displayUnit);
    byId("hist-min-label").textContent = withUnit("Min", displayUnit);
    byId("hist-max-label").textContent = withUnit("Max", displayUnit);
    byId("hist-width-label").textContent = withUnit("Bin width", displayUnit);
  }

  function activateStage(stage) {
    if (stage === 2 && !state.source) return;
    if (stage === 3 && !state.prepared) return;
    if (stage === 4 && (!state.reconstruction || reconstructionQueued)) return;
    if(stage!==3 && workbench?.dirty()) workbench.discard();
    closeMap();
    if (prepPlotController.regionDrawMode) prepPlotController.setRegionDrawMode(false);
    byId("pixel-tip").hidden=true;
    for(const menu of document.querySelectorAll(".axis-menu[open]"))menu.open=false;
    state.activeStage = stage;
    document.querySelectorAll(".stage").forEach(node => {
      node.classList.toggle("active", node.id === "stage-" + stage);
    });
    document.querySelectorAll(".stage-button").forEach(node => {
      const active=Number(node.dataset.stage)===stage;
      node.classList.toggle("active", active);
      if(active)node.setAttribute("aria-current","step");
      else node.removeAttribute("aria-current");
    });
    if (stage === 1) importPlot();
    if (stage === 2) renderTrace();
    if (stage === 3) {
      registrationTools?.refresh();
      renderRegistrationTrace();
      renderReconstruction();
      workbench?.draw();
      if (!state.reconstruction) scheduleReconstruction(0);
    }
    if (stage === 4) renderAnalysis();
  }

  function updateStageAvailability() {
    const stage2 = document.querySelector('.stage-button[data-stage="2"]');
    const stage3 = document.querySelector('.stage-button[data-stage="3"]');
    const stage4 = document.querySelector('.stage-button[data-stage="4"]');
    stage2.disabled = !state.source;
    stage3.disabled = !state.prepared;
    byId("continue-analysis").disabled = stage4.disabled = !state.reconstruction || reconstructionQueued;
    updateContext();
    api.shell?.update?.();
    byId("continue-preparation-button").disabled = !state.source;
    byId("continue-reconstruction-button").disabled = !state.prepared;
    byId("export-prepared-button").disabled = !state.prepared;
    byId("export-raw-button").disabled = !state.reconstruction;
    byId("export-processed-button").disabled =
      !state.processed || !state.processed.values.some(Number.isFinite);
    byId("export-summary-button").disabled = !state.source;
    byId("export-report-button").disabled = !state.reconstruction;
    if (!state.source && state.activeStage > 1) activateStage(1);
    else if (!state.prepared && state.activeStage > 2) activateStage(2);
    else if (!state.reconstruction && state.activeStage > 3) activateStage(3);
  }

  function renderSourceSummary() {
    importPlot();
    const node = byId("source-summary");
    if (!state.source) {
      node.className = "summary empty";
      node.textContent = "No source loaded.";
      return;
    }
    const time = state.source.timeS;
    const duration = time.length > 1 ? time[time.length - 1] - time[0] : 0;
    node.className = "summary";
    const filename = state.originalFilename || state.source.sourceName || "";
    node.innerHTML =
      "<dl>" +
      "<dt>File</dt><dd class=\"summary-file\" title=\"" + escapeHtml(filename) + "\">" + escapeHtml(filename) + "</dd>" +
      "<dt>Format</dt><dd>" + escapeHtml(state.source.metadata && state.source.metadata.import_format ? "Generic table" : state.source.schema) + "</dd>" +
      "<dt>Samples</dt><dd>" + state.source.sampleCount.toLocaleString() + "</dd>" +
      "<dt>Duration</dt><dd>" + duration.toPrecision(6) + " s</dd>" +
      "<dt>Signals</dt><dd>" + state.source.signalNames.length + "</dd>" +
      "</dl>";
  }

  function populateSignals(preferredSignal) {
    const select = byId("signal-select");
    select.replaceChildren();
    if (!state.source) {
      select.disabled = true;
      state.signal = null;
      return;
    }
    for (const name of state.source.signalNames) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    }
    state.signal = state.source.signalNames.includes(preferredSignal)
      ? preferredSignal
      : state.source.signalNames.includes("Current_A")
        ? "Current_A"
        : state.source.signalNames[0];
    select.value = state.signal;
    select.disabled = false;
  }

  function parseManualRegions() {
    const text = byId("manual-regions").value.trim();
    if (!text) return [];
    return text.split(/\r?\n/).filter(Boolean).map((line, index) => {
      const parts = line.split(",").map(part => part.trim());
      if (parts.length !== 2) {
        throw new Error("Dark region line " + (index + 1) + " must be start,end.");
      }
      return { start_s: Number(parts[0]), end_s: Number(parts[1]) };
    });
  }

  function preparationConfig() {
    const scale = rawDisplayUnit().scale || 1;
    return {
      dark_correction_mode: byId("dark-mode").value,
      constant_baseline: Number(byId("constant-baseline").value) / scale,
      manual_dark_regions: byId("dark-mode").value==="manual_regions" ? parseManualRegions() : [],
      manual_region_fit: byId("manual-fit").value,
      rolling_quantile: Number(byId("rolling-quantile").value) / 100,
      rolling_window_s: Number(byId("rolling-window").value),
      rolling_trend: byId("rolling-trend").value,
      response_direction: byId("response-direction").value,
      value_gate_enabled: byId("gate-enabled").checked,
      value_gate_min: Number(byId("gate-min").value) / scale,
      value_gate_max: Number(byId("gate-max").value) / scale,
      apply_baseline: byId("apply-baseline").checked,
      invert_signal: byId("invert-signal").checked,
    };
  }

  function syncPreparationControls() {
    const mode = byId("dark-mode").value;
    document.querySelectorAll(".mode-block").forEach(node => {
      node.hidden = node.dataset.mode !== mode;
    });
    if(mode!=="manual_regions" && prepPlotController.regionDrawMode) prepPlotController.setRegionDrawMode(false);
    byId("apply-baseline").disabled = mode === "none";
    if (mode === "none") byId("apply-baseline").checked = false;
    byId("gate-fields").hidden = !byId("gate-enabled").checked;
  }

  function renderPreparedSummary() {
    const node = byId("prepared-summary");
    if (!state.prepared) {
      node.className = "summary empty";
      node.textContent = "Preparation preview unavailable.";
      return;
    }
    const meta = state.prepared.metadata;
    node.className = "summary";
    node.innerHTML =
      "<dl>" +
      "<dt>Mode</dt><dd>" + escapeHtml(meta.mode) + "</dd>" +
      "<dt>Subtract B(t)</dt><dd>" + (meta.apply_baseline ? "Yes" : "No") + "</dd>" +
      "<dt>Invert</dt><dd>" + (meta.invert_signal ? "Yes" : "No") + "</dd>" +
      (meta.candidate_count == null
        ? ""
        : "<dt>Baseline anchors/bins</dt><dd>" + meta.candidate_count + "</dd>") +
      (state.prepared.warnings.length
        ? "<dt>Warnings</dt><dd>" + state.prepared.warnings.length + "</dd>"
        : "") +
      "</dl>";
  }

  function legendEnabled(id) {
    const node = byId(id);
    return !node || node.getAttribute("aria-pressed") !== "false";
  }

  function toggleLegend(id, render) {
    const node = byId(id);
    const next = node.getAttribute("aria-pressed") === "false";
    node.setAttribute("aria-pressed", next ? "true" : "false");
    node.classList.toggle("off", !next);
    render();
  }

  function preparationRegions() {
    try {
      return parseManualRegions().map(region => ({
        start_s: region.start_s,
        end_s: region.end_s,
        color: "rgba(245,158,11,.16)",
      }));
    } catch (_) {
      return [];
    }
  }

  function syncAxisFields(prefix, view) {
    if (!view) return;
    for (const [suffix, key] of [["x-min","xMin"],["x-max","xMax"],["y-min","yMin"],["y-max","yMax"]]) {
      const node = byId(prefix + "-" + suffix);
      if (node && document.activeElement !== node) node.value = Number(view[key]).toPrecision(8);
    }
  }

  function renderTrace() {
    const canvas = byId("trace-canvas");
    const empty = byId("trace-empty");
    if (!state.source || !state.signal) {
      empty.classList.remove("hidden");
      api.plotting.clearCanvas(canvas);
      return;
    }
    empty.classList.add("hidden");
    const display = rawDisplayUnit();
    const series = [];
    if (legendEnabled("legend-raw")) {
      series.push({ label: "Raw", values: state.source.signals[state.signal], color: "#275fe6", scale: display.scale });
    }
    const baselineAvailable = Boolean(state.prepared && state.prepared.baseline);
    byId("legend-baseline").hidden = !baselineAvailable;
    if (baselineAvailable && legendEnabled("legend-baseline")) {
      series.push({ label: "Baseline B(t)", values: state.prepared.baseline, color: "#d97706", dash: [6, 4], scale: display.scale });
    }
    if (state.prepared && legendEnabled("legend-prepared")) {
      series.push({ label: "Prepared", values: state.prepared.values, color: "#168a62", scale: display.scale });
    }
    if (prepPlotController) {
      prepPlotController.setData(state.source.timeS, series, {
        yLabel: display.axisLabel,
        regions: byId("dark-mode").value === "manual_regions" ? preparationRegions() : [],
      });
      syncAxisFields("prep", prepPlotController.resolvedView());
    } else {
      api.plotting.drawTraces(canvas, state.source.timeS, series, { yLabel: display.axisLabel });
    }
  }

  let coverage = null, selectedGap = null, gapPosition = -1;
  let previousTraceView = null, preview = null, rawGap = null;
  const inspect=api.inspection;

  function gapNavigation(open) {
    const n=coverage?.missing.length||0;
    byId("gap-nav").hidden=!open && !n;
    byId("gap-detail").hidden = !open;
    byId("inspect-readout").hidden = !open;
    byId("gap-prev").hidden = byId("gap-next").hidden = !open || !n;
    byId("inspect-gaps").setAttribute("aria-pressed", String(open));
    byId("inspect-gaps").textContent = open ? "Close inspection" : "Locate missing ("+n+")";
    byId("registration-hint").hidden = open;
  }

  function closeInspection() {
    if (!selectedGap) return;
    selectedGap=null;
    workbench?.inspect(null);
    gapPosition=-1;
    gapNavigation(false);
    renderRegistrationTrace();
    registrationPlotController.setView(previousTraceView);
    previousTraceView=null;
    rawMapController.draw();
    countMapController.draw();
  }

  function showInspection(selection,message) {
    if(!selectedGap) previousTraceView=registrationPlotController.view;
    selectedGap=selection;
    byId("gap-detail").textContent=message;
    gapNavigation(true);
    workbench.inspect(selection,coverage?.missing.length||0);
    if(selection.row!=null) registrationTools.selectRow(selection.row);
    renderRegistrationTrace();
    const {start,end,before,after}=selection;
    const width=end-start;
    const xMin=Math.min(start-width,(before??start)-0.25*width);
    const xMax=Math.max(end+width,(after??end)+0.25*width);
    registrationPlotController.setView(api.plotting.fitVisibleY(
      state.prepared.time_s,registrationPlotController.series,xMin,xMax));
    rawMapController.draw();
    countMapController.draw();
  }

  function inspectGap(pos) {
    if (!coverage?.missing.length || reconstructionQueued) return;
    const gaps=coverage.missing;
    const index=gaps[(pos+gaps.length)%gaps.length];
    const m=state.reconstruction;
    inspectCell(Math.floor(index/m.cols),index%m.cols);
  }

  function inspectCell(row,col) {
    const m=state.reconstruction;
    if (!m || !coverage || reconstructionQueued) return;
    closeMap();
    const cell=inspect.pixel(coverage,m,state.prepared.values,row,col);
    // At a measured pixel this is the insertion point between adjacent gaps.
    gapPosition=api.math.lowerBound(coverage.missing,cell.index);
    const unit=rawDisplayUnit();
    let message=inspect.describe(cell,unit);
    if (m.timing.step_offsets_s) {
      const acquired=api.coverage.acquiredColumn(state.reconstructionParams,row,col);
      const shift=m.timing.step_offsets_s[row*m.cols+acquired];
      message+=" · Local shift "+(shift>0?"+":"")+inspect.formatMs(shift);
    }
    if(cell.count) message+=" · "+state.reconstructionParams.aggregation+" → "+api.displayUnits.formatDisplayValue(cell.value,unit);
    if(cell.count && state.processed && !Number.isFinite(state.processed.values[cell.index])) message+=" · Invalid after processing";
    // A locate action can target a pixel outside a previously zoomed crop.
    const view=countMapController.resolvedView();
    const y=state.flipY ? m.rows-1-row : row;
    if(view && (col+0.5<view.xMin || col+0.5>view.xMax || y+0.5<view.yMin || y+0.5>view.yMax)) {
      const w=view.xMax-view.xMin,h=view.yMax-view.yMin;
      countMapController.setView({xMin:col+0.5-w/2,xMax:col+0.5+w/2,yMin:y+0.5-h/2,yMax:y+0.5+h/2});
    }
    showInspection(cell,message);
  }

  function locateMissing() {
    if(state.activeStage!==3) activateStage(3);
    inspectGap(0);
  }

  function locatePause() {
    if(!rawGap?.duration || reconstructionQueued)return;
    if(state.activeStage!==3) activateStage(3);
    gapPosition=0;
    showInspection(rawGap,"Longest interval between source readings · "+
      inspect.formatTime(rawGap.start)+" to "+inspect.formatTime(rawGap.end)+" · "+
      inspect.formatMs(rawGap.duration)+". Includes idle and return time. Use Missing pixels for empty windows.");
  }

  function compareCoverage() {
    const panel=byId(isLine()?"line-advisor":"step-advisor");
    panel.closest(".controls-group").open=true;
    panel.open=true;
    requestAnimationFrame(()=>panel.scrollIntoView({block:"nearest"}));
  }

  function refreshCoverage() {
    closeInspection();
    const m=state.reconstruction;
    byId("open-inspector").disabled=!m;
    if (m?.method!==coverage?.method) setControl("gap-preview","0");
    coverage=m ? api.coverage.analyze(state.prepared.time_s,state.reconstructionParams,m) : null;
    preview=null;
    rawGap=m ? inspect.longestInterval(state.source.timeS) : null;
    const n=coverage?.missing.length||0;
    inspect.panel(byId("quality"),m && inspect.summarize(m),rawGap,
      m && (m.timing.bin_s??m.timing.window_width_s),false,locateMissing,locatePause,
      {label:isLine()?"Columns":"Windows",run:compareCoverage});
    byId("gap-tools").hidden=!n;
    byId("gap-widen").hidden=!coverage?.recoverable;
    byId("gap-row").hidden=!coverage?.fullRows.length;
    gapNavigation(false);
    if (!n) {
      setControl("gap-preview","0");
      if (m) setStatus("reconstruction-status","All "+m.values.length+" pixels have readings.","ok");
      return;
    }
    const {fullRows,partialRows,outsideRows,recoverable}=coverage;
    const parts=[n+(n===1?" empty bin":" empty bins")];
    if (partialRows) parts.push(partialRows+(partialRows===1?" partial line":" partial lines"));
    parts.push(fullRows.length+(fullRows.length===1?" full line missing":" full lines missing"));
    if (outsideRows) parts.push(outsideRows+" outside trace");
    if (recoverable) {
      parts.push(recoverable+" recoverable with full windows");
      byId("gap-widen").textContent="Full step windows (+"+recoverable+")";
    }
    setStatus("reconstruction-status",parts.join(" · "),fullRows.length ? "error" : "warn");
  }


  function bindCoverage() {
    for (const id of ["line-zoom","line-worst","registration-autoscale","registration-reset-x","registration-apply-axes"]) {
      byId(id).addEventListener("click",closeInspection,true);
    }
    byId("line-index").addEventListener("input",closeInspection,true);
    byId("inspect-gaps").addEventListener("click",()=>selectedGap ? closeInspection() : inspectGap(0));
    byId("gap-next").addEventListener("click",()=>inspectGap(gapPosition+(selectedGap?.count===0 ? 1 : 0)));
    byId("gap-prev").addEventListener("click",()=>inspectGap(gapPosition-1));
    byId("gap-row").addEventListener("click",()=>{
      if (!coverage?.fullRows.length) return;
      const r=coverage.fullRows.find(row=>row>(selectedGap?.row??-1))??coverage.fullRows[0];
      inspectGap(api.math.lowerBound(coverage.missing,r*state.reconstruction.cols));
    });
    byId("gap-preview").addEventListener("change",()=>{
      preview=null;
      renderReconstruction();
    });
    byId("gap-widen").addEventListener("click",()=>{
      if (!coverage?.recoverable || isLine() || reconstructionQueued) return;
      setControl("window-mode","fraction");
      setControl("window-fraction",1);
      renderRegistrationRecommendation(null);
      scheduleReconstruction(0);
    });
  }


  function registrationMarkers() {
    return [
      { id: "row-a", legend: "legend-row-a", label: "YA", value: Number(byId("row-a").value), color: "#2563eb" },
      { id: "row-b", legend: "legend-row-b", label: "YB", value: Number(byId("row-b").value), color: "#7c3aed" },
      { id: "point-a", legend: "legend-point-a", label: "XA", value: Number(byId("point-a").value), color: "#059669" },
      { id: "point-b", legend: "legend-point-b", label: "XB", value: Number(byId("point-b").value), color: "#dc2626" },
    ].filter(marker => legendEnabled(marker.legend));
  }

  function renderRegistrationTrace() {
    const canvas = byId("registration-trace-canvas");
    const empty = byId("registration-trace-empty");
    if (!canvas) return;
    if (!state.prepared || !state.signal) {
      empty.classList.remove("hidden");
      api.plotting.clearCanvas(canvas);
      return;
    }
    empty.classList.add("hidden");
    const display = rawDisplayUnit();
    const series = [{label:"Prepared",values:state.prepared.values,color:"#168a62",scale:display.scale,
      samples:Boolean(selectedGap),gap:selectedGap?.count ? null : selectedGap,selected:selectedGap}];
    if(selectedGap) {
      // Draw the corresponding raw trace too if preparation changed the signal.
      const raw=state.source.signals[state.signal];
      const changed=state.prepared.metadata.apply_baseline || state.prepared.metadata.invert_signal;
      if(changed) series.unshift({label:"Raw",values:raw,color:"#275fe6",scale:display.scale,
        samples:true,selected:selectedGap,dotColor:"#275fe6",gap:selectedGap.count ? null : selectedGap});
      byId("gap-detail").title="Highlighted source samples · population standard deviation of prepared values";
      byId("gap-detail").dataset.series=changed?"Raw blue · prepared green · selected red":"";
    }
    const overlay = selectedGap ? {
      regions: [{start_s:selectedGap.start,end_s:selectedGap.end,color:"rgba(224,101,12,.24)"}],
      markers: []
    } : isLine() ? lines.traceConfig() : {markers:registrationMarkers()};
    if (registrationPlotController) {
      registrationPlotController.setData(state.prepared.time_s, series, {
        yLabel: display.axisLabel,
        ...overlay,
      });
      syncAxisFields("registration", registrationPlotController.resolvedView());
    } else {
      api.plotting.drawTraces(canvas, state.prepared.time_s, series, {
        yLabel: display.axisLabel,
        ...overlay,
      });
    }
  }

  function applyAxisFields(prefix, controller) {
    if (!controller) return;
    try {
      controller.setView({
        xMin: Number(byId(prefix + "-x-min").value),
        xMax: Number(byId(prefix + "-x-max").value),
        yMin: Number(byId(prefix + "-y-min").value),
        yMax: Number(byId(prefix + "-y-max").value),
      });
      byId(prefix+"-apply-axes").closest("details").open=false;
    } catch (error) {
      const statusId = prefix === "prep" ? "status" : "reconstruction-status";
      setStatus(statusId, error.message || String(error), "error");
    }
  }

  function invalidateReconstruction() {
    if (reconstructionTimer != null) clearTimeout(reconstructionTimer);
    reconstructionQueued = false;
    state.reconstruction = null;
    state.reconstructionParams = null;
    state.processed = null;
    lines.render();
    refreshStepTracking();
    refreshCoverage();
    state.histogram = null;
    state.colorLimits = null;
    byId("save-project-button").disabled = true;
    byId("reconstruction-summary").className = "summary empty";
    byId("reconstruction-summary").textContent = "No reconstruction yet.";
    byId("analysis-summary").className = "summary empty";
    byId("analysis-summary").textContent = "No processed map.";
    renderReconstruction();
    renderAnalysis();
    updateStageAvailability();
  }

  function recomputePreparation() {
    renderRegistrationRecommendation(null);
    syncPreparationControls();
    invalidateReconstruction();
    if (!state.source || !state.signal) {
      state.prepared = null;
      byId("recommend-registration-button").disabled = true;
      renderRegistrationRecommendation(null);
      renderPreparedSummary();
      renderTrace();
      updateStageAvailability();
      return;
    }
    try {
      state.prepared = api.preparation.prepareSignal(
        state.source,
        state.signal,
        preparationConfig(),
      );
      byId("recommend-registration-button").disabled = false;
      renderPreparedSummary();
      renderTrace();
      renderRegistrationTrace();
      if (state.activeStage >= 3) scheduleReconstruction(0);
      if(prepPlotController.view) prepPlotController.fitY();
      prepNote();
      const warnings=state.prepared.warnings;
      setStatus("status", warnings.join(" ") || "Preparation preview updated.",warnings.length?"warn":"ok");
    } catch (error) {
      state.prepared = null;
      byId("recommend-registration-button").disabled = true;
      renderRegistrationRecommendation(null);
      renderPreparedSummary();
      renderTrace();
      const needsRegion=byId("dark-mode").value==="manual_regions" && !byId("manual-regions").value.trim();
      const reason=needsRegion ? "Draw a dark region or enter a start and end time to continue." : error.message || String(error);
      prepNote(reason);
      setStatus("status",reason,"error");
    }
    updateStageAvailability();
  }

  function renderRegistrationRecommendation(result) {
    const node = byId("registration-recommendation");
    if (!result) {
      node.hidden = true;
      node.className = "recommendation-note";
      node.textContent = "";
      return;
    }
    node.hidden = false;
    node.className = "recommendation-note recommendation-" + result.confidence_label;
    node.innerHTML =
      "<strong>" + result.confidence_label.toUpperCase() + " confidence</strong> · " +
      "Y period " + result.row_period_s.toPrecision(6) + " s · " +
      "X period " + result.point_period_s.toPrecision(6) + " s · " +
      "First center at " + result.point_a_s.toPrecision(6) + " s." +
      (result.confidence_label === "low" ? " Check early, middle and late rows. Try Refine windows if the timing drifts." : "");
  }

  function recommendRegistration() {
    if (!state.prepared || !state.signal) {
      setStatus("reconstruction-status", "Prepare a signal before recommending registration.", "error");
      return;
    }
    try {
      if (isLine()) {
        lines.recommend();
        return;
      }
      const current = summaryParams();
      const recommendation = api.registrationRecommendation.recommend(
        state.prepared.time_s, state.prepared.values, current,
        { windowMode:current.window_mode, windowFraction:current.window_fraction, windowDuration:current.window_duration_s },
      );
      // Validate before replacing any manual timing. Preserve full anchor
      // precision, including a phase very close to the next integer.
      delete current.step_offsets_s;
      api.reconstruction.solvePhaseWindowTiming({...current,...recommendation});
      state.stepOffsets = null;
      setControl("row-a", recommendation.row_a_s);
      setControl("row-b", recommendation.row_b_s);
      setControl("rows-apart", recommendation.rows_apart);
      setControl("row-offset", recommendation.row_offset);
      setControl("y-phase", recommendation.y_phase_fraction);
      setControl("point-a", recommendation.point_a_s);
      setControl("point-b", recommendation.point_b_s);
      setControl("points-apart", recommendation.points_apart);
      setControl("x-period-offset", recommendation.x_period_offset);
      setControl("x-phase", recommendation.x_phase_fraction);
      renderRegistrationRecommendation(recommendation);
      renderRegistrationTrace();
      scheduleReconstruction(0);
      setStatus(
        "reconstruction-status",
        "Recommended registration applied · " + recommendation.confidence_label + " confidence.",
        recommendation.confidence_label === "low" ? null : "ok",
      );
    } catch (error) {
      renderRegistrationRecommendation(null);
      setStatus("reconstruction-status", error.message || String(error), "error");
    }
  }

  function refreshStepTracking() {
    const offsets = state.stepOffsets;
    const available = !isLine() && !!state.reconstruction && !reconstructionQueued;
    const button = byId("step-refine");
    button.disabled = !available && (!offsets || isLine());
    button.textContent = offsets ? "Reset shifts" : "Refine windows";
    button.title = offsets ? "Remove all local shifts and use the fixed sampling windows." :
      "Adjust centers within each row by up to 40% of a point period. Inspect the readings after refinement.";
    byId("step-export").disabled = !available;
    const note = byId("step-local-note");
    note.hidden = !offsets;
    if (!offsets) return;
    let shifted = 0, max = 0;
    for (const v of offsets) {
      if (v !== 0) shifted++;
      max = Math.max(max, Math.abs(v));
    }
    note.textContent = shifted.toLocaleString()+" windows shifted by up to "+inspect.formatMs(max)+
      ". Estimated from the trace. Save as v5 or reset shifts for older versions.";
  }

  function toggleStepTracking() {
    if (isLine() || reconstructionQueued || !state.prepared) return;
    try {
      if (state.stepOffsets) {
        state.stepOffsets = null;
      } else {
        const params = summaryParams();
        const offsets = api.stepTracking.refine(state.prepared.time_s, state.prepared.values, params);
        api.reconstruction.solvePhaseWindowTiming({...params,step_offsets_s:offsets});
        state.stepOffsets = offsets;
      }
      renderRegistrationRecommendation(null);
      registrationTools.checkpoint();
      scheduleReconstruction(0);
    } catch (error) {
      setStatus("reconstruction-status", error.message || String(error), "error");
    }
  }

  function syncReconstructionControls() {
    lines.sync();
    const fixed = byId("window-mode").value === "fixed_duration";
    const fractionField = byId("window-fraction").closest(".field");
    const durationField = byId("window-duration").closest(".field");
    fractionField.hidden = fixed;
    durationField.hidden = !fixed;
    byId("window-fraction").disabled = fixed;
    byId("window-duration").disabled = !fixed;
  }

  function baseReconstructionParams() {
    return {
      rows: Number(byId("map-rows").value),
      cols: Number(byId("map-cols").value),
      row_a_s: Number(byId("row-a").value),
      row_b_s: Number(byId("row-b").value),
      rows_apart: Number(byId("rows-apart").value),
      row_offset: Number(byId("row-offset").value),
      point_a_s: Number(byId("point-a").value),
      point_b_s: Number(byId("point-b").value),
      points_apart: Number(byId("points-apart").value),
      scan_pattern: byId("scan-pattern").value,
      first_row_ltr: byId("first-row-direction").value === "ltr",
    };
  }

  function scheduleReconstruction(delayMs) {
    if (!state.prepared || !state.signal) return;
    if(workbench?.dirty())workbench.discard();
    if (reconstructionTimer != null) clearTimeout(reconstructionTimer);
    reconstructionQueued = true;
    byId("open-inspector").disabled=true;
    byId("step-refine").disabled=byId("step-export").disabled=true;
    for (const id of ["save-project-button","export-raw-button","line-export","counts-export"]) byId(id).disabled = true;
    byId("continue-analysis").disabled = document.querySelector('.stage-button[data-stage="4"]').disabled = true;
    setStatus("reconstruction-status", "Updating reconstruction…");
    const delay = Math.max(0, Number(delayMs == null ? 70 : delayMs));
    reconstructionTimer = setTimeout(() => {
      reconstructionTimer = null;
      if (!reconstructionQueued) return;
      reconstructionQueued = false;
      reconstruct();
    }, delay);
  }

  function reconstruct() {
    if (!state.prepared || !state.signal) return;
    syncReconstructionControls();
    const data = { timeS: state.prepared.time_s, signals: {} };
    data.signals[state.signal] = state.prepared.values;

    try {
      const params = isLine() ? lines.params() : api.reconstruction.normalizePhaseWindowParams(summaryParams());
      const run = isLine() ? api.continuous.reconstruct : api.reconstruction.reconstructPhaseWindow;
      state.reconstructionParams = params;
      state.reconstruction = run(data, state.signal, params);
      byId("save-project-button").disabled = !state.rawBytes;
      let minCount=Infinity, maxCount=0;
      for (const count of state.reconstruction.sample_counts) {
        minCount=Math.min(minCount,count);
        maxCount=Math.max(maxCount,count);
      }
      let finitePixels = 0;
      for (const value of state.reconstruction.values) if (Number.isFinite(value)) finitePixels++;
      const summary = byId("reconstruction-summary");
      summary.className = "summary";
      summary.innerHTML =
        "<dl>" +
        "<dt>Map</dt><dd>" + state.reconstruction.rows + " × " + state.reconstruction.cols + "</dd>" +
        "<dt>Finite</dt><dd>" + finitePixels + " / " + state.reconstruction.values.length + "</dd>" +
        "<dt>Samples / px</dt><dd>" + minCount + " – " + maxCount + "</dd>" +
        "</dl>";
    } catch (error) {
      state.reconstruction = null;
      state.reconstructionParams = null;
      byId("save-project-button").disabled = true;
      const summary = byId("reconstruction-summary");
      summary.className = "summary empty";
      summary.textContent = "Reconstruction unavailable.";
      setStatus("reconstruction-status", error.message || String(error), "error");
    }
    lines.render();
    refreshStepTracking();
    refreshCoverage();
    registrationTools?.refresh();
    renderRegistrationTrace();
    renderReconstruction();
    recomputeAnalysis();
    updateStageAvailability();
  }

  function syncMapViewButtons() {
    const smooth = state.mapViewMode === "smooth";
    [
      ["reconstruction-view-pixel", !smooth],
      ["reconstruction-view-smooth", smooth],
      ["analysis-view-pixel", !smooth],
      ["analysis-view-smooth", smooth],
    ].forEach(([id, active]) => {
      const node = byId(id);
      if (!node) return;
      node.classList.toggle("active", active);
      node.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function setMapViewMode(mode) {
    state.mapViewMode = mode === "smooth" ? "smooth" : "pixel";
    syncMapViewButtons();
    renderReconstruction();
    renderAnalysis();
  }

  function renderReconstruction() {
    const mapEmpty=byId("map-empty");
    const countEmpty=byId("count-empty");
    const m=state.reconstruction;
    const trial=workbench?.trial;
    byId("count-map-title").textContent="Samples / pixel";
    byId("count-canvas").setAttribute("aria-label","Sample counts. Enter to inspect, arrow keys to select adjacent pixels.");
    countEmpty.textContent="No sample counts yet.";
    const hint=byId("map-hint"), title=byId("raw-map-title");
    const limit=Number(byId("gap-preview").value);
    const estimating=Boolean(m && coverage?.missing.length && limit);
    title.classList.toggle("estimated",estimating);
    hint.classList.toggle("estimated",estimating);
    hint.textContent="Wheel zoom · drag pan · double-click reset";
    if(!m){
      title.textContent="Reconstructed values";
      mapEmpty.textContent="No map yet.";
      mapEmpty.classList.remove("hidden");
      countEmpty.classList.remove("hidden");
      rawMapController.clear();
      countMapController.clear();
      return;
    }
    countEmpty.classList.add("hidden");
    const display=rawDisplayUnit();
    if(trial) {
      const suffix=display.unit?" · "+display.unit:"";
      title.textContent="Original"+suffix;
      title.classList.remove("estimated");
      byId("count-map-title").textContent="Timing preview"+suffix;
      byId("count-canvas").setAttribute("aria-label","Timing preview. Arrow keys select adjacent pixels.");
      const options=valueMapOptions(display,trial.levels);
      for (const [controller,map,empty] of [[rawMapController,m,mapEmpty],[countMapController,trial.map,countEmpty]]) {
        const valid=map.values.some(Number.isFinite);
        empty.classList.toggle("hidden",valid);
        if(!valid)empty.textContent="No samples in these windows.";
        controller.setData(map.values,map.rows,map.cols,options);
      }
      return;
    }
    if (!preview) preview=api.coverage.preview(m,limit);
    title.textContent=(estimating ? "Preview · "+preview.estimated+" interpolated" : "Reconstructed values")+
      (display.unit?" · "+display.unit:"");
    if (estimating) hint.textContent="Display only · analysis and exports use measured values";
    else hint.textContent="Hover for values · click any pixel to trace its samples";
    if (coverage?.missing.length===m.values.length) {
      mapEmpty.textContent=coverage.outside===m.values.length ?
        "All windows fall outside the trace. Check the scan start and period." :
        "No readings in these windows. Inspect gaps or adjust the timing.";
      mapEmpty.classList.remove("hidden");
      rawMapController.clear();
    } else {
      mapEmpty.classList.add("hidden");
      if (!rawMapController.values) countMapController.reset(false);
      rawMapController.setData(preview.values,m.rows,m.cols,valueMapOptions(display));
    }
    countMapController.setData(
      state.reconstruction.sample_counts,
      state.reconstruction.rows,
      state.reconstruction.cols,
      {counts:true,flipY:state.flipY,scale:1,unit:"samples",...mapAxes()},
    );
  }

  function syncAnalysisControls() {
    byId("map-baseline-value-field").hidden = byId("map-baseline").value !== "manual";
    byId("map-baseline-percentile-field").hidden = byId("map-baseline").value !== "percentile";
    byId("custom-expression-field").hidden = byId("map-transform").value !== "custom";
    byId("normalization-reference-field").hidden = byId("map-normalization").value !== "reference";
    byId("color-percentiles").hidden = byId("color-range-mode").value !== "percentile";
    byId("color-manual").hidden = byId("color-range-mode").value !== "manual";
    byId("hist-range-manual").hidden = byId("hist-range-mode").value !== "manual";
    byId("hist-count-field").hidden = byId("hist-bin-mode").value !== "count";
    byId("hist-width-field").hidden = byId("hist-bin-mode").value !== "width";
    updateDisplayUnitLabels();
  }

  function optionalNumber(id) {
    const text = byId(id).value.trim();
    return text === "" ? null : Number(text);
  }

  function analysisConfig() {
    const baselineMode = byId("map-baseline").value;
    const normalization = byId("map-normalization").value;
    const colorRangeMode = byId("color-range-mode").value;
    const shape = processingShapeFromControls();
    const rawScale = rawDisplayUnit().scale || 1;
    const referenceScale = normalizationReferenceScale(shape) || 1;
    const displayScale = processingDisplayScale(shape) || 1;
    const baselineValue = baselineMode === "manual" ? optionalNumber("map-baseline-value") : null;
    const referenceValue = normalization === "reference" ? optionalNumber("normalization-reference") : null;
    const colorMin = colorRangeMode === "manual" ? optionalNumber("color-min") : null;
    const colorMax = colorRangeMode === "manual" ? optionalNumber("color-max") : null;
    return {
      baseline_mode: baselineMode,
      baseline_value: baselineValue == null ? null : baselineValue / rawScale,
      baseline_percentile: Number(byId("map-baseline-percentile").value),
      transform: shape.transform,
      custom_expression: byId("custom-expression").value,
      normalization,
      normalization_reference: referenceValue == null ? null : referenceValue / referenceScale,
      value_scale: shape.value_scale,
      color_range_mode: colorRangeMode,
      color_min: colorMin == null ? null : colorMin / displayScale,
      color_max: colorMax == null ? null : colorMax / displayScale,
      percentile_low: Number(byId("color-low").value),
      percentile_high: Number(byId("color-high").value),
    };
  }

  function histogramConfig() {
    const displayScale = processingDisplayScale(processingShapeFromControls()) || 1;
    const rangeMode = byId("hist-range-mode").value;
    const minimum = rangeMode === "manual" ? optionalNumber("hist-min") : null;
    const maximum = rangeMode === "manual" ? optionalNumber("hist-max") : null;
    return {
      range_mode: rangeMode,
      minimum: minimum == null ? null : minimum / displayScale,
      maximum: maximum == null ? null : maximum / displayScale,
      bin_mode: byId("hist-bin-mode").value,
      bin_count: Number(byId("hist-count").value),
      bin_width: Number(byId("hist-width").value) / displayScale,
    };
  }

  function recomputeAnalysis() {
    syncAnalysisControls();
    state.processed = null;
    state.histogram = null;
    state.colorLimits = null;
    const mapEmpty = byId("processed-map-empty");
    const histogramEmpty = byId("histogram-empty");
    byId("log-recovery").hidden=true;
    byId("analysis-quality").hidden=true;
    if (!state.reconstruction) {
      mapEmpty.textContent = "Reconstruct a map in Step 3 first.";
      histogramEmpty.textContent = "No values to distribute yet.";
      renderAnalysis();
      updateStageAvailability();
      return;
    }
    try {
      const config = analysisConfig();
      state.processed = api.processing.processMap(
        state.reconstruction.values,
        config,
        state.signal,
      );
      const { values, warnings } = state.processed;
      let finite = 0;
      for (const value of values) if (Number.isFinite(value)) finite += 1;
      const quality=inspect.summarize(state.reconstruction,state.processed);
      inspect.panel(byId("analysis-quality"),quality,rawGap,null,true,locateMissing,locatePause);
      const issues = [];
      const excluded=state.processed.log_excluded||0;
      if(excluded) {
        byId("log-recovery").hidden=false;
        byId("log-explanation").textContent=(excluded===quality.measured ? "All " : "")+
          excluded.toLocaleString("en-US")+(excluded===1?" measured pixel is":" measured pixels are")+
          " non-positive after processing. Log10 requires positive values.";
        byId("recover-absolute").hidden=config.transform==="absolute";
        byId("recover-absolute").title="Replace the current transform with |x|. Zero will still be excluded.";
      }
      if (finite) {
        try {
          state.colorLimits = api.processing.colorLimits(values, config);
        } catch (error) {
          state.colorLimits = api.processing.colorLimits(values, { color_range_mode: "auto" });
          issues.push(error.message + " Showing automatic limits.");
        }
        // An invalid distribution range or bin width cannot invalidate the map.
        try {
          state.histogram = api.processing.histogram(values, histogramConfig());
          if (state.histogram.shown_count === 0) {
            histogramEmpty.textContent = "No values in this range. Set the distribution range to Auto.";
            issues.push(histogramEmpty.textContent);
          }
        } catch (error) {
          histogramEmpty.textContent = error.message || String(error);
          issues.push(histogramEmpty.textContent);
        }
      } else {
        const hasRaw = state.reconstruction.values.some(Number.isFinite);
        const reason = warnings.join(" ") || "Processing left no finite values.";
        const hint = !hasRaw ? "Check scan timing and sample coverage in Step 3."
          : config.value_scale === "log10" ? "Try Linear scale. The raw map is available in Step 3."
          : "Check the transform. The raw map is available in Step 3.";
        mapEmpty.textContent = reason + " " + hint;
        histogramEmpty.textContent = "No finite processed values to distribute.";
        issues.push(reason);
      }
      const notices=[...new Set([...issues,...warnings])];
      if(quality.missing) notices.push(quality.missing+(quality.missing===1?" missing pixel.":" missing pixels.")+" Select Missing pixels to locate.");
      byId("analysis-summary").className = "summary";
      byId("analysis-summary").innerHTML =
        "<dl>" +
        "<dt>Finite</dt><dd>" + finite + " / " + state.processed.values.length + "</dd>" +
        "<dt>Baseline</dt><dd>" +
        (state.processed.baseline_used == null
          ? "None"
          : api.displayUnits.formatDisplayValue(state.processed.baseline_used, rawDisplayUnit())) +
        "</dd>" +
        "<dt>Warnings</dt><dd>" + notices.length + "</dd>" +
        "<dt>Label</dt><dd>" + escapeHtml(state.processed.value_label) + "</dd>" +
        "</dl>";
      const message = notices.join(" ");
      setStatus("analysis-status", message || "Processing updated.", issues.length ? "error" : message ? "warn" : "ok");
    } catch (error) {
      state.processed = null;
      state.histogram = null;
      state.colorLimits = null;
      byId("analysis-summary").className = "summary empty";
      byId("analysis-summary").textContent = "Processing failed.";
      byId("log-recovery").hidden=true;
      const reason = error.message || String(error);
      mapEmpty.textContent = reason + " The raw map is available in Step 3.";
      histogramEmpty.textContent = "Correct the processing settings to view the distribution.";
      setStatus("analysis-status", reason, "error");
    }
    renderAnalysis();
    updateStageAvailability();
  }

  function valueMapOptions(display, levels) {
    return {
      levels,
      flipY: state.flipY,
      palette: byId("map-palette").value,
      missingColor: byId("missing-color").value,
      inverted: byId("invert-palette").checked,
      scale: display.scale,
      unit: display.unit,
      smooth: state.mapViewMode === "smooth",
      ...mapAxes(),
    };
  }

  function renderAnalysis() {
    const histogramCanvas=byId("histogram-canvas");
    const mapEmpty=byId("processed-map-empty");
    const histogramEmpty=byId("histogram-empty");

    if(!state.processed||!state.reconstruction){
      mapEmpty.classList.remove("hidden");
      histogramEmpty.classList.remove("hidden");
      processedMapController.clear();
      api.plotting.clearCanvas(histogramCanvas);
      analysisTools?.render();
      return;
    }

    const display=currentDisplayUnit();
    byId("processed-map-title").textContent="Processed map"+(display.unit?" · "+display.unit:"");
    byId("histogram-title").textContent="Value distribution"+(display.unit?" · "+display.unit:"");

    if(state.processed.values.some(Number.isFinite)){
      mapEmpty.classList.add("hidden");
      processedMapController.setData(
        state.processed.values,
        state.reconstruction.rows,
        state.reconstruction.cols,
        valueMapOptions(display,state.colorLimits),
      );
    }else{
      mapEmpty.classList.remove("hidden");
      processedMapController.clear();
    }

    if(state.histogram && state.histogram.shown_count > 0){
      histogramEmpty.classList.add("hidden");
      api.plotting.drawHistogram(histogramCanvas,state.histogram,{
        scale:display.scale,
        unit:display.unit,
        palette:byId("map-palette").value,
        inverted:byId("invert-palette").checked,
      });
    }else{
      histogramEmpty.classList.remove("hidden");
      api.plotting.clearCanvas(histogramCanvas);
    }
    analysisTools?.render();
  }

  function setControl(id, value) {
    const node = byId(id);
    if (node.type === "checkbox") node.checked = Boolean(value);
    else node.value = value == null ? "" : String(value);
  }

  function restoreProjectControls(project) {
    const saved = project.state;
    const prep = saved.preparation;
    const proc = saved.processing;
    let params = saved.reconstructionParams;

    if (saved.method === "dual_offset") {
      params = api.reconstruction.convertLegacyToPhaseWindow(params).params;
    }

    state.rawBytes = project.rawBytes;
    state.originalFilename = saved.source.original_filename;
    registrationTools?.reset();
    prepPlotController.autoscale();
    state.source = project.csv;
    state.pendingImport = null;
    state.flipY = saved.flip_y;
    state.reconstruction = null;
    state.reconstructionParams = null;
    state.processed = null;
    state.histogram = null;
    state.colorLimits = null;
    populateSignals(saved.source.signal);

    const rawUnit = rawDisplayUnit();
    setControl("dark-mode", prep.dark_correction_mode);
    setControl("constant-baseline", prep.constant_baseline * rawUnit.scale);
    setControl(
      "manual-regions",
      prep.manual_dark_regions
        .map(region => region.start_s + "," + region.end_s)
        .join("\n"),
    );
    setControl("manual-fit", prep.manual_region_fit);
    setControl("rolling-quantile", prep.rolling_quantile * 100);
    setControl("rolling-window", prep.rolling_window_s);
    setControl("rolling-trend", prep.rolling_trend);
    setControl("response-direction", prep.response_direction);
    setControl("gate-enabled", prep.value_gate_enabled);
    setControl(
      "gate-min",
      prep.value_gate_enabled ? prep.value_gate_min * rawUnit.scale : 0,
    );
    setControl(
      "gate-max",
      prep.value_gate_enabled ? prep.value_gate_max * rawUnit.scale : 1,
    );
    setControl("apply-baseline", prep.apply_baseline);
    setControl("invert-signal", prep.invert_signal);

    setControl("map-rows", params.rows);
    setControl("map-cols", params.cols);
    setControl("scan-pattern", params.scan_pattern);
    setControl("first-row-direction", params.first_row_ltr ? "ltr" : "rtl");
    setControl("reconstruction-method", saved.method === "continuous_line" ? saved.method : "dual_offset_phase_window");
    lines.reset(isLine() ? params : null);
    state.stepOffsets = params.step_offsets_s || null;
    if (!isLine()) {
      setControl("row-a", params.row_a_s);
      setControl("row-b", params.row_b_s);
      setControl("rows-apart", params.rows_apart);
      setControl("row-offset", params.row_offset);
      setControl("point-a", params.point_a_s);
      setControl("point-b", params.point_b_s);
      setControl("points-apart", params.points_apart);
      setControl("y-phase", params.y_phase_fraction);
      setControl("x-period-offset", params.x_period_offset);
      setControl("x-phase", params.x_phase_fraction);
      setControl("window-mode", params.window_mode);
      setControl("window-fraction", params.window_fraction);
      setControl(
        "window-duration",
        params.window_duration_s == null ? 0.1 : params.window_duration_s,
      );
      setControl("phase-aggregation", params.aggregation);
    }
    closeInspection();
    registrationPlotController.autoscale();

    setControl("map-baseline", proc.baseline_mode);
    setControl("map-baseline-percentile", proc.baseline_percentile);
    setControl("map-transform", proc.transform);
    setControl("custom-expression", proc.custom_expression);
    setControl("map-normalization", proc.normalization);
    setControl("value-scale", proc.value_scale);
    setControl("flip-y", state.flipY);
    setControl("color-range-mode", proc.color_range_mode);
    setControl("color-low", proc.percentile_low);
    setControl("color-high", proc.percentile_high);

    const referenceScale = normalizationReferenceScale(proc) || 1;
    const displayScale = processingDisplayScale(proc) || 1;
    setControl(
      "map-baseline-value",
      (proc.baseline_value == null ? 0 : proc.baseline_value) * rawUnit.scale,
    );
    setControl(
      "normalization-reference",
      (proc.normalization_reference == null ? 0 : proc.normalization_reference) * referenceScale,
    );
    setControl(
      "color-min",
      (proc.color_min == null ? 0 : proc.color_min) * displayScale,
    );
    setControl(
      "color-max",
      (proc.color_max == null ? 0 : proc.color_max) * displayScale,
    );

    syncPreparationControls();
    syncReconstructionControls();
    syncAnalysisControls();
    updateDisplayUnitLabels();
    renderSourceSummary();
    renderImportPreview({
      names: ["Elapsed_s", ...state.source.signalNames],
      preview: Array.from(
        { length: Math.min(12, state.source.sampleCount) },
        (_, index) => [
          state.source.timeS[index],
          ...state.source.signalNames.map(name => state.source.signals[name][index]),
        ],
      ),
    });
    byId("metadata-view").textContent = JSON.stringify(state.source.metadata, null, 2);

    recomputePreparation();
    if (state.prepared && params.rows > 0 && params.cols > 0) {
      reconstruct();
    } else if (state.prepared) {
      state.reconstructionParams = params;
      byId("save-project-button").disabled = !state.rawBytes;
      setStatus(
        "reconstruction-status",
        "Project opened with geometry unset. Set rows and columns to reconstruct.",
      );
      updateStageAvailability();
    }
    activateStage(3);
  }

  function renderImportPreview(model) {
    const node = byId("import-preview");
    if (!model) {
      node.className = "data-preview empty";
      node.textContent = "No data loaded.";
      return;
    }
    const names = model.names || [];
    const rows = model.preview || [];
    node.className = "data-preview";
    let html = "<table><thead><tr>" +
      names.map(name => "<th>" + escapeHtml(name) + "</th>").join("") +
      "</tr></thead><tbody>";
    html += rows.map(row => "<tr>" +
      row.map(cell => "<td>" + escapeHtml(cell) + "</td>").join("") +
      "</tr>").join("");
    html += "</tbody></table>";
    node.innerHTML = html;
  }

  function populateImportMapping(model) {
    const timeSelect = byId("import-time-column");
    const signalSelect = byId("import-signal-columns");
    timeSelect.replaceChildren();
    signalSelect.replaceChildren();
    model.columns.forEach(column => {
      const timeOption = document.createElement("option");
      timeOption.value = String(column.index);
      timeOption.textContent = column.name + (column.numeric ? (column.completeness < 1 ? " · " + Math.round(column.completeness * 100) + "% finite" : "") : " · non-numeric");
      timeOption.disabled = !column.numeric;
      timeSelect.appendChild(timeOption);

      const signalOption = document.createElement("option");
      signalOption.value = String(column.index);
      signalOption.textContent = column.name + (column.numeric ? (column.completeness < 1 ? " · " + Math.round(column.completeness * 100) + "% finite" : "") : " · non-numeric");
      signalOption.disabled = !column.numeric;
      signalSelect.appendChild(signalOption);
    });
    const likelyTime = model.columns.find(column => column.numeric && /(^|_)(time|elapsed)(_|$)/i.test(column.name))
      || model.columns.find(column => column.numeric);
    if (likelyTime) timeSelect.value = String(likelyTime.index);
    const likelySignal = model.columns.find(column =>
      column.numeric && (!likelyTime || column.index !== likelyTime.index)
    );
    if (likelySignal) {
      Array.from(signalSelect.options).forEach(option => {
        option.selected = Number(option.value) === likelySignal.index;
      });
    }
    byId("import-data-button").disabled = !likelySignal;
  }

  function commitLoadedSource(source, rawBytes, filename, preferredSignal) {
    lines.reset();
    state.stepOffsets = null;
    closeInspection();
    registrationPlotController.autoscale();
    registrationTools?.reset();
    prepPlotController.autoscale();
    state.source = source;
    state.rawBytes = rawBytes;
    state.originalFilename = filename;
    state.pendingImport = null;
    populateSignals(preferredSignal);
    renderSourceSummary();
    byId("metadata-view").textContent = JSON.stringify(state.source.metadata, null, 2);
    recomputePreparation();
    updateStageAvailability();
  }

  async function loadFile(file) {
    if (!file) return;
    setStatus("import-status", "Reading " + file.name + "…");
    try {
      const originalBytes = new Uint8Array(await file.arrayBuffer());
      const text = new TextDecoder("utf-8").decode(originalBytes);
      if (api.importing.looksLikeHappyMeasure(text)) {
        const source = api.csv.parseHappyMeasureCsv(text, file.name);
        commitLoadedSource(source, originalBytes, file.name);
        byId("generic-import-controls").hidden = true;
        renderImportPreview({
          names: ["Elapsed_s", ...source.signalNames],
          preview: Array.from({ length: Math.min(12, source.sampleCount) }, (_, index) => [
            source.timeS[index],
            ...source.signalNames.map(name => source.signals[name][index]),
          ]),
        });
        setStatus("import-status", "HappyMeasure single-v2 detected · " + source.sampleCount.toLocaleString() + " samples.", "ok");
      } else {
        const delimiter = byId("import-delimiter").value;
        const model = api.importing.inspectDelimited(text, file.name, delimiter);
        state.pendingImport = { model, originalBytes, filename: file.name };
        state.source = null;
        state.rawBytes = null;
        state.originalFilename = file.name;
        state.prepared = null;
        invalidateReconstruction();
        byId("generic-import-controls").hidden = false;
        populateImportMapping(model);
        renderImportPreview(model);
        renderSourceSummary();
        setStatus("import-status", "Generic table detected · map columns, then use selected data.", "ok");
      }
    } catch (error) {
      state.pendingImport = null;
      state.source = null;
      state.rawBytes = null;
      state.originalFilename = null;
      state.prepared = null;
      populateSignals();
      invalidateReconstruction();
      renderSourceSummary();
      renderImportPreview(null);
      byId("metadata-view").textContent = "{}";
      setStatus("import-status", error.message || String(error), "error");
    }
    updateStageAvailability();
  }

  function commitGenericImport() {
    if (!state.pendingImport) return;
    try {
      const signalColumns = Array.from(byId("import-signal-columns").selectedOptions).map(option => Number(option.value));
      const canonical = api.importing.canonicalizeDelimited(state.pendingImport.model, {
        timeMode: byId("import-time-mode").value,
        timeColumn: Number(byId("import-time-column").value),
        timeScale: Number(byId("import-time-scale").value),
        sampleIntervalS: Number(byId("import-sample-interval").value),
        signalColumns,
      });
      const canonicalBytes = new TextEncoder().encode(canonical.canonicalText);
      const source = api.csv.parseHappyMeasureCsv(canonical.canonicalText, state.pendingImport.filename);
      commitLoadedSource(source, canonicalBytes, state.pendingImport.filename);
      const dropped = canonical.metadata.dropped_row_count || 0;
      setStatus(
        "import-status",
        "Imported " + source.sampleCount.toLocaleString() + " samples" +
          (dropped ? " · dropped " + dropped.toLocaleString() + " incomplete rows" : "") + ".",
        dropped ? "warn" : "ok",
      );
    } catch (error) {
      setStatus("import-status", error.message || String(error), "error");
    }
  }

  async function loadProjectFile(file) {
    if (!file) return;
    setStatus("import-status", "Opening " + file.name + "…");
    try {
      const project = await api.project.loadProjectBytes(
        new Uint8Array(await file.arrayBuffer()),
      );
      restoreProjectControls(project);
      setStatus("import-status", "Project opened and SHA-256 verified.", "ok");
    } catch (error) {
      setStatus("import-status", error.message || String(error), "error");
    }
  }

  function sourceStem() {
    return String(state.originalFilename || "map").replace(/\.[^.]+$/, "");
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function downloadText(text, filename, type) {
    downloadBlob(new Blob([text], { type: type || "text/plain;charset=utf-8" }), filename);
  }

  function exportPrepared() {
    if (!state.prepared || !state.source || !state.signal) return;
    try {
      const text = api.exporting.preparedCsv(
        state.prepared,
        state.source.signals[state.signal],
      );
      downloadText(text, sourceStem() + "_prepared.csv", "text/csv;charset=utf-8");
      setStatus("status", "Prepared trace exported.", "ok");
    } catch (error) {
      setStatus("status", error.message || String(error), "error");
    }
  }

  function exportRawMap() {
    if (!state.reconstruction) return;
    try {
      const text = api.exporting.matrixCsv(
        state.reconstruction.values,
        state.reconstruction.rows,
        state.reconstruction.cols,
      );
      downloadText(text, sourceStem() + "_map_raw.csv", "text/csv;charset=utf-8");
      setStatus("reconstruction-status", "Raw reconstructed map exported.", "ok");
    } catch (error) {
      setStatus("reconstruction-status", error.message || String(error), "error");
    }
  }

  function exportProcessedMap() {
    if (!state.processed || !state.reconstruction || !state.prepared) return;
    try {
      const csv = api.exporting.matrixCsv(
        state.processed.values,
        state.reconstruction.rows,
        state.reconstruction.cols,
      );
      const display = currentDisplayUnit();
      const metadata = api.exporting.processedMetadata({
        method: state.reconstruction.method,
        params: state.reconstructionParams,
        result: state.reconstruction,
        flipY: state.flipY,
        signal: state.signal,
        scientificUnit: api.displayUnits.scientificUnitForSignal(state.signal),
        rawDisplayUnit: rawDisplayUnit(),
        preparation: state.prepared.config,
        preparedMetadata: state.prepared.metadata,
        processed: state.processed,
        processing: analysisConfig(),
        displayColorLimits: state.colorLimits
          ? [state.colorLimits.minimum * display.scale, state.colorLimits.maximum * display.scale]
          : null,
      });
      const stem = sourceStem() + "_map_processed";
      downloadText(csv, stem + ".csv", "text/csv;charset=utf-8");
      downloadText(
        JSON.stringify(metadata, null, 2) + "\n",
        stem + ".json",
        "application/json;charset=utf-8",
      );
      setStatus("analysis-status", "Processed map and metadata exported.", "ok");
    } catch (error) {
      setStatus("analysis-status", error.message || String(error), "error");
    }
  }

  function summaryParams() {
    if (isLine()) return lines.params();
    return {
      ...baseReconstructionParams(),
      ...(state.stepOffsets ? {step_offsets_s:state.stepOffsets} : {}),
      y_phase_fraction: Number(byId("y-phase").value),
      x_period_offset: Number(byId("x-period-offset").value),
      x_phase_fraction: Number(byId("x-phase").value),
      window_mode: byId("window-mode").value,
      window_fraction: Number(byId("window-fraction").value),
      window_duration_s: Number(byId("window-duration").value),
      aggregation: byId("phase-aggregation").value,
    };
  }

  function currentParameterSummary() {
    return api.exporting.parameterSummary({
      originalFilename: state.originalFilename,
      signal: state.signal,
      source: state.source,
      preparation: state.prepared ? state.prepared.config : preparationConfig(),
      method: byId("reconstruction-method").value,
      params: state.reconstructionParams || summaryParams(),
      processing: analysisConfig(),
      flipY: state.flipY,
      result: state.reconstruction,
      processed: state.processed,
      scientificUnit: api.displayUnits.scientificUnitForSignal(state.signal),
    });
  }

  function exportParameterSummary() {
    if (!state.source) return;
    try {
      downloadText(
        currentParameterSummary(),
        sourceStem() + "_map_parameters.txt",
        "text/plain;charset=utf-8",
      );
      setStatus("analysis-status", "Parameter summary exported.", "ok");
    } catch (error) {
      setStatus("analysis-status", error.message || String(error), "error");
    }
  }

  function captureRawTraceDataUri() {
    if (!state.source || !state.signal) throw new Error("No raw source trace is available.");
    const canvas = document.createElement("canvas");
    canvas.style.position = "fixed";
    canvas.style.left = "-10000px";
    canvas.style.top = "0";
    canvas.style.width = "900px";
    canvas.style.height = "420px";
    document.body.appendChild(canvas);
    try {
      const display = rawDisplayUnit();
      api.plotting.drawTraces(
        canvas,
        state.source.timeS,
        [{ values: state.source.signals[state.signal], color: "#275fe6", scale: display.scale }],
        { yLabel: display.axisLabel },
      );
      return canvas.toDataURL("image/png");
    } finally {
      canvas.remove();
    }
  }

  function reportHeatmap(title, values, options) {
    // Hidden stages have no layout size. Render the entire array independently
    // of the current stage, pan and zoom, using the same display settings.
    const canvas = document.createElement("canvas");
    canvas.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:800px";
    document.body.appendChild(canvas);
    try {
      const { rows, cols } = state.reconstruction;
      api.plotting.drawHeatmap(canvas, values, rows, cols, options);
      let output = canvas;
      if (canvas.width !== 800 || canvas.height !== 800) {
        // The plot renderer allocates device pixels on high-DPI screens.
        output = document.createElement("canvas");
        output.width = output.height = 800;
        const context = output.getContext("2d");
        context.imageSmoothingEnabled = false;
        context.drawImage(canvas, 0, 0, 800, 800);
      }
      return { title, alt: title, dataUri: output.toDataURL("image/png") };
    } finally {
      canvas.remove();
    }
  }

  function exportHtmlReport() {
    if (!state.reconstruction) return;
    try {
      const figures = [];
      if (state.reconstruction.values.some(Number.isFinite)) {
        figures.push(reportHeatmap("Raw reconstructed map", state.reconstruction.values,
          valueMapOptions(rawDisplayUnit())));
      }
      if (state.processed && state.processed.values.some(Number.isFinite)) {
        figures.push(reportHeatmap("Processed map", state.processed.values,
          valueMapOptions(currentDisplayUnit(), state.colorLimits)));
      }
      figures.push(reportHeatmap("Samples per pixel", state.reconstruction.sample_counts, {
        counts: true, flipY: state.flipY, scale: 1, unit: "samples", ...mapAxes(),
      }));
      figures.push({
        title: "Raw time trace",
        alt: "Raw source time trace",
        dataUri: captureRawTraceDataUri(),
      });
      const report = api.exporting.htmlReport({
        summary: currentParameterSummary(),
        figures,
      });
      downloadText(
        report,
        sourceStem() + "_map_report.html",
        "text/html;charset=utf-8",
      );
      setStatus("analysis-status", "Self-contained HTML report exported.", "ok");
    } catch (error) {
      setStatus("analysis-status", error.message || String(error), "error");
    }
  }

  async function saveProject() {
    if (
      !state.rawBytes ||
      !state.originalFilename ||
      !state.source ||
      !state.signal ||
      !state.reconstructionParams
    ) {
      return;
    }
    try {
      const result = await api.project.createProjectBytes({
        rawBytes: state.rawBytes,
        originalFilename: state.originalFilename,
        signal: state.signal,
        method: byId("reconstruction-method").value,
        reconstructionParams: state.reconstructionParams,
        preparation: preparationConfig(),
        processing: analysisConfig(),
        flipY: state.flipY,
        applicationVersion: appVersion,
      });
      downloadBlob(
        new Blob([result.bytes], { type: "application/zip" }),
        sourceStem() + ".hmmap",
      );
      setStatus("reconstruction-status", "Saved " + result.metadata.schema + ".", "ok");
    } catch (error) {
      setStatus("reconstruction-status", error.message || String(error), "error");
    }
  }

  function updateContext() {
    byId("file-context").hidden=!state.source;
    const filename=state.originalFilename||state.source?.sourceName||"";
    byId("context-name").textContent=filename;
    byId("context-name").title=filename;
    byId("context-signal").textContent=state.signal||"";
    byId("context-signal").title=state.signal||"";
    const m=state.reconstruction;
    byId("context-size").textContent=m ? m.rows+" × "+m.cols : state.source?.sampleCount?.toLocaleString()+" samples";
  }

  function importPlot() {
    const section=byId("import-trace");
    section.hidden=!state.source || !state.signal;
    if (section.hidden || state.activeStage!==1) return;
    const time=state.source.timeS,unit=rawDisplayUnit();
    byId("import-trace-label").textContent="Raw signal · "+unit.axisLabel;
    byId("import-span").textContent=state.source.sampleCount.toLocaleString()+" samples · "+Number((time[time.length-1]-time[0]).toPrecision(6))+" s";
    api.plotting.drawTraces(byId("import-canvas"),time,[
      {values:state.source.signals[state.signal],scale:unit.scale,color:"#2458cb"}
    ],{yLabel:unit.axisLabel});
  }

  function drawingState(enabled) {
    const hint=byId("prep-hint"),button=byId("add-dark-region");
    hint.classList.toggle("drawing",enabled);
    hint.textContent=enabled ? "Drawing · drag across a dark interval · Esc to cancel" :
      "Wheel X · Shift+wheel Y · drag pan · double-click auto";
    button.setAttribute("aria-pressed",String(enabled));
    button.textContent=enabled ? "Cancel drawing" : "+ Draw dark region";
  }

  function prepNote(reason) {
    const note=byId("prep-note");
    const fitted=state.prepared?.baseline;
    const applied=state.prepared?.metadata.apply_baseline;
    note.hidden=!reason && !fitted;
    note.classList.toggle("ready",Boolean(fitted && applied));
    note.textContent=reason || (applied?"Baseline subtracted from the prepared signal.":
      "Baseline fitted. Select Subtract B(t) to apply it.");
  }

  function collapseGroup(section,label) {
    const group=document.createElement("details");
    group.className="controls-group";
    group.open=true;
    const summary=document.createElement("summary");
    summary.textContent=label;
    section.before(group);
    group.append(summary,section);
  }

  function expandMap(card,expanded) {
    const button=card.querySelector(".expand-map");
    card.classList.toggle("expanded",expanded);
    button.textContent=expanded?"×":"";
    button.title=expanded?"Restore map (Esc)":"Maximize map";
    button.setAttribute("aria-label",button.title);
    button.setAttribute("aria-pressed",String(expanded));
    if(state.activeStage===3) renderReconstruction();
    else if(state.activeStage===4) renderAnalysis();
  }

  function closeMap() {
    const card=document.querySelector(".map-card.expanded");
    if (card) expandMap(card,false);
  }

  function bindWorkspace() {
    byId("continue-analysis").onclick=()=>activateStage(4);
    byId("prep-fit-y").onclick=()=>prepPlotController.fitY();
    for(const id of ["missing-color","analysis-missing-color"]) {
      byId(id).addEventListener("input",event=>{
        const color=event.target.value;
        setControl("missing-color",color);setControl("analysis-missing-color",color);
        renderReconstruction(); renderAnalysis();
      });
    }
    byId("recover-absolute").onclick=()=>{
      setControl("map-transform","absolute");
      recomputeAnalysis();
    };
    byId("recover-linear").onclick=()=>{
      setControl("value-scale","linear");
      recomputeAnalysis();
    };
    document.querySelectorAll(".map-card").forEach(card=>{
      const button=document.createElement("button");
      button.type="button"; button.className="expand-map";
      button.title="Maximize map";button.setAttribute("aria-label",button.title);
      button.setAttribute("aria-pressed","false");
      button.onclick=()=>expandMap(card,!card.classList.contains("expanded"));
      card.append(button);
    });
    document.addEventListener("keydown",event=>{
      if(event.key!=="Escape" || document.querySelector("dialog[open]"))return;
      const menu=document.querySelector(".axis-menu[open]");
      if(menu){menu.open=false;return;}
      if(document.querySelector(".map-card.expanded"))return closeMap();
      if(state.activeStage===3 && workbench?.dirty())return workbench.discard();
      if(prepPlotController.regionDrawMode)prepPlotController.setRegionDrawMode(false);
      if(state.activeStage===3)closeInspection();
    });
    document.addEventListener("pointerdown",event=>{
      for(const menu of document.querySelectorAll(".axis-menu[open]")) {
        if(!menu.contains(event.target))menu.open=false;
      }
    });
    document.querySelectorAll(".analysis-section").forEach(section=>collapseGroup(section,section.querySelector("h2").textContent));
    const geometry=document.createElement("div");
    const rows=byId("map-rows").closest(".two-column");
    rows.before(geometry);
    geometry.append(rows,byId("step-pattern").parentElement,byId("line-geometry"));
    collapseGroup(geometry,"Scan geometry");
    const controls=byId("line-registration");
    const modes=document.createElement("div");
    controls.before(modes);
    modes.append(controls,byId("step-registration"));
    collapseGroup(modes,"Timing & sampling");
    const refreshSize=new ResizeObserver(entries=>{
      for(const {target} of entries) {
        if(!target.clientWidth || !target.clientHeight)continue;
        if(target.id==="registration-trace-canvas") registrationPlotController.draw();
        if(target.id==="trace-canvas") prepPlotController.draw();
        if(target.id==="map-canvas") rawMapController.draw();
        if(target.id==="count-canvas") countMapController.draw();
        if(target.id==="import-canvas") importPlot();
      }
    });
    for(const id of ["trace-canvas","registration-trace-canvas","map-canvas","count-canvas","import-canvas"])refreshSize.observe(byId(id));
  }


  function init() {
    prepPlotController = new api.interactivePlot.TracePlotController(byId("trace-canvas"), {
      onDrawing:drawingState,
      onRegionCreate(start, end) {
        const textarea = byId("manual-regions");
        const line = start.toPrecision(8) + "," + end.toPrecision(8);
        textarea.value = textarea.value.trim() ? textarea.value.trim() + "\n" + line : line;
        setControl("dark-mode", "manual_regions");
        syncPreparationControls();
        recomputePreparation();
        if (state.prepared) setStatus("status", "Dark region added from plot.", "ok");
      },
      onViewChange(view) { syncAxisFields("prep", view); },
    });
    registrationPlotController = new api.interactivePlot.TracePlotController(byId("registration-trace-canvas"), {
      onMarkerMove(id, value, finished) {
        if (isLine()) return lines.moveMarker(id, value, finished);
        state.stepOffsets = null;
        renderRegistrationRecommendation(null);
        setControl(id, Number(value).toPrecision(9));
        renderRegistrationTrace();
        scheduleReconstruction(finished ? 0 : 55);
        if (finished) {
          setStatus(
            "reconstruction-status",
            id.toUpperCase().replace("ROW-","Y").replace("POINT-","X") + " marker updated · recalculating…",
          );
        }
      },
      onViewChange(view) { syncAxisFields("registration", view); registrationTools?.viewChanged(view); },
    });

    rawMapController = new api.interactivePlot.HeatmapController(byId("map-canvas"), {
      onCellClick: inspectCell,
      onViewChange(view) { if (countMapController) countMapController.setView(view, false); },
    });
    countMapController = new api.interactivePlot.HeatmapController(byId("count-canvas"), {
      onCellClick: inspectCell,
      onViewChange(view) { if (rawMapController) rawMapController.setView(view, false); },
    });
    for(const controller of [rawMapController,countMapController]) {
      controller.options.onDraw=view=>inspect.crosshair(controller.canvas,view,selectedGap,state.flipY);
      inspect.hover(controller.canvas,controller,state,rawDisplayUnit,false,
        ()=>workbench?.trial ? null : preview,
        ()=>controller===countMapController ? workbench?.trial?.map : null);
    }
    bindCoverage();
    processedMapController = new api.interactivePlot.HeatmapController(byId("processed-map-canvas"),{
      onCellClick(row,col) {activateStage(3); inspectCell(row,col);}
    });

    inspect.hover(processedMapController.canvas,processedMapController,state,currentDisplayUnit,true);
    document.querySelectorAll('input[type="number"]').forEach(input => {
      input.addEventListener("wheel", event => {
        event.preventDefault();
      }, { passive: false });
    });

    document.querySelectorAll(".stage-button").forEach(button => {
      button.addEventListener("click", () => activateStage(Number(button.dataset.stage)));
    });

    byId("open-data-button").addEventListener("click", () => {
      const input = byId("csv-file");
      input.value = "";
      input.click();
    });
    byId("open-project-button").addEventListener("click", () => {
      const input = byId("project-file");
      input.value = "";
      input.click();
    });
    byId("csv-file").addEventListener("change", event => {
      const file=event.target.files?.[0];
      if(file && /\.hmmap$/i.test(file.name))return loadProjectFile(file);
      loadFile(file);
    });
    byId("project-file").addEventListener("change", event => {
      loadProjectFile(event.target.files && event.target.files[0]);
    });
    const dropZone = byId("import-drop-zone");
    ["dragenter", "dragover"].forEach(type => dropZone.addEventListener(type, event => {
      event.preventDefault();
      dropZone.classList.add("dragging");
    }));
    ["dragleave", "drop"].forEach(type => dropZone.addEventListener(type, event => {
      event.preventDefault();
      dropZone.classList.remove("dragging");
    }));
    dropZone.addEventListener("drop", event => {
      const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (!file) return;
      if (/\.hmmap$/i.test(file.name)) return loadProjectFile(file);
      byId("csv-file").files=event.dataTransfer.files;
      loadFile(file);
    });
    dropZone.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        byId("open-data-button").click();
      }
    });
    byId("continue-preparation-button").addEventListener("click", () => activateStage(2));
    byId("continue-reconstruction-button").addEventListener("click", () => activateStage(3));
    byId("back-import-button").addEventListener("click", () => activateStage(1));
    byId("import-data-button").addEventListener("click", commitGenericImport);
    byId("import-time-mode").addEventListener("change", () => {
      const indexMode = byId("import-time-mode").value === "index";
      byId("import-time-column-fields").hidden = indexMode;
      byId("import-sample-interval-field").hidden = !indexMode;
    });
    byId("import-delimiter").addEventListener("change", () => {
      if (state.pendingImport) {
        const file = byId("csv-file").files && byId("csv-file").files[0];
        if (file) loadFile(file);
      }
    });

    [
      ["legend-raw", renderTrace],
      ["legend-baseline", renderTrace],
      ["legend-prepared", renderTrace],
      ["legend-row-a", renderRegistrationTrace],
      ["legend-row-b", renderRegistrationTrace],
      ["legend-point-a", renderRegistrationTrace],
      ["legend-point-b", renderRegistrationTrace],
    ].forEach(([id, render]) => {
      byId(id).addEventListener("click", () => toggleLegend(id, render));
    });

    byId("prep-autoscale").addEventListener("click", () => prepPlotController.autoscale());
    byId("prep-reset-x").addEventListener("click", () => prepPlotController.fullX());
    byId("prep-apply-axes").addEventListener("click", () => applyAxisFields("prep", prepPlotController));
    byId("registration-autoscale").addEventListener("click", () => registrationPlotController.autoscale());
    byId("registration-reset-x").addEventListener("click", () => registrationPlotController.fullX());
    byId("registration-apply-axes").addEventListener("click", () => applyAxisFields("registration", registrationPlotController));
    lines.bind();
    byId("recommend-registration-button").addEventListener("click", () => {
      const lineMode=isLine();
      setStatus("reconstruction-status",lineMode ? "Checking line timing and flyback…" : "Checking step timing and sampling windows…");
      const button=byId("recommend-registration-button");
      button.disabled=true;
      setTimeout(()=>{
        try { if (isLine()===lineMode) recommendRegistration(); }
        finally { button.disabled=!state.prepared; }
      },35);
    });
    byId("step-refine").addEventListener("click", toggleStepTracking);
    byId("step-export").addEventListener("click", () => {
      if (reconstructionQueued || state.reconstruction?.method!=="dual_offset_phase_window") return;
      downloadText(api.exporting.stepTimingCsv(state.reconstructionParams,state.reconstruction),
        sourceStem()+"_step_timing.csv","text/csv;charset=utf-8");
    });
    byId("line-export").addEventListener("click", () => {
      if (state.reconstruction?.method!=="continuous_line") return;
      downloadText(api.exporting.lineTimingCsv(state.reconstructionParams,state.reconstruction),
        sourceStem()+"_line_timing.csv","text/csv;charset=utf-8");
    });
    byId("counts-export").addEventListener("click", () => {
      const m=state.reconstruction;
      if (m?.method!=="continuous_line") return;
      downloadText(api.exporting.matrixCsv(m.sample_counts,m.rows,m.cols),
        sourceStem()+"_sample_counts.csv","text/csv;charset=utf-8");
    });
    byId("reset-reconstruction-maps").addEventListener("click", () => {
      rawMapController.reset();
      countMapController.setView(rawMapController.resolvedView(), false);
    });
    byId("reset-analysis-map").addEventListener("click", () => processedMapController.reset());
    byId("reconstruction-view-pixel").addEventListener("click", () => setMapViewMode("pixel"));
    byId("reconstruction-view-smooth").addEventListener("click", () => setMapViewMode("smooth"));
    byId("analysis-view-pixel").addEventListener("click", () => setMapViewMode("pixel"));
    byId("analysis-view-smooth").addEventListener("click", () => setMapViewMode("smooth"));
    syncMapViewButtons();
    byId("add-dark-region").addEventListener("click", () => {
      setControl("dark-mode", "manual_regions");
      syncPreparationControls();
      prepPlotController.setRegionDrawMode(!prepPlotController.regionDrawMode);
    });
    byId("clear-dark-regions").addEventListener("click", () => {
      byId("manual-regions").value = "";
      prepPlotController.setRegionDrawMode(false);
      recomputePreparation();
    });

    byId("signal-select").addEventListener("change", event => {
      const previous = rawDisplayUnit();
      const constantSi = Number(byId("constant-baseline").value) / (previous.scale || 1);
      const gateMinSi = Number(byId("gate-min").value) / (previous.scale || 1);
      const gateMaxSi = Number(byId("gate-max").value) / (previous.scale || 1);
      state.signal = event.target.value;
      const next = rawDisplayUnit();
      setControl("constant-baseline", constantSi * next.scale);
      setControl("gate-min", gateMinSi * next.scale);
      setControl("gate-max", gateMaxSi * next.scale);
      updateDisplayUnitLabels();
      recomputePreparation();
    });

    [
      "dark-mode",
      "constant-baseline",
      "manual-regions",
      "manual-fit",
      "rolling-window",
      "rolling-quantile",
      "rolling-trend",
      "response-direction",
      "apply-baseline",
      "invert-signal",
      "gate-enabled",
      "gate-min",
      "gate-max",
    ].forEach(id => {
      byId(id).addEventListener(
        id === "manual-regions" ? "input" : "change",
        recomputePreparation,
      );
    });

    byId("window-mode").addEventListener("change", () => {
      state.stepOffsets=null;
      renderRegistrationRecommendation(null);
      syncReconstructionControls();
      renderRegistrationTrace();
      scheduleReconstruction(0);
    });
    [
      "map-rows","map-cols","scan-pattern","first-row-direction",
      "row-a","row-b","rows-apart","row-offset",
      "point-a","point-b","points-apart",
      "y-phase","x-period-offset","x-phase","window-fraction","window-duration","phase-aggregation",
    ].forEach(id => {
      const eventName =
        id === "scan-pattern" || id === "first-row-direction" || id === "phase-aggregation"
          ? "change"
          : "input";
      byId(id).addEventListener(eventName, () => {
        if (!["scan-pattern","first-row-direction","phase-aggregation"].includes(id)) state.stepOffsets=null;
        renderRegistrationRecommendation(null);
        renderRegistrationTrace();
        scheduleReconstruction(eventName === "change" ? 0 : 80);
      });
    });

    [
      "map-baseline",
      "map-baseline-value",
      "map-baseline-percentile",
      "map-transform",
      "custom-expression",
      "map-normalization",
      "normalization-reference",
      "value-scale",
      "color-range-mode",
      "color-low",
      "color-high",
      "color-min",
      "color-max",
      "hist-range-mode",
      "hist-min",
      "hist-max",
      "hist-bin-mode",
      "hist-count",
      "hist-width",
    ].forEach(id => {
      byId(id).addEventListener(
        id === "custom-expression" ? "input" : "change",
        recomputeAnalysis,
      );
    });

    byId("flip-y").addEventListener("change", event => {
      state.flipY = event.target.checked;
      renderReconstruction();
      renderAnalysis();
    });

    byId("map-palette").addEventListener("change", () => {
      renderReconstruction();
      renderAnalysis();
    });
    byId("invert-palette").addEventListener("change", () => {
      renderReconstruction();
      renderAnalysis();
    });

    byId("save-project-button").addEventListener("click", saveProject);
    byId("export-prepared-button").addEventListener("click", exportPrepared);
    byId("export-raw-button").addEventListener("click", exportRawMap);
    byId("export-processed-button").addEventListener("click", exportProcessedMap);
    byId("export-summary-button").addEventListener("click", exportParameterSummary);
    byId("export-report-button").addEventListener("click", exportHtmlReport);

    root.addEventListener("resize", () => {
      if (state.activeStage === 1) importPlot();
      else if (state.activeStage === 2) renderTrace();
      else if (state.activeStage === 3) {
        renderRegistrationTrace();
        renderReconstruction();
      } else if (state.activeStage === 4) renderAnalysis();
    });

    bindWorkspace();
    registrationTools=api.registrationTools.create({
      state,controller:registrationPlotController,schedule:scheduleReconstruction,sync:syncReconstructionControls,
      renderTrace:renderRegistrationTrace,closeInspection,lines,setControl
    });
    workbench=api.pixelWorkbench.create({
      state,select:inspectCell,displayUnit:rawDisplayUnit,pending:()=>reconstructionQueued,
      getView:()=>countMapController.resolvedView(),refreshMaps:renderReconstruction,
      renderTrace:renderRegistrationTrace,
      apply(params,row,col) {
        if(isLine())setControl("line-start",params.start_s);
        else {
          setControl("row-a",params.row_a_s);
          setControl("row-b",params.row_b_s);
        }
        renderRegistrationRecommendation(null);
        registrationTools.checkpoint();
        reconstruct();
        if(state.reconstruction)inspectCell(row,col);
      }
    });
    analysisTools=api.analysisTools.create({
      state,controller:processedMapController,displayUnit:currentDisplayUnit,rawDisplayUnit,mapOptions:valueMapOptions,
      getSelection:()=>selectedGap
    });
    api.figureExport.create({
      state,displayUnit:currentDisplayUnit,mapOptions:valueMapOptions,downloadBlob,sourceStem
    });
    api.shell.init({renderAnalysis,state});
    byId("app-version").textContent="v"+appVersion;
    syncPreparationControls();
    syncReconstructionControls();
    syncAnalysisControls();
    renderSourceSummary();
    renderPreparedSummary();
    renderTrace();
    renderRegistrationTrace();
    renderReconstruction();
    renderAnalysis();
    updateStageAvailability();
    document.documentElement.dataset.appReady = "true";
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  api.appState = state;
})(window);
