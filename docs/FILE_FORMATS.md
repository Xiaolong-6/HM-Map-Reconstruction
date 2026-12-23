# File formats and compatibility

## HappyMeasure single-v2 CSV

The Web application auto-detects HappyMeasure `single-v2` exports.

Required scientific content:

- `Elapsed_s`;
- one or more numeric signal columns.

The parser:

- accepts UTF-8 BOM;
- reads metadata JSON;
- requires unique headers;
- requires finite numeric values;
- sorts stably by time.

Combined HappyMeasure exports are not treated as the canonical single-source reconstruction input.

## Generic delimited input

Accepted delimiter families:

- comma;
- tab;
- semicolon;
- whitespace.

Blank lines and lines beginning with `#` or `//` are ignored during generic-table inspection.

The first retained row is interpreted as a header when any cell is non-numeric. Otherwise names `Column_1`, `Column_2`, ... are generated.

### Time mapping

Time can be:

- taken from a selected numeric column and multiplied into seconds; or
- generated from sample index and a positive sample interval.

### Signal mapping

One or more signal columns can be selected.

Rows are retained only when time and all selected signals are finite. The canonicalized metadata records:

- original row count;
- retained row count;
- dropped row count;
- original time column;
- imported signal columns;
- delimiter.

After canonicalization, the scientific pipeline sees the same time/signal contract as a HappyMeasure `single-v2` source.

## .hmmap project container

`.hmmap` is a ZIP container with:

```text
project.json
source/raw_timeseries.csv
```

The source bytes are embedded and protected by SHA-256 stored in `project.json`.

The Web loader:

1. reads the ZIP central directory;
2. extracts `project.json` and the embedded source;
3. validates the project schema and values;
4. verifies source SHA-256;
5. parses the embedded CSV;
6. restores preparation, registration, processing and display state.

Stored and DEFLATE-compressed ZIP entries are readable. The Web writer produces a deterministic stored ZIP for the selected registration method.

## Project schemas

### v1 — `map-reconstruction-project-v1`

Historical Legacy Dual Offset project.

Readable for compatibility. The current UI does not expose Legacy Dual Offset for new reconstruction. On open, legacy registration is converted to the current Phase Window representation.

### v2 — `map-reconstruction-project-v2`

Phase Window project with default Signal Preparation.

This is the normal schema for new Phase Window projects when preparation remains at its default state.

### v3 — `map-reconstruction-project-v3`

Project with persisted non-default Signal Preparation.

v3 contains both the reconstruction/map-processing state and preparation state required to reproduce the prepared signal.

### v4 — `map-reconstruction-project-v4`

Reserved for `registration.method = continuous_line`. The geometry stores rows, columns, same-direction orientation, first-row direction, aggregation, nullable width_mm and height_mm, and axis_unit (px, mm or µm). Registration stores start_s, period_s, active_s, drift_mode and offsets_s in acquisition order. The offsets array contains one finite value per row. Fixed mode stores all zeros. The loader rejects overlapping intervals, missing offsets and incompatible schema/method pairs.

Preparation is always included. Reopening applies the saved offsets directly without running the estimator. This version requires a v4-capable reader. The historical Python reference covers the older project formats.

### v5 — `map-reconstruction-project-v5`

This version requires `dual_offset_phase_window` and stores preparation and fixed timing together with `registration.step_offsets_s`. This array contains one finite correction in seconds per pixel, indexed by row and acquisition-order column before orientation. The reader validates all shifts, spacing and row bounds. The schema allows absolute shifts up to 0.45 point periods and within-row changes up to 0.15 point periods. The automatic fit uses the narrower ±0.40 range. Reopening replays the saved offsets.

**Step timing CSV** uses zero-based row, acquisition column and display column indices. Times are in seconds. Each row records the fixed center, shift, actual center, inclusive start, exclusive end and sample count.

## Web save behavior

The Web application writes:

- v2 for fixed Phase Window with default preparation
- v3 for fixed Phase Window with non-default preparation
- v4 for Continuous line
- v5 for Phase Window with local corrections.

New Web work does not write a new Legacy v1 project.

## SHA-256 verification

The preferred path uses browser Web Crypto. A pure-JavaScript SHA-256 implementation is used as an offline fallback when Web Crypto is unavailable under `file://`.

A hash mismatch rejects the project rather than silently loading different source data.

## Compatibility rule

Do not change the meaning of an existing schema field to add new functionality.

If a future reconstruction strategy cannot be represented without ambiguity by an existing version, add a deliberately versioned schema extension and preserve the old readers.
