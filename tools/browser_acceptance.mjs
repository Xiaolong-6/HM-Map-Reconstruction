import { mkdir, readFile, writeFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

const endpoint = process.env.CDP_ENDPOINT || "http://127.0.0.1:9222";
const fileUrl = process.env.FILE_URL;
const screenshotDir = process.env.SCREENSHOT_DIR || "dist/ui-review";
const fixturePath = path.resolve(process.env.FIXTURE_PATH || "/tmp/HM_20260911_122734_Ge45o_3_very_long_measurement_filename_for_layout_acceptance.csv");
const downloadDir = path.resolve(process.env.DOWNLOAD_DIR || "/tmp/hm-map-browser-downloads");
if (!fileUrl) throw new Error("FILE_URL is required.");

async function sleep(ms) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function pageTargets() {
  const response = await fetch(endpoint + "/json/list");
  if (!response.ok) throw new Error("CDP page list failed: " + response.status);
  return response.json();
}

let targets = [];
for (let attempt = 0; attempt < 100; attempt += 1) {
  try {
    targets = await pageTargets();
    if (targets.length) break;
  } catch (_) {}
  await sleep(150);
}
const target = targets.find(item => item.type === "page");
if (!target || !target.webSocketDebuggerUrl) throw new Error("No Chrome page target.");

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

let nextId = 1;
const pending = new Map();
const exceptions = [];
socket.addEventListener("message", event => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const current = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) current.reject(new Error(JSON.stringify(message.error)));
    else current.resolve(message.result);
  } else if (message.method === "Runtime.exceptionThrown") {
    exceptions.push(message.params.exceptionDetails);
  }
});

function command(method, params = {}) {
  const id = nextId++;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

async function evaluate(expression) {
  const result = await command("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  }
  return result.result?.value;
}

async function waitFor(expression, label, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await evaluate(expression);
    if (value) return value;
    await sleep(80);
  }
  throw new Error("Timed out waiting for " + label + ". Exceptions=" + JSON.stringify(
    exceptions.map(item => item.exception?.description || item.text)
  ));
}

async function click(id) {
  const ok = await evaluate(`(() => {
    const node=document.getElementById(${JSON.stringify(id)});
    if(!node) return false;
    node.click();
    return true;
  })()`);
  if (!ok) throw new Error("Missing clickable #" + id);
  await sleep(120);
}

async function setValue(id, value, eventType = "input") {
  const ok = await evaluate(`(() => {
    const node=document.getElementById(${JSON.stringify(id)});
    if(!node) return false;
    node.value=${JSON.stringify(String(value))};
    node.dispatchEvent(new Event(${JSON.stringify(eventType)},{bubbles:true}));
    return true;
  })()`);
  if (!ok) throw new Error("Missing input #" + id);
  await sleep(80);
}

async function screenshot(name) {
  await mkdir(screenshotDir, { recursive: true });
  const result = await command("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
    fromSurface: true,
  });
  await writeFile(path.join(screenshotDir, name + ".png"), Buffer.from(result.data, "base64"));
}

async function waitForDownload(suffix,timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const names = await readdir(downloadDir).catch(() => []);
    const candidate = names.find(name => name.endsWith(suffix) && !name.endsWith(".crdownload"));
    if (candidate) {
      const fullPath = path.join(downloadDir, candidate);
      const info = await stat(fullPath);
      if (info.size > 0) return fullPath;
    }
    await sleep(100);
  }
  throw new Error("Timed out waiting for download " + suffix);
}

async function layoutContract(stageNumber) {
  const result = await evaluate(`(() => {
    const stage=document.querySelector(".stage.active");
    const control=stage?.querySelector(".control-panel");
    const workspace=stage?.querySelector(".workspace");
    const rect=stage?.getBoundingClientRect();
    return {
      stage:Number(document.querySelector(".stage-button.active")?.dataset.stage),
      bodyOverflow:getComputedStyle(document.body).overflowY,
      scrollHeight:document.scrollingElement.scrollHeight,
      scrollWidth:document.scrollingElement.scrollWidth,
      innerHeight,innerWidth,
      controlOverflow:control?getComputedStyle(control).overflowY:null,
      workspaceOverflow:workspace?getComputedStyle(workspace).overflowY:null,
      workspaceClientHeight:workspace?.clientHeight||0,
      workspaceScrollHeight:workspace?.scrollHeight||0,
      top:rect?.top,bottom:rect?.bottom,
    };
  })()`);
  const workspaceOverflowOkay = stageNumber === 3
    ? result.workspaceOverflow === "hidden"
    : result.workspaceOverflow === "auto";
  const stage3Fits = stageNumber !== 3 ||
    result.workspaceScrollHeight <= result.workspaceClientHeight + 1;
  if (
    result.stage !== stageNumber ||
    result.bodyOverflow !== "hidden" ||
    result.controlOverflow !== "auto" ||
    !workspaceOverflowOkay ||
    !stage3Fits ||
    result.scrollHeight > result.innerHeight + 1 ||
    result.scrollWidth > result.innerWidth + 1 ||
    result.top < -1 || result.bottom > result.innerHeight + 1
  ) {
    throw new Error("Stage " + stageNumber + " layout contract failed: " + JSON.stringify(result));
  }
}

await command("Runtime.enable");
await command("Page.enable");
await command("DOM.enable");
await command("Input.setIgnoreInputEvents", { ignore: false });
await rm(downloadDir, { recursive: true, force: true });
await mkdir(downloadDir, { recursive: true });
try {
  await command("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: downloadDir,
    eventsEnabled: true,
  });
} catch (_) {
  await command("Page.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: downloadDir,
  });
}
await command("Emulation.setDeviceMetricsOverride", {
  width: 1600, height: 900, deviceScaleFactor: 1, mobile: false,
});
// The preceding gate may still have the same file open. Require the new
// document, including the brief interval before its root element exists.
const targetUrl = new URL(fileUrl);
targetUrl.searchParams.set("gate", "acceptance");
await command("Page.navigate", { url: targetUrl.href });
await waitFor(
  `location.href===${JSON.stringify(targetUrl.href)} && document.documentElement?.dataset.appReady==="true"`,
  "application boot"
);

