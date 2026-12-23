# Architecture and extension model

## Design goal

The application separates four concerns:

```text
Import → Preparation → Reconstruction → Analysis
```

A new reconstruction model should not require rewriting the other three stages.

## Modules

### Import

- `src/csv.js` — HappyMeasure `single-v2` parser
- `src/importing.js` — generic delimited-table inspection and canonicalization

Output: sorted time array + named signal arrays + metadata.

### Preparation

- `src/preparation.js`

Output: prepared signal, baseline and normalized preparation configuration.

### Reconstruction

- `src/reconstruction.js` — reconstruction strategy implementations and timing semantics
- `src/registration.js` — geometry-driven registration recommendation
- `src/step_tracking.js` — optional constrained time shifts in acquisition order
- `src/continuous.js` — validation, time bins, coverage and resolution comparisons
- `src/line_registration.js` — line cadence, return matching and drift estimation
- `src/line_controls.js` — line-specific controls, overlays and diagnostics
- `src/inspection.js`, `src/coverage.js` — one-based pixel readouts and exact sample membership
- `src/registration_tools.js` — timing controls, view navigation and registration undo
- `src/pixel_workbench.js`, `src/window_preview.js` — transient timing comparisons and prepared-sample display

Current strategies are `dual_offset_phase_window` and `continuous_line`. Both consume the original time array and prepared values. Only the timing estimators resample a trace.

Legacy Dual Offset remains only as a compatibility implementation for old projects and parity tests.

### Analysis

- `src/processing.js` — map-level processing and histogram
- `src/plotting.js` — scientific rendering primitives
- `src/interactive_plot.js` — trace and heatmap interaction controllers
- `src/exporting.js` — reproducibility/data/report exports

### Project persistence

- `src/project.js`

Owns `.hmmap` read/write, schemas and source SHA-256.

## Adding a future reconstruction strategy

A future strategy is appropriate when the acquisition cannot be represented honestly by the current constant-period raster lattice.

Examples may include:

- variable row periods;
- time-warped/accelerating scans;
- multiple raster segments;
- explicit XY-position trajectories;
- event-triggered acquisition.

The new strategy should:

1. have a distinct method identifier;
2. define and validate its own parameter schema;
3. consume the common prepared time/signal contract;
4. return the common map result contract:
   - rows;
   - columns;
   - values;
   - sample counts or an equivalent QC representation;
   - method-specific timing/diagnostics;
5. define scan orientation explicitly;
6. provide deterministic tests and scientific validation;
7. define project persistence without changing the meaning of existing v1–v4 fields;
8. expose UI controls only when that strategy is selected.

Do not force fundamentally different data into Phase Window by adding increasingly opaque exceptions. The strategy boundary should remain scientifically explicit.

## Display separation

Trace/map zoom, axis ranges, palette, color limits and legend visibility are UI state. They should not alter scientific arrays.

The timing preview runs the selected reconstruction method with translated start times. Its parameters, coverage and result live outside the committed application state. Only Apply writes the timing controls and triggers a regular reconstruction. The display-only gap interpolation is excluded from both sides of this comparison. The shell stores theme and panel width separately from projects.

The current `flip_y` field is persisted as display state.

## Offline boundary

Runtime code must remain browser-native and static. Any future dependency must be evaluated for:

- offline use;
- bundle size;
- deterministic scientific behavior;
- `file://` support;
- long-term maintainability.
