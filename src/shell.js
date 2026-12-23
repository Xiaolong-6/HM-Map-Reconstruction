(function (root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};
  const get = id => document.getElementById(id);
  const html = document.documentElement;
  let model;

  // Offline file URLs and privacy modes may deny access to storage.
  function read(key) {
    try { return root.localStorage.getItem("hm-map." + key); }
    catch { return null; }
  }
  function save(key, value) {
    try { root.localStorage.setItem("hm-map." + key, String(value)); }
    catch { /* The preference still applies for this session. */ }
  }

  function buildHeader() {
    const header = document.querySelector(".topbar");
    header.insertAdjacentHTML("afterbegin", `
      <div class="brand">
        <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
          <rect width="32" height="32" rx="8" fill="#285de1"/>
          <path fill="#fff" d="M7 6h4v8h10V6h4v20h-4v-8H11v8H7z"/>
          <path fill="#73e8d1" d="M14 6h4v4h-4zm0 16h4v4h-4z"/>
        </svg>
        HM Map
      </div>`);
    const labels = ["Import", "Signal", "Rebuild", "Analysis"];
    document.querySelectorAll(".stage-button").forEach((button, index) => {
      button.setAttribute("aria-label", button.textContent.trim());
      button.querySelector("span").className = "step-name";
      button.firstChild.remove();
      button.insertAdjacentHTML("afterbegin", '<span class="step-index">' + (index + 1) + '</span>');
      button.insertAdjacentHTML("beforeend", '<span class="step-short">' + labels[index] + '</span>');
    });
    header.insertAdjacentHTML("beforeend", `
      <select id="theme-select" aria-label="Color theme" title="Color theme">
        <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
      </select>`);
    const system = root.matchMedia("(prefers-color-scheme: dark)");
    const picker = get("theme-select");
    const saved = read("theme");
    picker.value = ["light","dark"].includes(saved) ? saved : "system";
    function apply() {
      html.dataset.theme = picker.value === "system" ? (system.matches ? "dark" : "light") : picker.value;
    }
    picker.addEventListener("change", () => { apply(); save("theme", picker.value); });
    system.addEventListener("change", apply);
    apply();
  }

  function resizeControls(renderAnalysis) {
    const min = 304, initial = 340;
    const max = () => Math.min(440, Math.max(initial, root.innerWidth - 740));
    let preferred = Number(read("sidebar")) || initial;
    const handles = [];
    let pending = 0;
    function resize(width, persist = false) {
      const current = Math.max(min, Math.min(Math.round(width), max()));
      if (persist) save("sidebar", preferred = current);
      html.style.setProperty("--sidebar-width", current + "px");
      for (const handle of handles) {
        handle.setAttribute("aria-valuenow", current);
        handle.setAttribute("aria-valuetext", current + " pixels");
        handle.setAttribute("aria-valuemax", max());
      }
      if (!pending && model.activeStage === 4) {
        pending = root.requestAnimationFrame(() => {
          pending = 0;
          if (model.activeStage === 4) renderAnalysis();
        });
      }
    }
    for (const stage of document.querySelectorAll(".stage")) {
      const handle = document.createElement("div");
      handle.className = "panel-resizer";
      handle.tabIndex = 0;
      handle.title = "Drag or use arrow keys to resize controls. Double-click to reset.";
      handle.setAttribute("role", "separator");
      handle.setAttribute("aria-orientation", "vertical");
      handle.setAttribute("aria-label", "Resize controls");
      handle.setAttribute("aria-valuemin", min);
      handles.push(handle);
      stage.append(handle);
      const width = () => Number(handle.getAttribute("aria-valuenow"));
      let origin;
      handle.onpointerdown = e => {
        if (e.button !== 0 || !e.isPrimary) return;
        origin = e.clientX - width();
        handle.setPointerCapture(e.pointerId);
        handle.classList.add("resizing");
      };
      handle.onpointermove = e => {
        if (handle.hasPointerCapture(e.pointerId)) resize(e.clientX - origin);
      };
      handle.onlostpointercapture = () => {
        handle.classList.remove("resizing");
        resize(width(), true);
      };
      handle.ondblclick = () => resize(initial, true);
      handle.onkeydown = e => {
        const step = e.shiftKey ? 32 : 8;
        const next = {ArrowLeft:width()-step, ArrowRight:width()+step, Home:min, End:max(), Enter:initial};
        if (!Object.hasOwn(next, e.key)) return;
        e.preventDefault();
        resize(next[e.key], true);
      };
    }
    resize(preferred);
    root.addEventListener("resize", () => resize(preferred));
  }

  function importActions() {
    const drop = get("import-drop-zone");
    drop.setAttribute("role", "button");
    drop.textContent = "Drop data or a .hmmap project here";
    drop.onclick = () => get("open-data-button").click();
    get("continue-preparation-button").insertAdjacentHTML("afterend", `
      <button type="button" class="secondary-button" id="quick-reconstruct" hidden>Go straight to Reconstruction →</button>`);
    get("quick-reconstruct").onclick = () => document.querySelector('.stage-button[data-stage="3"]').click();

    // Reuse the sidebar file pickers and importer, including generic-table mapping.
    get("import-preview").insertAdjacentHTML("afterend", `
      <div id="import-welcome">
        <svg aria-hidden="true" width="206" height="82" viewBox="0 0 206 82">
          <path d="M0 42h206" stroke="var(--input-border)" stroke-dasharray="3 4"/>
          <g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.4">
            <path d="M2 42h10l4-7 4 14 5-7h9l5-25 5 54 6-29h10l4-18 5 34 4-16h10l5-27 6 55 5-28h11"/>
            <path d="M122 37l5 5-5 5"/>
          </g>
          <g fill="currentColor">
            <path opacity=".2" d="M143 12h13v13h-13zm51 0h12v13h-12zm-51 51h13v13h-13zm51 0h12v13h-12z"/>
            <path opacity=".45" d="M160 12h13v13h-13zm17 0h13v13h-13zm-34 17h13v13h-13zm51 0h12v13h-12zm-51 17h13v13h-13zm51 0h12v13h-12zm-34 17h13v13h-13zm17 0h13v13h-13z"/>
            <path d="M160 29h13v13h-13zm17 0h13v13h-13zm-17 17h13v13h-13zm17 0h13v13h-13z"/>
          </g>
        </svg>
        <h3>Drop a measurement or project here</h3>
        <p>CSV, TSV, TXT, DAT or .hmmap</p>
        <div class="file-actions">
          <button type="button" class="file-picker" id="welcome-data">Open data</button>
          <button type="button" class="file-picker secondary-picker" id="welcome-project">Open project</button>
        </div>
      </div>`);
    const welcome = get("import-welcome");
    get("welcome-data").onclick = () => get("open-data-button").click();
    get("welcome-project").onclick = () => get("open-project-button").click();
    welcome.ondragover = e => { e.preventDefault(); welcome.classList.add("dragging"); };
    welcome.ondragleave = () => welcome.classList.remove("dragging");
    welcome.ondrop = e => {
      e.preventDefault();
      welcome.classList.remove("dragging");
      drop.dispatchEvent(new DragEvent("drop", {dataTransfer:e.dataTransfer}));
    };
  }

  function update() {
    if (!model) return;
    get("quick-reconstruct").hidden = !model.prepared || !!model.pendingImport;
  }
  function init({ state, renderAnalysis }) {
    model = state;
    buildHeader();
    importActions();
    resizeControls(renderAnalysis);
    update();
  }
  api.shell = Object.freeze({init, update});
})(window);