await waitFor('document.getElementById("welcome-data").clientWidth>0 && !document.getElementById("open-data-button").clientWidth', "one set of welcome actions");
const repositoryLink = await evaluate(`(() => {
  const link = document.querySelector("a#app-version");
  return link?.offsetWidth > 0 && link.textContent.startsWith("v") &&
    link.href === "https://github.com/Xiaolong-6/HM-Map-Reconstruction" &&
    link.target === "_blank" && link.relList.contains("noopener") && link.relList.contains("noreferrer");
})()`);
if (!repositoryLink) throw new Error("The welcome version must link to the repository in a separate tab.");
await screenshot("00-welcome");
const pickerButtonContract = await evaluate(`(() => {
  const input=document.getElementById("csv-file");
  const button=document.getElementById("welcome-data");
  let calls=0;
  const original=input.click;
  input.click=()=>{calls+=1;};
  button.click();
  input.click=original;
  return calls;
})()`);
if (pickerButtonContract !== 1) {
  throw new Error("Open data button did not trigger the file input exactly once.");
}

// Build a generic table with dense time sampling and repeatable signal content.
const lines = ["time,current,aux"];
for (let index = 0; index <= 2400; index += 1) {
  const t = index * 0.05;
  const pixel = Math.floor((t % 10) / 1);
  const row = Math.floor(t / 10);
  const current = 1e-6 * (1 + row * 0.1 + pixel * 0.03) + 1e-8 * Math.sin(index * 0.2);
  lines.push(t.toFixed(4) + "," + current.toPrecision(12) + "," + (index % 17));
}
await writeFile(fixturePath, lines.join("\n") + "\n", "utf8");

// Set the real file input through CDP.
const documentNode = await command("DOM.getDocument", { depth: -1, pierce: true });
const inputNode = await command("DOM.querySelector", {
  nodeId: documentNode.root.nodeId,
  selector: "#csv-file",
});
if (!inputNode.nodeId) throw new Error("Could not find #csv-file.");
await command("DOM.setFileInputFiles", {
  nodeId: inputNode.nodeId,
  files: [fixturePath],
});
await waitFor(
  'document.getElementById("generic-import-controls").hidden===false && !document.getElementById("import-data-button").disabled',
  "generic import mapping"
);

// Map time + current and commit.
await evaluate(`(() => {
  const time=document.getElementById("import-time-column");
  const signals=document.getElementById("import-signal-columns");
  for(const option of time.options) if(option.textContent.startsWith("time")) time.value=option.value;
  for(const option of signals.options) option.selected=option.textContent.startsWith("current");
  return true;
})()`);
await click("import-data-button");
await waitFor(
  'window.MapReconstructionWeb.appState.source?.sampleCount===2401',
  "generic source commit"
);
const sourceSummaryLayout = await evaluate(`(() => {
  const summary=document.getElementById("source-summary");
  const rect=summary.getBoundingClientRect();
  const file=summary.querySelector(".summary-file");
  const rows=[...summary.querySelectorAll("dd")].map(node=>({
    text:node.textContent,
    right:node.getBoundingClientRect().right,
    width:node.getBoundingClientRect().width
  }));
  return {
    summaryRight:rect.right,
    scrollWidth:summary.scrollWidth,
    clientWidth:summary.clientWidth,
    fileText:file?.textContent||"",
    fileTitle:file?.getAttribute("title")||"",
    rows
  };
})()`);
if (
  sourceSummaryLayout.scrollWidth > sourceSummaryLayout.clientWidth + 1 ||
  sourceSummaryLayout.rows.some(row => row.right > sourceSummaryLayout.summaryRight + 1) ||
  !sourceSummaryLayout.fileText.includes("very_long_measurement_filename") ||
  sourceSummaryLayout.fileTitle !== sourceSummaryLayout.fileText
) {
  throw new Error("Source summary overflow/truncation contract failed: " + JSON.stringify(sourceSummaryLayout));
}
await layoutContract(1);
const stageSidebarWidths = [];
stageSidebarWidths.push(await evaluate('document.querySelector("#stage-1 .control-panel").getBoundingClientRect().width'));
await screenshot("01-import-data");

// Step 2: Preparation plot.
await click("continue-preparation-button");
await waitFor(
  'document.querySelector(".stage-button.active")?.dataset.stage==="2"',
  "Signal Preparation stage"
);
await waitFor(
  'document.getElementById("trace-canvas").width>1 && document.getElementById("prep-x-min").value!==""',
  "preparation trace render"
);
const beforeZoom = await evaluate('Number(document.getElementById("prep-x-max").value)-Number(document.getElementById("prep-x-min").value)');
await evaluate(`(() => {
  const canvas=document.getElementById("trace-canvas");
  const r=canvas.getBoundingClientRect();
  canvas.dispatchEvent(new WheelEvent("wheel",{
    deltaY:-320,clientX:r.left+r.width*0.55,clientY:r.top+r.height*0.5,
    bubbles:true,cancelable:true
  }));
  return true;
})()`);
await sleep(180);
const afterZoom = await evaluate('Number(document.getElementById("prep-x-max").value)-Number(document.getElementById("prep-x-min").value)');
if (!(afterZoom < beforeZoom)) throw new Error("Preparation wheel zoom did not change X range.");
await click("prep-autoscale");

// A manual baseline needs a valid interval before advancing.
await setValue("dark-mode","manual_regions","change");
await waitFor('document.getElementById("continue-reconstruction-button").disabled && document.getElementById("prep-note").textContent.includes("Draw")',
  "disabled continuation without a manual region");
