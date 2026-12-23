(function (root) {
  "use strict";

  const api = root.MapReconstructionWeb = root.MapReconstructionWeb || {};

  class TracePlotController {
    constructor(canvas, options) {
      this.canvas = canvas;
      this.options = options || {};
      this.timeS = null;
      this.series = [];
      this.config = {};
      this.view = null;
      this.drag = null;
      this.regionDrawMode = false;
      this.temporaryRegion = null;
      this._bind();
    }

    _bind() {
      this.canvas.addEventListener("wheel", event => this._wheel(event), { passive: false });
      this.canvas.addEventListener("pointerdown", event => this._pointerDown(event));
      this.canvas.addEventListener("pointermove", event => this._pointerMove(event));
      this.canvas.addEventListener("pointerup", event => this._pointerUp(event));
      this.canvas.addEventListener("pointercancel", event => this._pointerUp(event));
      this.canvas.addEventListener("dblclick", event => {
        event.preventDefault();
        this.autoscale();
      });
    }

    setData(timeS, series, config) {
      this.timeS = timeS || null;
      this.series = series || [];
      this.config = config || {};
      this.draw();
    }

    setRegionDrawMode(enabled) {
      if (!enabled && this.drag?.type==="region") {
        try { this.canvas.releasePointerCapture(this.drag.pointerId); } catch {}
        this.drag=null;
      }
      this.regionDrawMode = Boolean(enabled);
      this.temporaryRegion = null;
      this.canvas.classList.toggle("region-draw-mode", this.regionDrawMode);
      this.canvas.style.cursor=enabled ? "crosshair" : "grab";
      this.options.onDrawing?.(this.regionDrawMode);
      this.draw();
    }

    autoscale() {
      this.view = null;
      this.draw();
      this._notifyView();
    }

    fitY() {
      const current=this.resolvedView();
      if (!current) return;
      this.setView(api.plotting.fitVisibleY(this.timeS,this.series,current.xMin,current.xMax));
    }

    fullX() {
      const viewport = this._viewport();
      if (!viewport) return;
      this.view = Object.assign({}, this.view || {}, {
        xMin: viewport.data.xMin,
        xMax: viewport.data.xMax,
      });
      this.draw();
      this._notifyView();
    }

    setView(view) {
      if (!view) {
        this.autoscale();
        return;
      }
      const next = {};
      for (const key of ["xMin","xMax","yMin","yMax"]) {
        if (Number.isFinite(Number(view[key]))) next[key] = Number(view[key]);
      }
      if (
        ("xMin" in next || "xMax" in next) &&
        !(Number.isFinite(next.xMin) && Number.isFinite(next.xMax) && next.xMin < next.xMax)
      ) throw new Error("X axis minimum must be less than maximum.");
      if (
        ("yMin" in next || "yMax" in next) &&
        !(Number.isFinite(next.yMin) && Number.isFinite(next.yMax) && next.yMin < next.yMax)
      ) throw new Error("Y axis minimum must be less than maximum.");
      this.view = Object.freeze(next);
      this.draw();
      this._notifyView();
    }

    resolvedView() {
      const viewport = this._viewport();
      return viewport ? Object.freeze({
        xMin: viewport.xMin, xMax: viewport.xMax,
        yMin: viewport.yMin, yMax: viewport.yMax,
      }) : null;
    }

    draw() {
      if (!this.timeS || !this.timeS.length || !this.series.length) {
        api.plotting.clearCanvas(this.canvas);
        return null;
      }
      const regions = Array.from(this.config.regions || []);
      if (this.temporaryRegion) regions.push(this.temporaryRegion);
      return api.plotting.drawTraces(this.canvas, this.timeS, this.series, {
        yLabel: this.config.yLabel,
        view: this.view,
        markers: this.config.markers || [],
        lineWindows: this.config.lineWindows,
        regions,
      });
    }

    _viewport() {
      if (!this.timeS || !this.timeS.length || !this.series.length) return null;
      return api.plotting.traceViewport(
        this.canvas.clientWidth,
        this.canvas.clientHeight,
        this.timeS,
        this.series,
        this.view,
      );
    }

    _position(event) {
      const rect = this.canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }

    _inside(position, viewport) {
      return position.x >= viewport.left && position.x <= viewport.right &&
        position.y >= viewport.top && position.y <= viewport.bottom;
    }

    _nearestMarker(position, viewport) {
      if (this.config.lineWindows && position.y < viewport.top) {
        if (position.y < viewport.top - 23 || position.y > viewport.top - 5) return null;
        const boxes = api.plotting.lineMarkerLabels(
          this.canvas.getContext("2d"), viewport, this.config.markers || [],
        );
        const box = boxes.find(item => position.x >= item.left && position.x <= item.left + item.width);
        return box ? box.marker : null;
      }
      let best = null;
      for (const marker of this.config.markers || []) {
        const value = Number(marker.value);
        if (!Number.isFinite(value)) continue;
        const px = api.plotting.xToPixel(value, viewport);
        const distance = Math.abs(px - position.x);
        if (distance <= 10 && (!best || distance < best.distance)) best = { marker, distance };
      }
      return best && best.marker;
    }

    _wheel(event) {
      const viewport = this._viewport();
      if (!viewport) return;
      const position = this._position(event);
      if (!this._inside(position, viewport)) return;
      event.preventDefault();
      const factor = Math.exp(Math.max(-2, Math.min(2, event.deltaY * 0.0015)));
      const current = this.resolvedView();
      if (event.shiftKey) {
        const anchor = api.plotting.pixelToY(position.y, viewport);
        this.view = Object.freeze(Object.assign({}, current, {
          yMin: anchor + (current.yMin - anchor) * factor,
          yMax: anchor + (current.yMax - anchor) * factor,
        }));
      } else {
        const anchor = api.plotting.pixelToX(position.x, viewport);
        this.view = Object.freeze(Object.assign({}, current, {
          xMin: anchor + (current.xMin - anchor) * factor,
          xMax: anchor + (current.xMax - anchor) * factor,
        }));
      }
      this.draw();
      this._notifyView();
    }

    _pointerDown(event) {
      const viewport = this._viewport();
      if (!viewport) return;
      const position = this._position(event);
      const marker = this._nearestMarker(position, viewport);
      const onLabel = marker && this.config.lineWindows && position.y < viewport.top;
      if (!onLabel && !this._inside(position, viewport)) return;
      if (marker) {
        const dx = onLabel ? api.plotting.xToPixel(marker.value, viewport) - position.x : 0;
        this.drag = { type: "marker", markerId: marker.id, dx };
        this.canvas.setPointerCapture(event.pointerId);
        event.preventDefault();
        return;
      }

      if (this.regionDrawMode) {
        const start = api.plotting.pixelToX(position.x, viewport);
        this.drag = { type: "region", start, pointerId:event.pointerId };
        this.temporaryRegion = { start_s: start, end_s: start, color: "rgba(245,158,11,.22)" };
        this.canvas.setPointerCapture(event.pointerId);
        event.preventDefault();
        return;
      }

      this.drag = {
        type: "pan",
        startPosition: position,
        startView: this.resolvedView(),
      };
      this.canvas.setPointerCapture(event.pointerId);
      event.preventDefault();
    }

    _pointerMove(event) {
      const viewport = this._viewport();
      if (!viewport) return;
      const position = this._position(event);

      if (!this.drag) {
        this.canvas.style.cursor = this._nearestMarker(position, viewport) ? "ew-resize" : (this.regionDrawMode ? "crosshair" : "grab");
        return;
      }

      if (this.drag.type === "marker") {
        const value = Math.max(viewport.data.xMin, Math.min(viewport.data.xMax, api.plotting.pixelToX(position.x + this.drag.dx, viewport)));
        if (typeof this.options.onMarkerMove === "function") this.options.onMarkerMove(this.drag.markerId, value, false);
        return;
      }

      if (this.drag.type === "region") {
        const value = Math.max(viewport.data.xMin, Math.min(viewport.data.xMax, api.plotting.pixelToX(position.x, viewport)));
        this.temporaryRegion = {
          start_s: Math.min(this.drag.start, value),
          end_s: Math.max(this.drag.start, value),
          color: "rgba(245,158,11,.22)",
        };
        this.draw();
        return;
      }

      const start = this.drag.startView;
      const dx = position.x - this.drag.startPosition.x;
      const dy = position.y - this.drag.startPosition.y;
      const xShift = -dx / viewport.plotWidth * (start.xMax - start.xMin);
      const yShift = dy / viewport.plotHeight * (start.yMax - start.yMin);
      this.view = Object.freeze({
        xMin: start.xMin + xShift, xMax: start.xMax + xShift,
        yMin: start.yMin + yShift, yMax: start.yMax + yShift,
      });
      this.draw();
      this._notifyView();
    }

    _pointerUp(event) {
      if (!this.drag) return;
      const finished = this.drag;
      this.drag = null;
      try { this.canvas.releasePointerCapture(event.pointerId); } catch (_) {}

      if (finished.type === "marker") {
        const viewport = this._viewport();
        const position = this._position(event);
        if (viewport && typeof this.options.onMarkerMove === "function") {
          const value = Math.max(viewport.data.xMin, Math.min(viewport.data.xMax, api.plotting.pixelToX(position.x + finished.dx, viewport)));
          this.options.onMarkerMove(finished.markerId, value, true);
        }
      } else if (finished.type === "region") {
        const region = this.temporaryRegion;
        this.temporaryRegion = null;
        this.setRegionDrawMode(false);
        if (event.type!=="pointercancel" && region && region.end_s - region.start_s > 0 && typeof this.options.onRegionCreate === "function") {
          this.options.onRegionCreate(region.start_s, region.end_s);
        }
      }
      this.canvas.style.cursor = this.regionDrawMode ? "crosshair" : "grab";
    }

    _notifyView() {
      if (typeof this.options.onViewChange === "function") this.options.onViewChange(this.resolvedView());
    }
  }

  class HeatmapController {
    constructor(canvas,options){
      this.canvas=canvas;
      this.options=options||{};
      this.values=null;this.rows=0;this.cols=0;this.config={};this.view=null;this.drag=null;
      this._bind();
    }

    _bind(){
      this.canvas.addEventListener("wheel",event=>this._wheel(event),{passive:false});
      this.canvas.addEventListener("pointerdown",event=>this._pointerDown(event));
      this.canvas.addEventListener("pointermove",event=>this._pointerMove(event));
      this.canvas.addEventListener("pointerup",event=>this._pointerUp(event));
      this.canvas.addEventListener("pointercancel",event=>this._pointerUp(event));
      this.canvas.addEventListener("dblclick",event=>{event.preventDefault();this.reset();});
    }

    setData(values,rows,cols,config){
      const dimensionsChanged=rows!==this.rows||cols!==this.cols;
      this.values=values||null;this.rows=rows||0;this.cols=cols||0;this.config=config||{};
      if(dimensionsChanged)this.view=null;
      this.draw();
    }

    clear(){
      this.values=null;this.rows=0;this.cols=0;this.view=null;this.drag=null;
      api.plotting.clearCanvas(this.canvas);
    }

    reset(notify=true){
      this.view=null;this.draw();
      if(notify)this._notify();
    }

    setView(view,notify=true){
      this.view=view?this._clampView(view):null;
      this.draw();
      if(notify)this._notify();
    }

    resolvedView(){
      const viewport=this._viewport();
      return viewport?Object.freeze({xMin:viewport.xMin,xMax:viewport.xMax,yMin:viewport.yMin,yMax:viewport.yMax}):null;
    }

    draw(){
      if(!this.values||!this.rows||!this.cols){api.plotting.clearCanvas(this.canvas);return null;}
      const viewport=api.plotting.drawHeatmap(
        this.canvas,this.values,this.rows,this.cols,
        Object.assign({},this.config,{view:this.view}),
      );
      this.options.onDraw?.(viewport);
      return viewport;
    }

    _viewport(){
      if(!this.rows||!this.cols)return null;
      return api.plotting.heatmapViewport(
        this.canvas.clientWidth,this.canvas.clientHeight,this.rows,this.cols,this.view,this.config,
      );
    }

    _position(event){
      const rect=this.canvas.getBoundingClientRect();
      return {x:event.clientX-rect.left,y:event.clientY-rect.top};
    }

    _inside(position,viewport){
      return position.x>=viewport.left&&position.x<=viewport.right&&position.y>=viewport.top&&position.y<=viewport.bottom;
    }

    _clampAxis(min,max,fullMax){
      let span=Math.max(1,Math.min(fullMax,max-min));
      let low=min,high=low+span;
      if(low<0){high-=low;low=0;}
      if(high>fullMax){low-=high-fullMax;high=fullMax;}
      if(low<0)low=0;
      return [low,high];
    }

    _clampView(view){
      const x=this._clampAxis(Number(view.xMin),Number(view.xMax),this.cols);
      const y=this._clampAxis(Number(view.yMin),Number(view.yMax),this.rows);
      return Object.freeze({xMin:x[0],xMax:x[1],yMin:y[0],yMax:y[1]});
    }

    _wheel(event){
      const viewport=this._viewport();
      if(!viewport)return;
      const position=this._position(event);
      if(!this._inside(position,viewport))return;
      event.preventDefault();
      const current=this.resolvedView();
      const anchor=api.plotting.mapPixelToData(position.x,position.y,viewport);
      const factor=Math.exp(Math.max(-1.2,Math.min(1.2,event.deltaY*0.0014)));
      this.view=this._clampView({
        xMin:anchor.x+(current.xMin-anchor.x)*factor,
        xMax:anchor.x+(current.xMax-anchor.x)*factor,
        yMin:anchor.y+(current.yMin-anchor.y)*factor,
        yMax:anchor.y+(current.yMax-anchor.y)*factor,
      });
      this.draw();this._notify();
    }

    _pointerDown(event){
      const viewport=this._viewport();
      if(!viewport)return;
      const position=this._position(event);
      if(!this._inside(position,viewport))return;
      this.drag={position,startView:this.resolvedView()};
      this.canvas.setPointerCapture(event.pointerId);
      this.canvas.style.cursor="grabbing";
      event.preventDefault();
    }

    _pointerMove(event){
      if(!this.drag){this.canvas.style.cursor="grab";return;}
      const viewport=this._viewport();
      if(!viewport)return;
      const position=this._position(event);
      const start=this.drag.startView;
      const dx=position.x-this.drag.position.x,dy=position.y-this.drag.position.y;
      const xShift=-dx/viewport.plotWidth*(start.xMax-start.xMin);
      const yShift=-dy/viewport.plotHeight*(start.yMax-start.yMin);
      this.view=this._clampView({
        xMin:start.xMin+xShift,xMax:start.xMax+xShift,
        yMin:start.yMin+yShift,yMax:start.yMax+yShift,
      });
      this.draw();this._notify();
    }

    cellAt(event){
      const pos=this._position(event), view=this._viewport();
      if(!view || !this._inside(pos,view))return null;
      const point=api.plotting.mapPixelToData(pos.x,pos.y,view);
      const row=Math.min(this.rows-1,Math.floor(point.y));
      const col=Math.min(this.cols-1,Math.floor(point.x));
      return {row:this.config.flipY?this.rows-1-row:row,col};
    }

    _pointerUp(event){
      if(!this.drag)return;
      const down=this.drag.position;
      this.drag=null;
      try{this.canvas.releasePointerCapture(event.pointerId);}catch(_){}
      this.canvas.style.cursor="grab";
      if(event.type==="pointerup" && this.options.onCellClick){
        const pos=this._position(event),cell=this.cellAt(event);
        if(!cell || Math.hypot(pos.x-down.x,pos.y-down.y)>3)return;
        this.options.onCellClick(cell.row,cell.col);
      }
    }

    _notify(){
      if(typeof this.options.onViewChange==="function")this.options.onViewChange(this.resolvedView());
    }
  }

  api.interactivePlot = Object.freeze({ TracePlotController, HeatmapController });
})(typeof window !== "undefined" ? window : globalThis);
