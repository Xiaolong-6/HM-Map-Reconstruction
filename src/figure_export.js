(function (root) {
  "use strict";
  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};

  function integer(value, low, high, name) {
    if (!Number.isInteger(value) || value < low || value > high) {
      throw new Error(name + " must be an integer from " + low + " to " + high + ".");
    }
    return value;
  }

  function checkSize(width, height) {
    integer(width, 480, 6000, "Width");
    integer(height, 480, 6000, "Height");
    if (width * height > 16000000) throw new Error("Choose a figure size of at most 16 megapixels.");
  }

  function colorTicks(min, max, count, custom) {
    if (!Number.isFinite(min) || !Number.isFinite(max) || !(max > min) || !Number.isFinite(max - min)) {
      throw new Error("Choose a finite color range with minimum below maximum.");
    }
    const explicit = String(custom || "").trim();
    let ticks;
    if (explicit) {
      ticks = explicit.split(/[,\s]+/).map(x => x ? Number(x) : NaN);
      if (ticks.length < 2 || ticks.length > 12) throw new Error("Enter 2 to 12 custom tick values.");
    } else {
      integer(count, 2, 12, "Tick count");
      ticks = Array.from({length: count}, (_, i) => i === count - 1 ? max : min + (max - min) * i / (count - 1));
    }
    if (ticks.some((t, i) => !Number.isFinite(t) || t < min || t > max || (i && t <= ticks[i-1]))) {
      throw new Error("Ticks must increase within the color range.");
    }
    return ticks;
  }

  // Keep small signals distinct when they sit on a large offset.
  function tickLabels(ticks) {
    for (let precision = 5; precision <= 17; precision++) {
      const labels = ticks.map(t => {
        const rounded = Number(t.toPrecision(precision));
        return rounded && (Math.abs(rounded) >= 1e5 || Math.abs(rounded) < 1e-3)
          ? rounded.toExponential().replace("e+", "e") : String(rounded);
      });
      if (new Set(labels).size === ticks.length) return labels;
    }
    throw new Error("Color tick values are too close.");
  }

  // Encode the scientific grid at native resolution. No gap filling, smoothing,
  // analysis viewport, or display-only estimate is involved.
  function mapPixels(values, rows, cols, options) {
    const {minimum, maximum, scale, missingColor, palette, inverted, flipY} = options;
    if (!(rows > 0 && cols > 0 && rows * cols === values.length && values.length <= 1000000)) {
      throw new Error("Invalid map dimensions.");
    }
    if (!/^#[\da-f]{6}$/i.test(missingColor)) throw new Error("Choose a missing-value color.");
    const missing = missingColor.slice(1).match(/../g).map(s => parseInt(s, 16));
    const stops = api.plotting.paletteStops(palette, inverted);
    const rgba = new Uint8ClampedArray(values.length * 4);
    let absent = 0;
    for (let i = 0; i < values.length; i++) {
      const out = api.plotting.heatmapDisplayIndex(i, rows, cols, flipY) * 4;
      const v = values[i] * scale;
      if (!Number.isFinite(v)) {
        rgba.set(missing, out);
        absent++;
      } else {
        const t = Math.min(1, Math.max(0, (v - minimum) / (maximum - minimum))) * (stops.length - 1);
        const j = Math.min(stops.length - 2, Math.floor(t));
        const f = t - j;
        for (let k = 0; k < 3; k++) rgba[out+k] = Math.round(stops[j][k]*(1-f)+stops[j+1][k]*f);
      }
      rgba[out+3] = 255;
    }
    if (absent === values.length) throw new Error("No finite processed values. Check the analysis settings.");
    return {rgba, absent, stops};
  }

  // Classic little-endian TIFF. One uncompressed, interleaved RGB strip,
  // 8 bits per channel, top-to-bottom rows and resolution in pixels/inch.
  function tiffBytes(rgba, width, height, dpi) {
    if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0 &&
          width * height <= 16000000 && rgba.length === width * height * 4)) {
      throw new Error("Invalid TIFF dimensions.");
    }
    integer(dpi, 36, 2400, "DPI");
    const count = 13;
    const bits = 8 + 2 + count * 12 + 4, resolution = bits + 6, pixels = resolution + 8;
    const bytes = new Uint8Array(pixels + width * height * 3);
    const view = new DataView(bytes.buffer);
    const u16 = (p, n) => view.setUint16(p, n, true);
    const u32 = (p, n) => view.setUint32(p, n, true);
    u16(0, 0x4949); u16(2, 42); u32(4, 8); u16(8, count);
    let pos = 10;
    function tag(id, type, value, n = 1) {
      u16(pos, id); u16(pos+2, type); u32(pos+4, n); u32(pos+8, value);
      pos += 12;
    }
    tag(256,4,width); tag(257,4,height); tag(258,3,bits,3);
    tag(259,3,1); tag(262,3,2); tag(273,4,pixels); tag(277,3,3);
    tag(278,4,height); tag(279,4,width*height*3);
    tag(282,5,resolution); tag(283,5,resolution); tag(284,3,1); tag(296,3,2);
    u16(bits,8); u16(bits+2,8); u16(bits+4,8);
    u32(resolution,dpi); u32(resolution+4,1);
    for (let i = 0, j = pixels; i < rgba.length; i += 4) {
      bytes[j++] = rgba[i]; bytes[j++] = rgba[i+1]; bytes[j++] = rgba[i+2];
    }
    return bytes;
  }

  // Replace the browser's default PNG resolution with a single pHYs chunk.
  function pngWithDpi(bytes, dpi) {
    integer(dpi, 36, 2400, "DPI");
    const chunk = new Uint8Array(21), v = new DataView(chunk.buffer);
    const ppm = Math.round(dpi / 0.0254);
    v.setUint32(0, 9); v.setUint32(4, 0x70485973);
    v.setUint32(8, ppm); v.setUint32(12, ppm); chunk[16] = 1;
    let crc = -1;
    for (const byte of chunk.subarray(4, 17)) {
      crc ^= byte;
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    v.setUint32(17, ~crc);
    const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const parts = [bytes.subarray(0, 33), chunk];
    for (let p = 33; p < bytes.length;) {
      const next = p + 12 + source.getUint32(p);
      if (source.getUint32(p+4) !== 0x70485973) parts.push(bytes.subarray(p, next));
      p = next;
    }
    return new Blob(parts, {type:"image/png"});
  }

  function xml(s) {
    return String(s).replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"})[ch]);
  }

  // Tile exceptionally long single-row / single-column maps so no one canvas
  // exceeds the browser's image dimension limit. The embedded PNGs are local.
  function rasterTiles(rgba, rows, cols) {
    const canvas = document.createElement("canvas");
    const result = [];
    for (let r = 0; r < rows; r += 8192) {
      for (let c = 0; c < cols; c += 8192) {
        const w = canvas.width = Math.min(8192, cols-c);
        const h = canvas.height = Math.min(8192, rows-r);
        const ctx = canvas.getContext("2d");
        const image = ctx.createImageData(w, h);
        for (let y = 0; y < h; y++) {
          const offset = ((y+r)*cols+c)*4;
          image.data.set(rgba.subarray(offset, offset+w*4), y*w*4);
        }
        ctx.putImageData(image, 0, 0);
        result.push({x:c/cols,y:r/rows,w:w/cols,h:h/rows,url:canvas.toDataURL("image/png")});
      }
    }
    return result;
  }

  function axisTicks(size, extent, reverse, intervals) {
    if (extent) {
      const values = Array.from({length: intervals+1}, (_, i) => extent * i / intervals);
      return tickLabels(values).map((text, i) => ({text, fraction: (reverse ? intervals-i : i)/intervals}));
    }
    const n = Math.min(size - 1, intervals);
    return Array.from({length:n+1}, (_, i) => {
      const k = n ? Math.round(i*(size-1)/n) : Math.floor((size-1)/2);
      const f = (k+0.5)/size;
      return {text:String(k+1), fraction:reverse ? 1-f : f};
    });
  }

  function figureSvg(rows, cols, opts, pixels, tiles) {
    const {width, height, title, label, minimum, maximum, axisUnit, flipY, ticks, missingColor} = opts;
    const font = Math.min(width, height)/44;
    const w = width/font, h = height/font;
    const mul = axisUnit === "µm" ? 1000 : axisUnit === "mm" ? 1 : 0;
    const xe = opts.widthMm * mul, ye = opts.heightMm * mul;
    const aspect = xe && ye ? xe/ye : cols/rows;
    const names = tickLabels(ticks);
    const left = 3.8 + (ye ? 0.62*Math.max(...tickLabels([0,ye/4,ye/2,ye*0.75,ye]).map(t=>t.length))
                           : 0.62*String(rows).length);
    const right = 7 + 0.63*Math.max(...names.map(t => t.length));
    const top = title ? 4.1 : 1.8, bottom = pixels.absent ? 7.3 : 5.3;
    const availableW = w - left - right, availableH = h - top - bottom;
    if (availableW < 5) throw new Error("Increase the width to fit the tick labels.");
    const plotW = Math.min(availableW, availableH * aspect), plotH = plotW/aspect;
    const x = left + (availableW-plotW)/2, y = top + (availableH-plotH)/2;
    const barX = x + plotW + 2.2, barH = Math.max(plotH, Math.min(availableH, 22));
    const barY = top + (availableH-barH)/2, barW = 1.22;
    const out = [
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${w} ${h}">`,
      `<title>${xml(title || label || "Processed map")}</title>`,
      `<desc>Full ${rows} × ${cols} processed grid, ${pixels.absent} missing bins, no gap interpolation.</desc>`,
      '<rect width="100%" height="100%" fill="white"/>',
      '<defs><linearGradient id="colorbar" x1="0%" y1="100%" x2="0%" y2="0%">',
      ...pixels.stops.map((rgb, i) => `<stop offset="${i/(pixels.stops.length-1)}" stop-color="rgb(${rgb.join(",")})"/>`),
      '</linearGradient></defs>',
      '<g fill="#172333" font-family="Inter, system-ui, sans-serif">',
    ];
    function text(x, y, value, anchor="middle", size=1, rotate=false, bold=false) {
      // Avoid subpixel font sizes in SVG viewers that round before scaling.
      const transform = `translate(${x} ${y}) ${rotate ? "rotate(-90)" : ""} scale(.03125)`;
      out.push(`<text transform="${transform}" text-anchor="${anchor}" font-size="${32*size}" font-weight="${bold ? 600 : 400}">${xml(value)}</text>`);
    }
    function box(x, y, w, h, fill) {
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="#273344" stroke-width=".065"/>`);
    }
    function tick(x, y, dx, dy) {
      out.push(`<path d="M${x} ${y}l${dx} ${dy}" stroke="#273344" stroke-width=".07"/>`);
    }
    if (title) text(w/2, 2.3, title, "middle", Math.min(1.48,(w-3)/title.length/0.85),false,true);
    for (const tile of tiles) {
      out.push(`<image x="${x+tile.x*plotW}" y="${y+tile.y*plotH}" width="${plotW*tile.w}" height="${plotH*tile.h}" preserveAspectRatio="none" style="image-rendering:pixelated" xlink:href="${tile.url}"/>`);
    }
    box(x,y,plotW,plotH,"none");
    const density = plotW > 22 ? 4 : plotW > 11 ? 2 : 1;
    const xs = axisTicks(cols, xe, false, density);
    const ys = axisTicks(rows, ye, flipY, plotH > 10 ? 4 : plotH > 5 ? 2 : 1);
    for (const a of xs) {
      const pos = x + a.fraction*plotW;
      tick(pos,y+plotH,0,.4);
      text(pos,y+plotH+1.6,a.text);
    }
    for (const a of ys) {
      const pos = y + a.fraction*plotH;
      tick(x,pos,-.4,0);
      text(x-.7,pos+.34,a.text,"end");
    }
    text(x+plotW/2,y+plotH+3.7,xe ? "X / "+axisUnit : "Column","middle",1.14);
    text(x-left+1.8,y+plotH/2,ye ? "Y / "+axisUnit : "Row","middle",1.14,true);
    box(barX,barY,barW,barH,"url(#colorbar)");
    let prev = Infinity;
    ticks.forEach((v, i) => {
      const pos = barY+barH*(1-(v-minimum)/(maximum-minimum));
      if (prev-pos < 1.3) throw new Error("Ticks overlap. Reduce their count or increase their spacing.");
      prev = pos;
      tick(barX+barW,pos,.4,0);
      text(barX+barW+.7,pos+.34,names[i],"start");
    });
    if (label) text(barX+right-3.5,barY+barH/2,label,"middle",Math.min(1.14,availableH/label.length/0.76),true);
    if (pixels.absent) {
      box(x,h-2.2,.9,.9,missingColor);
      text(x+1.3,h-1.42,"Missing ("+pixels.absent+")","start",.93);
    }
    out.push("</g></svg>");
    return out.join("\n");
  }

  async function encodeFigure(svg, image, {format, width, height, dpi}) {
    if (format === "svg") return svg;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    try {
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, 0, 0, width, height);
      if (format === "tiff") {
        const {data} = ctx.getImageData(0,0,width,height);
        return new Blob([tiffBytes(data,width,height,dpi)], {type:"image/tiff"});
      }
      const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (!png) throw new Error("Cannot encode this image size. Reduce the figure dimensions.");
      return pngWithDpi(new Uint8Array(await png.arrayBuffer()),dpi);
    } finally {
      canvas.width = canvas.height = 1;
    }
  }

  function create({state, displayUnit, mapOptions, downloadBlob, sourceStem}) {
    const trigger = document.createElement("button");
    trigger.id = "export-figure-button";
    trigger.type = "button";
    trigger.className = "secondary-button";
    trigger.textContent = "Figure · PNG / SVG / TIFF";
    const processed = document.getElementById("export-processed-button");
    processed.before(trigger);
    const sync = () => { trigger.disabled = processed.disabled; };
    new MutationObserver(sync).observe(processed,{attributes:true,attributeFilter:["disabled"]});
    sync();

    const dialog = document.createElement("dialog");
    dialog.id = "figure-dialog";
    dialog.setAttribute("aria-labelledby","figure-heading");
    dialog.innerHTML = `
      <header><h2 id="figure-heading">Export scientific figure</h2>
      <button type="button" class="secondary-button" id="figure-close">Close</button></header>
      <div class="figure-body">
        <div class="figure-proof">
          <img id="figure-preview" alt="Preview of full processed map" hidden>
          <p class="hint" id="figure-caption"></p>
        </div>
        <div class="figure-tools">
          <label class="field">Figure title<input id="figure-title" type="text" maxlength="70" placeholder="Optional"></label>
          <label class="field">Colorbar label<input id="figure-label" type="text" maxlength="55"></label>
          <div class="two-column">
            <label class="field"><span id="figure-min-label">Minimum</span><input id="figure-min" type="number" step="any"></label>
            <label class="field"><span id="figure-max-label">Maximum</span><input id="figure-max" type="number" step="any"></label>
            <label class="field">Colorbar ticks<input id="figure-ticks" type="number" value="5" min="2" max="12"></label>
            <label class="field">Missing color<input id="figure-missing" type="color" value="#dce3ec"></label>
          </div>
          <label class="field">Custom ticks<input id="figure-custom-ticks" type="text" maxlength="260" placeholder="Optional, comma-separated"></label>
          <div class="figure-rule"></div>
          <div class="two-column">
            <label class="field">Width (px)<input id="figure-width" type="number" min="480" max="6000" value="2400"></label>
            <label class="field">Height (px)<input id="figure-height" type="number" min="480" max="6000" value="1800"></label>
            <label class="field">File type<select id="figure-format"><option value="png">PNG</option><option value="svg">SVG</option><option value="tiff">TIFF</option></select></label>
            <label class="field">Print DPI<input id="figure-dpi" type="number" min="36" max="2400" value="300"></label>
          </div>
          <div id="figure-status" role="status" aria-live="polite"></div>
          <button type="button" id="figure-save" class="primary-button">Download figure</button>
        </div>
      </div>`;
    document.body.appendChild(dialog);
    const field = name => dialog.querySelector("#figure-"+name);
    const number = name => field(name).valueAsNumber;
    const preview = field("preview"), save = field("save");
    let timer, url, current, generation = 0;
    function status(message,error=false) {
      field("status").textContent = message;
      field("status").classList.toggle("error",error);
    }
    function clear() {
      generation++;
      clearTimeout(timer);
      current = null;
      save.disabled = true;
      preview.hidden = true;
      preview.removeAttribute("src");
      if (url) URL.revokeObjectURL(url);
      url = null;
    }
    async function render() {
      const id = generation;
      try {
        const {rows,cols} = state.reconstruction;
        const display = displayUnit();
        const width = number("width"), height = number("height");
        checkSize(width,height);
        const format = field("format").value;
        const dpi = format === "svg" ? null : integer(number("dpi"),36,2400,"DPI");
        const minimum = number("min"), maximum = number("max");
        const ticks = colorTicks(minimum,maximum,number("ticks"),field("custom-ticks").value);
        const options = {
          ...mapOptions(display,state.colorLimits), scale:display.scale, width,height,format,dpi,
          minimum,maximum,ticks,missingColor:field("missing").value,
          title:field("title").value.trim(), label:field("label").value.trim(),
        };
        const pixels = mapPixels(state.processed.values,rows,cols,options);
        const tiles = rasterTiles(pixels.rgba,rows,cols);
        const markup = figureSvg(rows,cols,options,pixels,tiles);
        const svg = new Blob([markup],{type:"image/svg+xml;charset=utf-8"});
        url = URL.createObjectURL(svg);
        preview.src = url;
        await preview.decode();
        if (id !== generation) return;
        current = {svg,options};
        preview.hidden = false;
        save.disabled = false;
        save.textContent = "Download "+format.toUpperCase();
        const size = dpi ? (25.4*width/dpi).toFixed(1)+" × "+(25.4*height/dpi).toFixed(1)+" mm at "+dpi+" DPI"
          : "Editable vector labels and axes with an embedded PNG grid.";
        status(size);
      } catch (error) {
        if (id === generation) status(error.message || String(error),true);
      }
    }
    function refresh() {
      clear();
      status("Preparing preview…");
      field("ticks").disabled = !!field("custom-ticks").value.trim();
      field("dpi").disabled = field("format").value === "svg";
      timer = setTimeout(render,110);
    }
    trigger.addEventListener("click", () => {
      if (!state.reconstruction || !state.processed || !state.colorLimits) return;
      const display = displayUnit();
      const options = mapOptions(display,state.colorLimits);
      const {rows, cols} = state.reconstruction;
      field("caption").textContent = rows+" × "+cols+" processed bins · Full map · No gap interpolation";
      field("title").value = "";
      field("label").value = display.axisLabel;
      field("min").value = String(state.colorLimits.minimum*display.scale);
      field("max").value = String(state.colorLimits.maximum*display.scale);
      field("custom-ticks").value = "";
      field("min-label").textContent = "Min"+(display.unit ? " ("+display.unit+")" : "");
      field("max-label").textContent = "Max"+(display.unit ? " ("+display.unit+")" : "");
      field("missing").value = /^#[\da-f]{6}$/i.test(options.missingColor) ? options.missingColor : "#dce3ec";
      dialog.showModal();
      refresh();
    });
    dialog.addEventListener("input",refresh);
    dialog.addEventListener("close",clear);
    field("close").addEventListener("click",()=>dialog.close());
    save.addEventListener("click",async () => {
      if (!current) return;
      const id = generation;
      const {svg,options} = current;
      save.disabled = true;
      try {
        const blob = await encodeFigure(svg,preview,options);
        if (id !== generation) return;
        downloadBlob(blob,sourceStem()+"_figure."+options.format);
        status("Downloaded "+options.format.toUpperCase()+" · "+options.width+" × "+options.height+" px");
      } catch (error) {
        if (id === generation) status(error.message || String(error),true);
      } finally {
        if (id === generation) save.disabled = false;
      }
    });
  }

  api.figureExport = Object.freeze({create, checkSize, colorTicks, tickLabels, mapPixels,
    axisTicks, figureSvg, tiffBytes, pngWithDpi});
})(typeof window !== "undefined" ? window : globalThis);