await click("add-dark-region");
await command("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
await command("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
await waitFor('document.getElementById("add-dark-region").getAttribute("aria-pressed")==="false"',"cancel drawing");
// Draw one real dark region using mouse input.
await click("add-dark-region");
const traceRect = await evaluate(`(() => {
  const r=document.getElementById("trace-canvas").getBoundingClientRect();
  return {left:r.left,top:r.top,width:r.width,height:r.height};
})()`);
const y = traceRect.top + traceRect.height * 0.45;
const x1 = traceRect.left + 105;
const x2 = traceRect.left + 245;
await command("Input.dispatchMouseEvent",{type:"mousePressed",x:x1,y,button:"left",clickCount:1});
await command("Input.dispatchMouseEvent",{type:"mouseMoved",x:x2,y,button:"left",buttons:1});
await command("Input.dispatchMouseEvent",{type:"mouseReleased",x:x2,y,button:"left",clickCount:1});
await waitFor(
  'document.getElementById("manual-regions").value.includes(",")',
  "dark-region drag"
);
const prepHiddenContract = await evaluate(`(() => ({
  gateHidden: getComputedStyle(document.getElementById("gate-fields")).display === "none"
}))()`);
if (!prepHiddenContract.gateHidden) throw new Error("Inactive gate controls must stay hidden.");
await layoutContract(2);
stageSidebarWidths.push(await evaluate('document.querySelector("#stage-2 .control-panel").getBoundingClientRect().width'));
await screenshot("02-signal-preparation");
await waitFor('document.getElementById("prep-note").textContent.includes("Baseline fitted")',"baseline preview only");
await evaluate('document.querySelector("#stage-2 .axis-menu summary").click()');
for(const [id,value] of [["prep-x-min",20],["prep-x-max",32],["prep-y-min",10],["prep-y-max",11]]) await setValue(id,value);
await click("prep-apply-axes");
await click("apply-baseline");
await waitFor('!document.querySelector("#stage-2 .axis-menu").open && +document.getElementById("prep-x-min").value===20 && +document.getElementById("prep-x-max").value===32 && +document.getElementById("prep-y-min").value<1',
  "automatic Y fitting with X preserved");
await click("apply-baseline");
await click("prep-autoscale");

// Step 3: geometry-driven registration recommendation on a trace with 10 s row / 1 s point periods.
await click("continue-reconstruction-button");
await setValue("map-rows",12);
await setValue("map-cols",10);
await click("recommend-registration-button");
await waitFor(
  'document.getElementById("registration-recommendation").textContent.includes("Y period")',
  "registration recommendation"
);
const recommended = await evaluate(`(() => {
  const rowsApart=Number(document.getElementById("rows-apart").value);
  const pointsApart=Number(document.getElementById("points-apart").value);
  return {
    rowPeriod:(Number(document.getElementById("row-b").value)-Number(document.getElementById("row-a").value))/rowsApart,
    pointPeriod:(Number(document.getElementById("point-b").value)-Number(document.getElementById("point-a").value))/pointsApart,
    xPhase:Number(document.getElementById("x-phase").value),
    text:document.getElementById("registration-recommendation").textContent
  };
})()`);
if (!(recommended.rowPeriod > 8.5 && recommended.rowPeriod < 11.5)) {
  throw new Error("Recommended Y period missed browser fixture: " + JSON.stringify(recommended));
}
if (!(recommended.pointPeriod > 0.75 && recommended.pointPeriod < 1.25)) {
  throw new Error("Recommended X period missed browser fixture: " + JSON.stringify(recommended));
}
if (!(recommended.xPhase >= 0 && recommended.xPhase < 1)) {
  throw new Error("Recommended X phase is invalid: " + JSON.stringify(recommended));
}

// Continue with the small 5×5 reconstruction used by the interaction acceptance.
await setValue("map-rows",5);
await setValue("map-cols",5);
await setValue("row-a",10);
await setValue("row-b",60);
await setValue("rows-apart",5);
await setValue("row-offset",0);
await setValue("point-a",1);
await setValue("point-b",5);
await setValue("points-apart",4);
await setValue("y-phase",0);
await setValue("x-period-offset",0);
await setValue("x-phase",0.5);
await setValue("window-fraction",0.65);
const precisionContract = await evaluate(`(() => ({
  yPhaseStep: document.getElementById("y-phase").step,
  xPhaseStep: document.getElementById("x-phase").step,
  windowFractionStep: document.getElementById("window-fraction").step
}))()`);
if (
  precisionContract.yPhaseStep !== "0.001" ||
  precisionContract.xPhaseStep !== "0.001" ||
  precisionContract.windowFractionStep !== "0.001"
) throw new Error("Fine registration step contract failed: " + JSON.stringify(precisionContract));
const reconstructButtonPresent = await evaluate('Boolean(document.getElementById("reconstruct-button"))');
if (reconstructButtonPresent) throw new Error("Manual Reconstruct button must not exist.");
await waitFor(
  'window.MapReconstructionWeb.appState.reconstruction?.values?.length===25',
  "automatic phase-window reconstruction"
);
const finitePixels = await evaluate(
  'Array.from(window.MapReconstructionWeb.appState.reconstruction.values).filter(Number.isFinite).length'
);
if (finitePixels < 20) throw new Error("Too few finite reconstructed pixels: " + finitePixels);

// Editing a numeric registration field must automatically update the model.
const beforeRowA = await evaluate('window.MapReconstructionWeb.appState.reconstructionParams.row_a_s');
await setValue("row-a", 11);
await waitFor(
  'window.MapReconstructionWeb.appState.reconstructionParams?.row_a_s===11',
  "automatic reconstruction after numeric edit"
);
const afterRowA = await evaluate('window.MapReconstructionWeb.appState.reconstructionParams.row_a_s');
if (afterRowA === beforeRowA) throw new Error("Registration edit did not update reconstruction automatically.");

// Drag YA marker and ensure numeric value changes + reconstruction returns.
const markerBefore = await evaluate('Number(document.getElementById("row-a").value)');
const regGeometry = await evaluate(`(() => {
  const c=document.getElementById("registration-trace-canvas");
  const r=c.getBoundingClientRect();
  const xmin=Number(document.getElementById("registration-x-min").value);
  const xmax=Number(document.getElementById("registration-x-max").value);
  const marker=Number(document.getElementById("row-a").value);
  const left=r.left+68, right=r.right-24;
  const x=left+(marker-xmin)/(xmax-xmin)*(right-left);
  return {x,y:r.top+80};
})()`);
await command("Input.dispatchMouseEvent",{type:"mousePressed",x:regGeometry.x,y:regGeometry.y,button:"left",clickCount:1});
await command("Input.dispatchMouseEvent",{type:"mouseMoved",x:regGeometry.x+30,y:regGeometry.y,button:"left",buttons:1});
await command("Input.dispatchMouseEvent",{type:"mouseReleased",x:regGeometry.x+30,y:regGeometry.y,button:"left",clickCount:1});
await sleep(250);
const markerAfter = await evaluate('Number(document.getElementById("row-a").value)');
if (!(markerAfter > markerBefore)) throw new Error("YA marker drag did not update row-a.");
await waitFor(
  'window.MapReconstructionWeb.appState.reconstruction?.values?.length===25',
  "reconstruction after marker drag"
);
const reconstructionUiContract = await evaluate(`(() => ({
  durationHidden: getComputedStyle(document.getElementById("window-duration").closest(".field")).display === "none",
  summaryText: document.getElementById("reconstruction-summary").textContent
}))()`);
if (!reconstructionUiContract.durationHidden) throw new Error("Fixed-duration control must be hidden in fraction mode.");
if (reconstructionUiContract.summaryText.includes("No reconstruction")) throw new Error("Reconstruction summary is stale.");
// Wheel zoom must alter the rendered map and Reset map view must restore it.
const mapBeforeZoom = await evaluate('document.getElementById("map-canvas").toDataURL("image/png")');
await evaluate(`(() => {
  const canvas=document.getElementById("map-canvas");
  const r=canvas.getBoundingClientRect();
  canvas.dispatchEvent(new WheelEvent("wheel",{
    deltaY:-360,
    clientX:r.left+r.width*0.5,
    clientY:r.top+r.height*0.5,
    bubbles:true,
    cancelable:true
  }));
  return true;
})()`);
await sleep(160);
const mapAfterZoom = await evaluate('document.getElementById("map-canvas").toDataURL("image/png")');
if (mapAfterZoom === mapBeforeZoom) throw new Error("Map wheel zoom did not change rendered viewport.");
await click("reset-reconstruction-maps");
await layoutContract(3);
stageSidebarWidths.push(await evaluate('document.querySelector("#stage-3 .control-panel").getBoundingClientRect().width'));
const recommendationHelperContract = await evaluate(`(() => ({
  hidden: document.getElementById("registration-recommendation").hidden,
  buttonTitle: document.getElementById("recommend-registration-button").title
}))()`);
if (!recommendationHelperContract.buttonTitle.includes("Uses the prepared trace")) {
  throw new Error("Recommendation help must live in the hover title.");
}
const reconstructionControlFit = await evaluate(`(() => {
  const panel=document.querySelector("#stage-3 .control-panel");
  panel.scrollTop=0;
  const rect=panel.getBoundingClientRect();
  const last=document.getElementById("phase-aggregation").getBoundingClientRect();
  return {panelBottom:rect.bottom,lastBottom:last.bottom,scrollHeight:panel.scrollHeight,clientHeight:panel.clientHeight};
})()`);
if (reconstructionControlFit.lastBottom > reconstructionControlFit.panelBottom + 1) {
  throw new Error("Stage 3 registration controls should fit the initial sidebar viewport: " + JSON.stringify(reconstructionControlFit));
}
const reconstructionViewportFit = await evaluate(`(() => {
  const workspace=document.querySelector("#stage-3 .workspace").getBoundingClientRect();
  const trace=document.querySelector("#stage-3 .registration-trace-card").getBoundingClientRect();
  const maps=document.querySelector("#stage-3 .map-grid").getBoundingClientRect();
  return {
    workspaceBottom:workspace.bottom,
    traceHeight:trace.height,
    mapsBottom:maps.bottom,
    mapsHeight:maps.height,
  };
})()`);
if (
  reconstructionViewportFit.mapsBottom > reconstructionViewportFit.workspaceBottom + 1 ||
  reconstructionViewportFit.traceHeight < 190 ||
  reconstructionViewportFit.mapsHeight < 220
) {
  throw new Error("Reconstruction three-view fit failed: " + JSON.stringify(reconstructionViewportFit));
}
const mapLayout = await evaluate(`(() => {
  const map=document.getElementById("map-canvas").getBoundingClientRect();
  const count=document.getElementById("count-canvas").getBoundingClientRect();
  return {
    mapWidth:map.width,
    mapHeight:map.height,
    countWidth:count.width,
    countHeight:count.height,
    heightDelta:Math.abs(map.height-count.height)
  };
})()`);
if (
  mapLayout.mapWidth < 250 ||
  mapLayout.countWidth < 250 ||
  mapLayout.mapHeight < 220 ||
  mapLayout.countHeight < 220 ||
  mapLayout.heightDelta > 2
) {
  throw new Error("Reconstruction map layout is not compact/aligned: " + JSON.stringify(mapLayout));
}
const pixelScientificState = await evaluate(`(() => ({
  values:Array.from(window.MapReconstructionWeb.appState.reconstruction.values),
  counts:Array.from(window.MapReconstructionWeb.appState.reconstruction.sample_counts),
  mapImage:document.getElementById("map-canvas").toDataURL("image/png"),
  countImage:document.getElementById("count-canvas").toDataURL("image/png")
}))()`);
await click("reconstruction-view-smooth");
await sleep(150);
const smoothScientificState = await evaluate(`(() => ({
  values:Array.from(window.MapReconstructionWeb.appState.reconstruction.values),
  counts:Array.from(window.MapReconstructionWeb.appState.reconstruction.sample_counts),
  mapImage:document.getElementById("map-canvas").toDataURL("image/png"),
  countImage:document.getElementById("count-canvas").toDataURL("image/png"),
  smoothPressed:document.getElementById("reconstruction-view-smooth").getAttribute("aria-pressed")
}))()`);
if (smoothScientificState.mapImage === pixelScientificState.mapImage) {
  throw new Error("Smooth map view did not change reconstructed-map rendering.");
}
if (smoothScientificState.countImage !== pixelScientificState.countImage) {
  throw new Error("Samples/pixel rendering must remain pixel-exact in Smooth view.");
}
if (
  JSON.stringify(smoothScientificState.values) !== JSON.stringify(pixelScientificState.values) ||
  JSON.stringify(smoothScientificState.counts) !== JSON.stringify(pixelScientificState.counts) ||
  smoothScientificState.smoothPressed !== "true"
) {
  throw new Error("Smooth view changed scientific reconstruction state.");
}
await screenshot("03-reconstruction");

// Browser project round-trip: real download -> file input -> reopen -> recompute.
const expectedProjectState = await evaluate(`(() => ({
  rowA: window.MapReconstructionWeb.appState.reconstructionParams.row_a_s,
  sampleCount: window.MapReconstructionWeb.appState.source.sampleCount,
  signal: window.MapReconstructionWeb.appState.signal,
  values: Array.from(window.MapReconstructionWeb.appState.reconstruction.values)
}))()`);
await click("save-project-button");
const downloadedProject = await waitForDownload(".hmmap");

await setValue("row-a", expectedProjectState.rowA + 7);
await waitFor(
  `window.MapReconstructionWeb.appState.reconstructionParams?.row_a_s===${expectedProjectState.rowA + 7}`,
  "temporary registration change before project reopen"
);

const projectDocument = await command("DOM.getDocument", { depth: -1, pierce: true });
const projectInput = await command("DOM.querySelector", {
  nodeId: projectDocument.root.nodeId,
  selector: "#project-file",
});
if (!projectInput.nodeId) throw new Error("Could not find #project-file.");
await command("DOM.setFileInputFiles", {
  nodeId: projectInput.nodeId,
  files: [downloadedProject],
});
await waitFor(
  `window.MapReconstructionWeb.appState.reconstructionParams?.row_a_s===${expectedProjectState.rowA} &&
   window.MapReconstructionWeb.appState.source?.sampleCount===${expectedProjectState.sampleCount} &&
   window.MapReconstructionWeb.appState.reconstruction?.values?.length===${expectedProjectState.values.length} &&
   /SHA-256 verified/i.test(document.getElementById("import-status").textContent)`,
  "downloaded project reopen"
);
const reopenedProjectState = await evaluate(`(() => ({
  rowA: window.MapReconstructionWeb.appState.reconstructionParams.row_a_s,
  sampleCount: window.MapReconstructionWeb.appState.source.sampleCount,
  signal: window.MapReconstructionWeb.appState.signal,
  values: Array.from(window.MapReconstructionWeb.appState.reconstruction.values),
  status: document.getElementById("import-status").textContent
}))()`);
if (reopenedProjectState.signal !== expectedProjectState.signal) {
  throw new Error("Project reopen changed source signal.");
}
let maxRoundTripDelta = 0;
for (let index = 0; index < expectedProjectState.values.length; index += 1) {
  const before = expectedProjectState.values[index];
  const after = reopenedProjectState.values[index];
  if (Number.isNaN(before) && Number.isNaN(after)) continue;
  maxRoundTripDelta = Math.max(maxRoundTripDelta, Math.abs(before - after));
}
if (!(maxRoundTripDelta <= 1e-15)) {
  throw new Error("Project reopen changed reconstructed values; max delta=" + maxRoundTripDelta);
}
if (!/SHA-256 verified/i.test(reopenedProjectState.status)) {
  throw new Error("Project reopen did not report SHA-256 verification: " + reopenedProjectState.status);
}

// Step 4: analysis is generated from the reconstructed map.
await evaluate("document.querySelector('.stage-button[data-stage=\"4\"]').click()");
await waitFor(
  'document.querySelector(".stage-button.active")?.dataset.stage==="4" && window.MapReconstructionWeb.appState.processed?.values?.length===25',
  "Map Analysis stage"
);
const analysisHiddenContract = await evaluate(`(() => ({
  baselineValueHidden: getComputedStyle(document.getElementById("map-baseline-value-field")).display === "none",
  baselinePercentileHidden: getComputedStyle(document.getElementById("map-baseline-percentile-field")).display === "none",
  customHidden: getComputedStyle(document.getElementById("custom-expression-field")).display === "none",
  referenceHidden: getComputedStyle(document.getElementById("normalization-reference-field")).display === "none",
  colorPercentileHidden: getComputedStyle(document.getElementById("color-percentiles")).display === "none",
  colorManualHidden: getComputedStyle(document.getElementById("color-manual")).display === "none"
}))()`);
if (Object.values(analysisHiddenContract).some(value => !value)) {
  throw new Error("Inactive Map Analysis controls must stay hidden: " + JSON.stringify(analysisHiddenContract));
}
await layoutContract(4);
stageSidebarWidths.push(await evaluate('document.querySelector("#stage-4 .control-panel").getBoundingClientRect().width'));
if (
  Math.max(...stageSidebarWidths) - Math.min(...stageSidebarWidths) > 1 ||
  stageSidebarWidths[0] < 329
) {
  throw new Error("Workflow sidebars must use one wider desktop width: " + JSON.stringify(stageSidebarWidths));
}
const analysisControlFit = await evaluate(`(() => {
  const panel=document.querySelector("#stage-4 .control-panel");
  panel.scrollTop=0;
  const panelRect=panel.getBoundingClientRect();
  const distribution=document.querySelector("#stage-4 .distribution-section").getBoundingClientRect();
  const summary=document.getElementById("analysis-summary").getBoundingClientRect();
  const exportSummary=document.querySelector("#stage-4 .compact-details > summary").getBoundingClientRect();
  return {
    panelBottom:panelRect.bottom,
    distributionBottom:distribution.bottom,
    summaryBottom:summary.bottom,
    exportBottom:exportSummary.bottom,
  };
})()`);
if (
  analysisControlFit.distributionBottom > analysisControlFit.panelBottom + 1 ||
  analysisControlFit.summaryBottom > analysisControlFit.panelBottom + 1 ||
  analysisControlFit.exportBottom > analysisControlFit.panelBottom + 1
) {
  throw new Error("Stage 4 controls do not fit the initial panel viewport: " + JSON.stringify(analysisControlFit));
}
const analysisPlotLayout = await evaluate(`(() => {
  const map=document.getElementById("processed-map-canvas").getBoundingClientRect();
  const histogram=document.getElementById("histogram-canvas").getBoundingClientRect();
  return {
    mapDelta:Math.abs(map.width-map.height),
    histogramDelta:Math.abs(histogram.width-histogram.height),
    heightDelta:Math.abs(map.height-histogram.height)
  };
})()`);
if (
  analysisPlotLayout.mapDelta > 2 ||
  analysisPlotLayout.histogramDelta > 2 ||
  analysisPlotLayout.heightDelta > 2
) throw new Error("Map Analysis plots must share square-card geometry: " + JSON.stringify(analysisPlotLayout));
const processedSmoothState = await evaluate(`(() => ({
  values:Array.from(window.MapReconstructionWeb.appState.processed.values),
  image:document.getElementById("processed-map-canvas").toDataURL("image/png")
}))()`);
await click("analysis-view-pixel");
await sleep(120);
const processedPixelState = await evaluate(`(() => ({
  values:Array.from(window.MapReconstructionWeb.appState.processed.values),
  image:document.getElementById("processed-map-canvas").toDataURL("image/png"),
  pixelPressed:document.getElementById("analysis-view-pixel").getAttribute("aria-pressed")
}))()`);
if (
  JSON.stringify(processedSmoothState.values) !== JSON.stringify(processedPixelState.values) ||
  processedPixelState.pixelPressed !== "true" ||
  processedSmoothState.image === processedPixelState.image
) {
  throw new Error("Pixel/Smooth Map Analysis view contract failed.");
}
await click("analysis-view-smooth");
await screenshot("04-map-analysis");

// The same 50 ms fixture supplies 20 samples per 1 s bin, even on a shifted line.
await evaluate("document.querySelector('.stage-button[data-stage=\"3\"]').click()");
await setValue("reconstruction-method", "continuous_line", "change");
for (const [id, value] of [
  ["map-rows", 6], ["map-cols", 4], ["line-start", 0.25], ["line-period", 10],
  ["line-active", 4], ["line-width", 2], ["line-height", 3],
]) await setValue(id, value);
await setValue("line-axis", "mm", "change");
await setValue("line-drift", "manual", "change");
await setValue("line-index", 3);
await setValue("line-offset", 125);
const lineReady = `window.MapReconstructionWeb.appState.reconstruction?.method==="continuous_line" &&
  window.MapReconstructionWeb.appState.reconstructionParams?.offsets_s?.[2]===0.125`;
await waitFor(lineReady, "manual line correction");
await layoutContract(3);
const lineState = `(() => {
  const {reconstruction: m, reconstructionParams: params} = window.MapReconstructionWeb.appState;
  return {method: document.getElementById("reconstruction-method").value, params, timing: m.timing,
    counts: Array.from(m.sample_counts), values: Array.from(m.values)};
})()`;
const lineBefore = await evaluate(lineState);
if (
  lineBefore.params.axis_unit !== "mm" || lineBefore.params.width_mm !== 2 ||
  lineBefore.params.height_mm !== 3 || lineBefore.params.drift_mode !== "manual" ||
  lineBefore.timing.row_starts_s[2] !== 20.375 || lineBefore.timing.row_ends_s[2] !== 24.375 ||
  lineBefore.timing.bin_s !== 1 || lineBefore.counts.length !== 24 ||
  !lineBefore.counts.every(n => n === 20) || !lineBefore.values.every(Number.isFinite)
) throw new Error("Continuous line timing or counts failed: " + JSON.stringify(lineBefore));

// Remove only the previous synthetic download so the picker finds the new v4 file.
await evaluate('document.getElementById("project-file").value=""');
await rm(downloadedProject);
await click("save-project-button");
const lineProject = await waitForDownload(".hmmap");
await setValue("reconstruction-method", "dual_offset_phase_window", "change");
await waitFor('window.MapReconstructionWeb.appState.reconstruction?.method==="dual_offset_phase_window"',
  "return to Phase Window");
await command("DOM.setFileInputFiles", { nodeId: projectInput.nodeId, files: [lineProject] });
await waitFor(lineReady + ' && /SHA-256 verified/i.test(document.getElementById("import-status").textContent)',
  "continuous project reopen");
if (JSON.stringify(await evaluate(lineState)) !== JSON.stringify(lineBefore)) {
  throw new Error("Continuous project reopen changed registration, timing, counts or map values.");
}

// The same 50 ms source has alternating gaps in 25 ms bins, then ends
// exactly on the first bin of row 3. Only row 4 is completely outside.
await setValue("line-drift", "fixed", "change");
await setValue("first-row-direction","ltr","change");
for (const [id,value] of [
  ["map-rows",4],["map-cols",8],["line-start",100],["line-active",0.2]
]) await setValue(id,value);
await waitFor('document.getElementById("reconstruction-status").textContent.includes("23 empty bins · 3 partial lines · 1 full line missing · 1 outside trace")',
  "partial vs wholly missing lines");
await click("inspect-gaps");
const detail = 'document.getElementById("gap-detail").textContent';
if (!(await evaluate(detail)).includes("Row 1 · Col 2 · [100.025 s, 100.05 s) · No timestamp in this window. Previous 100 s · Next 100.05 s.")) {
  throw new Error("Missing pixel bracket did not match the recorded samples.");
}
// A 5 ms translation admits 100.05 s to this 25 ms window without
// inserting a reading or changing the committed map.
const frozenLine = JSON.stringify(await evaluate(lineState));
const applied = '!document.getElementById("px-apply").disabled';
await setValue("px-ms",5);
await waitFor(applied+' && document.getElementById("px-trial-count").textContent==="1"', "continuous timing preview");
if (JSON.stringify(await evaluate(lineState))!==frozenLine ||
    !await evaluate('document.getElementById("px-count").textContent==="0" && document.querySelector("#stage-3 .control-panel").inert')) {
  throw new Error("A proposed shift leaked into the measured reconstruction.");
}
await layoutContract(3);
await screenshot("05-timing-preview");
for(const [width,height] of [[1366,768],[1024,768],[390,844],[1600,900]]) {
  await command("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
  await sleep(140);
  const clipped=await evaluate(`(() => {
    const stage=document.getElementById("stage-3");
    const panel=document.getElementById("pixel-inspector");
    const plot=document.getElementById("px-plot");
    const area=stage.querySelector(".workspace");
    return [document.body,stage,panel,plot,area,document.querySelector(".topbar"),document.getElementById("px-apply")].filter(
      n=>!n.clientWidth || n.scrollWidth>n.clientWidth+1 || n.getBoundingClientRect().right>innerWidth+1 ||
          (getComputedStyle(n).overflowY==="hidden" && n.scrollHeight>n.clientHeight+1)
    ).map(n=>[n.id || n.className,n.clientWidth,n.scrollWidth,n.clientHeight,n.scrollHeight,n.getBoundingClientRect().right]);
  })()`);
  if(clipped.length) throw new Error("Clipped timing tools at "+width+"px "+JSON.stringify(clipped));
  if(width===1366){
    if(!await evaluate('[...document.querySelectorAll("#file-context strong")].every(n=>n.scrollWidth<=n.clientWidth+1)')){
      throw new Error("The long file name truncated the signal or map dimensions.");
    }
    await screenshot("07-laptop");
  }
}
// During a rapid drag the last painted trial is visible but cannot be committed.
if(!await evaluate(`(() => {
  const slider=document.getElementById("px-slider");
  for(const shift of [10,15,-20]) {
    slider.value=shift;
    slider.dispatchEvent(new Event("input",{bubbles:true}));
    if(!document.getElementById("px-apply").disabled) return false;
  }
  return true;
})()`))throw new Error("Stale preview could be applied during drag.");
await waitFor(applied+' && document.getElementById("px-ms").valueAsNumber===-5', "latest shift after rapid drag");
await command("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape"});
await command("Input.dispatchKeyEvent",{type:"keyUp",key:"Escape",code:"Escape"});
await waitFor('document.getElementById("px-apply").disabled && !document.getElementById("pixel-inspector").hidden && !document.querySelector("#stage-3 .control-panel").inert', "Escape discards the trial but keeps the pixel");
if(JSON.stringify(await evaluate(lineState))!==frozenLine)throw new Error("Escape changed the committed reconstruction.");
await setValue("px-ms",5);
await waitFor(applied, "renew timing preview");
await click("px-discard");
await setValue("px-slider",20);
await waitFor(applied, "second timing preview");
await click("px-apply");
await waitFor('window.MapReconstructionWeb.appState.reconstructionParams.start_s===100.005 && document.getElementById("px-count").textContent==="1"', "apply time shift at pinned pixel");
await click("registration-undo");
await waitFor('window.MapReconstructionWeb.appState.reconstructionParams.start_s===100', "undo shifted continuous registration");
if(JSON.stringify(await evaluate(lineState))!==frozenLine)throw new Error("Undo left a changed registration.");
await click("inspect-gaps");
await click("gap-next");
if (!(await evaluate(detail)).includes("Row 1 · Col 4")) throw new Error("Gap navigation failed.");
await click("gap-row");
if (!(await evaluate(detail)).includes("Row 4 · Col 1") ||
    !(await evaluate(detail)).includes("Outside the recorded time range.")) {
  throw new Error("Missing line should identify the out-of-range row.");
}
const sparseState = JSON.stringify(await evaluate(lineState));
await setValue("gap-preview","1","change");
await waitFor('document.getElementById("raw-map-title").textContent.includes("6 interpolated")',
  "only six internal gaps have measured neighbors");
if (JSON.stringify(await evaluate(lineState)) !== sparseState ||
    !await evaluate("window.MapReconstructionWeb.appState.processed.values.filter(Number.isFinite).length===9")) {
  throw new Error("Preview changed measured or processed pixels.");
}
await layoutContract(3);
await click("export-raw-button");
const rawCsv = await readFile(await waitForDownload("_map_raw.csv"),"utf8");
const exportedBins=rawCsv.trim().split(/[,\s]+/);
if (exportedBins.length!==32 || exportedBins.filter(value=>value==="nan").length!==23) {
  throw new Error("Interpolated preview leaked into CSV.");
}
await click("inspect-gaps");
await click("reset-reconstruction-maps");
// The count map stays clickable through Flip Y, including over preview estimates.
await click("flip-y");
const flippedCell = col => evaluate(`(() => {
  const c=document.getElementById("count-canvas"), rect=c.getBoundingClientRect();
  const v=window.MapReconstructionWeb.plotting.heatmapViewport(c.clientWidth,c.clientHeight,4,8,null,
    {widthMm:2,heightMm:3,axisUnit:"mm"});
  return {x:rect.left+v.left+v.plotWidth*(${col}-0.5)/8,y:rect.top+v.top+v.plotHeight*2.5/4};
})()`);
const targetGap=await flippedCell(2);
for (const type of ["mousePressed","mouseReleased"]) {
  await command("Input.dispatchMouseEvent",{type,...targetGap,button:"left",clickCount:1});
}
await waitFor(detail+'.includes("Row 2 · Col 2") && !document.getElementById("gap-detail").hidden',
  "inspect flipped count-map pixel");
for (const [direction,expected] of [["prev",2],["next",4]]) {
  const measured=await flippedCell(3);
  await dragBetween(measured,measured);
  await waitFor(detail+'.includes("Row 2 · Col 3") && '+detail+'.includes("Median")',"measured pixel between gaps");
  await click("gap-"+direction);
  if(!(await evaluate(detail)).includes("Row 2 · Col "+expected)) throw new Error("Skipped neighboring gap.");
}
await click("flip-y");

// Step windows centered between consecutive readings can be widened.
await setValue("reconstruction-method","dual_offset_phase_window","change");
for (const [id,value] of [
  ["row-a",1],["row-b",11],["rows-apart",1],["row-offset",0],
  ["point-a",0],["point-b",0.4],["points-apart",8],["x-phase",0.5],
  ["y-phase",0],["x-period-offset",0],["window-fraction",0.65]
]) await setValue(id,value);
await waitFor('!document.getElementById("gap-widen").hidden && document.getElementById("gap-widen").textContent.includes("(+32)")',
  "recoverable Step windows");
await click("gap-widen");
await waitFor('window.MapReconstructionWeb.appState.reconstruction?.sample_counts.every(n=>n===1) && document.getElementById("gap-nav").hidden',
  "full Step windows count every boundary exactly once");
// Exercise a measured pixel through the same map events as an empty one.
const pixelTarget = async (id,x,y) => evaluate(`(() => {
  const c=document.getElementById("${id}"), rect=c.getBoundingClientRect();
  const api=window.MapReconstructionWeb,m=api.appState.reconstruction;
  const v=api.plotting.heatmapViewport(c.clientWidth,c.clientHeight,m.rows,m.cols);
  return {x:rect.left+v.left+v.plotWidth*${x},y:rect.top+v.top+v.plotHeight*${y}};
})()`);
async function dragBetween(a,b) {
  await command("Input.dispatchMouseEvent",{type:"mousePressed",...a,button:"left",clickCount:1});
  await command("Input.dispatchMouseEvent",{type:"mouseMoved",...b,button:"left",buttons:1});
  await command("Input.dispatchMouseEvent",{type:"mouseReleased",...b,button:"left",clickCount:1});
}
const measuredPoint=await pixelTarget("map-canvas",1.5/8,0.5/4);
await command("Input.dispatchMouseEvent",{type:"mouseMoved",...measuredPoint});
await waitFor('!document.getElementById("pixel-tip").hidden && document.getElementById("pixel-tip").textContent.includes("Samples  1")',
  "tooltip shows measured count");
await dragBetween(measuredPoint,measuredPoint);
await waitFor(detail+'.includes("Row 1 · Col 2") && '+detail+'.includes("Median") && '+detail+'.includes("Std 0")',
  "one-sample statistics and trace");
await command("Input.dispatchKeyEvent",{type:"keyDown",key:"ArrowRight",code:"ArrowRight"});
await command("Input.dispatchKeyEvent",{type:"keyUp",key:"ArrowRight",code:"ArrowRight"});
await waitFor(detail+'.includes("Row 1 · Col 3")', "keyboard pixel selection");
const originalStep = JSON.stringify(await evaluate(lineState));
await setValue("px-ms",5);
await waitFor(applied,"step preview");
await click("px-apply");
await waitFor('document.getElementById("row-a").valueAsNumber===1.005 && document.getElementById("row-b").valueAsNumber===11.005',
  "shift both step anchors");
await command("Input.dispatchKeyEvent",{type:"keyDown",key:"z",code:"KeyZ",modifiers:2});
await command("Input.dispatchKeyEvent",{type:"keyUp",key:"z",code:"KeyZ"});
await waitFor('window.MapReconstructionWeb.appState.reconstructionParams.row_a_s===1', "undo the anchor pair");
if(JSON.stringify(await evaluate(lineState))!==originalStep)throw new Error("Step undo failed.");
await click("open-inspector");
await setValue("px-ms",500);
await waitFor('document.getElementById("px-apply").disabled && document.getElementById("px-note").textContent.includes("within")', "invalid time shift");
await click("px-discard");
await click("px-trace-mode");
await waitFor('document.getElementById("registration-trace-canvas").clientHeight>100', "return to full trace tools");
await click("inspect-gaps");
await click("step-advanced");
await click("step-basic");
await click("registration-fit-x");
await click("registration-previous");
await setValue("basic-line-period",11);
await waitFor('window.MapReconstructionWeb.appState.reconstruction?.timing.row_period_s===11',"basic registration");
await click("registration-undo");
await waitFor('window.MapReconstructionWeb.appState.reconstruction?.timing.row_period_s===10',"undo registration");
await evaluate('document.querySelector("#step-advisor summary").click()');
await waitFor('document.querySelectorAll("#step-window-table tbody tr").length>=5',"Step coverage comparison");
await click("continue-analysis");

await setValue("hist-range-mode","manual","change");
await setValue("hist-min",1e12,"change");
await setValue("hist-max",2e12,"change");
if (!await evaluate('document.getElementById("processed-map-empty").classList.contains("hidden") && !document.getElementById("histogram-empty").classList.contains("hidden")')) {
  throw new Error("An empty histogram range must leave measured data visible.");
}
await setValue("hist-range-mode","auto","change");
await setValue("map-baseline","maximum","change");
await setValue("map-transform","raw","change");
await setValue("value-scale","log10","change");
await waitFor('document.getElementById("processed-map-empty").textContent.includes("Try Linear")',
  "explanation for non-positive logarithmic input");
await waitFor('!document.getElementById("log-recovery").hidden && document.getElementById("log-explanation").textContent.includes("All 32")',
  "logarithm exclusion counts");
await click("recover-absolute");
await waitFor('window.MapReconstructionWeb.appState.processed.values.some(Number.isFinite)',"absolute value recovery");
await click("recover-linear");
await waitFor('document.getElementById("processed-map-empty").classList.contains("hidden") && document.getElementById("log-recovery").hidden',
  "linear map recovery");

const activateTool = async name=>evaluate(`document.querySelector('[data-at="${name}"]').click()`);
await activateTool("rectangle");
const cornerA=await pixelTarget("processed-map-canvas",0.26,0.26);
const cornerB=await pixelTarget("processed-map-canvas",0.74,0.74);
await dragBetween(cornerA,cornerB);
await waitFor('document.getElementById("at-results").textContent.includes("Measured 8 ")',"measured rectangular ROI");
for(const mode of ["horizontal","vertical"]) {
  await activateTool(mode);
  await waitFor('document.getElementById("at-results").textContent.includes("Measured")',"measured profile");
}
await activateTool("compare");
await waitFor('document.querySelector(".at-comparing")!==null',"before / after view");
await click("at-lock");
await waitFor('document.getElementById("at-results").textContent.includes("Before") && document.getElementById("at-results").textContent.includes("After")', "linked pixel comparison");
await click("at-scale");
await waitFor('document.getElementById("at-scale").getAttribute("aria-pressed")==="true"', "use the same display scale");
await setValue("theme-select","dark","change");
await screenshot("06-linked-analysis");
await click("at-trace");
await waitFor('window.MapReconstructionWeb.appState.activeStage===3 && !document.getElementById("pixel-inspector").hidden', "trace the pinned selection");
await click("continue-analysis");
await setValue("theme-select","light","change");
await click("at-reset");
await evaluate('document.querySelector("#stage-4 .compact-details summary").click()');
await click("export-figure-button");
await setValue("figure-width",800);
await setValue("figure-height",600);
await setValue("figure-title","Measured pixels");
for(const format of ["png","svg","tiff"]){
  await setValue("figure-format",format);
  await waitFor('!document.getElementById("figure-save").disabled',format+" preview");
  await click("figure-save");
  const file=await readFile(await waitForDownload("_figure."+format));
  if(format==="png" && file.readUInt32BE(0)!==0x89504e47 ||
     format==="tiff" && file.readUInt32LE(0)!==0x002a4949 ||
     format==="svg" && !file.toString().includes("Measured pixels"))throw new Error("Invalid figure "+format);
}
await click("figure-close");
if(exceptions.length) throw new Error("Browser exception: "+JSON.stringify(exceptions.map(e=>e.exception?.description||e.text)));

socket.close();
console.log(JSON.stringify({
  sampleCount: 2401,
  finitePixels,
  darkRegions: await Promise.resolve(true),
  markerBefore,
  markerAfter,
  projectRoundTripMaxDelta: maxRoundTripDelta,
  continuousProjectRoundTrip: true,
  gapInspectionAndRecovery: true,
  pixelTraceRoiAndFigures: true,
  timingPreviewAndUndo: true,
  linkedMapComparison: true,
  screenshots: ["00-welcome","01-import-data","02-signal-preparation","03-reconstruction","04-map-analysis","05-timing-preview","06-linked-analysis","07-laptop"],
}, null, 2));
