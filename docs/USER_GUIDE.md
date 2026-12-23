# User guide

## 1. Import Data

After import, check the raw trace above the table. The file, signal and current map dimensions or sample count remain visible at the top. Hover over the file name to read it in full.

### HappyMeasure CSV

Click **Open data** and select a HappyMeasure `single-v2` CSV. The application detects this format automatically, shows the source summary and selects `Current_A` by default when that signal exists.

The source summary reports file name, format, samples, duration and number of signals. Long file names are truncated visually but remain available in the tooltip.

### Generic numeric data

Generic tables can be comma-, tab-, semicolon- or whitespace-separated. Headerless data is supported.

For a generic file:

1. confirm or change the delimiter;
2. choose a time source:
   - a numeric time column, optionally multiplied into seconds; or
   - generated time from a sample interval;
3. choose one or more numeric signal columns;
4. click **Use selected data**.

Rows are retained only when the selected time and every selected signal are finite. The import status reports how many incomplete rows were dropped.

Files can also be dragged onto the Import Data drop zone.

### Open a project

Use **Open project** for an existing `.hmmap`. The embedded source hash is verified before the project is restored.

## 2. Signal Preparation

Choose the signal to reconstruct. The interactive trace shows Raw, Baseline and Prepared signals; each legend item can be hidden independently.

Navigation:

- mouse wheel: X zoom;
- Shift + mouse wheel: Y zoom;
- drag empty plot area: pan;
- double-click: autoscale;
- **Axes**: enter exact axis limits;
- **Full X**: restore the full time range.

Changing the baseline or polarity preserves the visible time interval and fits Y to the visible traces. **Fit Y** also does this on demand. **Apply axes** closes the axes panel. Press Esc or click outside to dismiss it.

### Baseline modes

**None**  
No baseline model is estimated.

**Constant**  
Use one fixed baseline value.

**Manual dark regions**  
Choose **Draw dark region** and drag directly on the trace, or enter `start,end` time intervals manually. Press Esc to cancel drawing. Continue stays disabled until a valid fit is available. The fit is a preview until you select **Subtract B(t)**. Region medians are used as dark observations. The observations can be fit with a constant, linear or quadratic model.

**Rolling quantile**  
Estimate a moving dark envelope from the selected response direction, window duration and quantile. The rolling observations can be represented as piecewise-linear, linear or quadratic trend.

### Additional preparation controls

- **Subtract B(t)**: subtract the estimated baseline from the raw signal.
- **Invert**: multiply the prepared signal by -1.
- **Gate baseline candidates**: restrict samples eligible for baseline estimation to a value interval.

Signal Preparation does not alter the stored raw source.

## 3. Reconstruction

### Continuous line

Choose **Continuous line** for same-direction forward scans followed by a return. Each row represents one forward pass. Use the same time origin as the imported trace.

1. Enter **Rows** and **Columns**. Rows must match the acquisition. Columns control output sampling along X and can be changed later. Choose the first-row direction.
2. Optionally enter the width and height in mm. Choose pixels, mm or µm for the map axes. Width is the distance covered during the retained constant-speed interval. A missing dimension keeps index labels on that axis.
3. Enter **Active / s** or supply width and speed. Either action sets **Hold duration**, so the next recommendation keeps that time. Clear the checkbox to estimate it. **Line cycle / s** includes forward motion, turnaround, return and Y step.
4. Choose **Recommend line timing** or enter the first forward start, cycle and active duration yourself. The recommendation replaces earlier corrections. Verify the timing against your stage log. The signal alone cannot identify absolute position.
5. Check early, middle and late rows with **Line number** and **Zoom to line**. Green indicates retained time and gray marks excluded time. Orange covers missing bins or a wholly empty line. An orange tick at the top marks a partially covered line when individual bins are too narrow to see. Drag **Start** to shift the grid, **End** to change the active duration and **Next** to change the nominal period around the selected line.
6. **Fixed** uses the same cadence throughout. **Adaptive** estimates bounded per-line shifts using a measurable reverse pass. It can decline a weak match. **Manual** lets you edit the selected line offset in ms or drag its Start marker. Switching from Adaptive to Manual preserves the fitted offsets. Line numbers start at 1 in the inspector and at 0 in the timing CSV.
7. **Longest interval** jumps to the line with the longest uncovered time. **Compare column counts** lists exact sample statistics for alternate choices. Select a count to re-bin. Empty bins have zero samples, single bins have one, and median n includes empty bins. Reducing the number of columns trades spatial detail for better coverage.

Changes to the timing fields reuse the current offsets. Select Fixed then Adaptive to refit, or recommend timing again. Strong acceleration inside the retained interval, skipped physical rows, weak reverse signal and different motion paths require special care. The program cannot recover positions from a time series alone in those cases.

**Line timing CSV** exports actual start and end times, offsets and gap statistics. **Counts CSV** exports the sample count raster. A v4 project contains the source data. The offline tool needs no server to open it.

### Step timing and navigation

Start in **Basic**. Enter rows, columns, pattern and the first row direction. Choose **Recommend registration** for an initial fit, then verify the markers against the prepared trace. The line period includes return travel. The point period includes travel and dwell. First row start is an absolute recording time. First center is the delay from each row start to its first sampling center.

Basic and Advanced edit the same timing. Changing line period keeps the first row start fixed. Changing point period keeps XA and the X phase and offset fixed, so the first center delay scales with the period. Editing First center adjusts X offset and X phase. Switch to **Advanced** to set the individual anchors, separations, phases and offsets. Switching views does not round or replace the stored parameters.

Open **Compare sampling windows** to compare widths as percentages of the point period. Coverage and Single use all pixels as their denominator. Mean n includes empty pixels. Select a percentage to apply it and switch to fractional timing. A wider window can include transitions. Widths that cross row boundaries cannot be applied.

Use **Fit Y** or **Fit X** to frame the matching marker pair. Choose a line number and **Fit line** to inspect one cycle. The overview strip covers the entire recording. Drag to select a range, drag inside it to pan or drag either edge to resize. Double-click to restore full time. When the strip has focus, use arrow keys to pan, + or − to zoom and Home to reset.

**Previous view** revisits a trace range. **Undo** restores the preceding registration, including edits made by automatic fitting, marker dragging and width or column comparison. Opening another recording clears both histories.

### Step scan geometry

Enter:

- Rows;
- Columns;
- Same direction or Serpentine;
- First-row direction.

The maximum reconstruction size is 1,000,000 pixels.

### Step scan recommendation

After geometry is entered, **Recommend registration** estimates an initial registration from the prepared trace.

Rows and Columns constrain the timing estimator. Scan pattern and first-row direction determine map orientation after timing reconstruction.

The result displays an estimated Y period, X period and a confidence label. Treat it as an initializer. Visually inspect the trace and map, then refine if necessary.

### Manual step registration

The parameters are grouped by physical role.

**Y registration**

- YA / YB;
- Rows apart;
- Row offset;
- Y phase.

**X registration**

- XA / XB;
- Points apart;
- X offset / periods;
- X phase.

**Sampling window**

- fractional or fixed-duration window;
- window fraction/duration;
- median or mean aggregation.

YA/YB/XA/XB can be dragged directly on the timing trace. Editing any reconstruction parameter automatically recalculates the maps; there is no separate Reconstruct button.

Number inputs intentionally ignore mouse-wheel value changes to avoid accidental parameter jumps.

### Reconstruction plots

The Stage 3 workspace keeps these views together on a normal desktop viewport:

1. timing trace;
2. reconstructed value map;
3. samples-per-pixel map.

The two maps share the same zoom/pan view.

Map rendering:

- **Pixel**: direct cell rendering of reconstructed values;
- **Smooth**: display-only bilinear interpolation between finite neighboring values.

With **Smooth**, a measured cell keeps its own value wherever a missing neighbor prevents interpolation. This preserves the edges of measured cells, including isolated readings. **Samples / pixel** always remains discrete.

Map navigation:

- wheel: zoom;
- drag: pan;
- double-click: reset;
- **Reset map view**: restore the full map.

### Trace a pixel

Hover over the value or count map to read the underlying pixel, including in Smooth mode. Click to center crosshairs on that cell and inspect its sampling window. The trace shows the selected samples in red. When preparation changes the signal, the raw series is also shown in blue. The statistics use the prepared values, with standard deviation calculated over the population of readings in the window. Indices start at 1. Flip Y changes the view and preserves the original row numbers. Use the corner button to maximize a plot and Esc to restore it.

**Valid pixels** counts nonempty windows. **Missing pixels** and **Single sample** report counts and shares of all requested pixels. **Max raw gap** locates the longest time between consecutive imported timestamps anywhere in the file, including flyback and idle time. **Longest interval** uses the forward pass of each continuous line and includes the time before its first reading and after its last. Neither interval necessarily contains an empty pixel.

### Checking missing pixels

Start with **Samples / pixel**. A count of zero means the selected time interval contains no reading. A measured zero still has a positive count. A line drawn between readings on the trace can cross an empty interval. Both scan modes resolve tiny floating-point differences at shared boundaries by assigning a tied reading to the later interval.

1. Click a missing pixel in either map or choose **Locate missing**. Use **‹** and **Next ›** to check each empty pixel's time window and the nearest recorded times on either side. If the window lies outside the recording, check the start time, period and row count.
2. **Missing line** jumps to a row with no readings in any requested pixel. A partially covered row has both measured and empty pixels. Use the arrows to inspect its gaps.
3. In **Step · Phase Window**, **Full step windows (+N)** shows how many additional pixels would gain readings. Selecting it recalculates **every** pixel using the full point period. This may include transitions between points and change values that already had readings. Check the timing trace before accepting the wider windows. In **Continuous line**, try **Compare column counts** to evaluate coarser bins.

For a visual estimate, set **Gaps** to **Preview ≤ 1 bin**, **Preview ≤ 3 bins** or **Preview ≤ 5 bins**. The Stage 3 value map linearly interpolates only short gaps bounded by measured pixels in the same row. Longer gaps, missing line ends and wholly missing rows stay blank. Select **Measured only** to hide estimates. The preview leaves counts, Map Analysis, saved projects and exports unchanged.

## 4. Map Analysis

Map Analysis operates on reconstructed values; it does not change the reconstruction timing.

### Processing

Available operations include:

- baseline: none, manual, mean, median, minimum, maximum or percentile;
- transform: raw, absolute, negate or restricted custom expression;
- normalization: none, maximum magnitude, min-max or reference;
- linear or log10 value scale.

**Processing invalid** counts measured pixels excluded by processing. The percentage uses measured pixels as its denominator. A log10 transform requires a positive input after baseline correction, transformation and normalization. **Use absolute values** replaces the transform with absolute value. Zero remains excluded. **Return to linear** preserves the other settings. Choose a scale deliberately because taking the absolute value removes sign information.

### Measure regions, profiles and value ranges

The toolbar above the plots uses processed values at measured pixel centers. **Clear** restores the distribution and ordinary map navigation. Hold Shift while dragging to pan during a selection. These tools leave the scientific arrays and saved data unchanged.

- **ROI** — Drag opposite corners of a rectangle, drag from the center to the rim of a circle, or click polygon vertices and choose **Finish**. The map uses physical pixel spacing for circles when both physical axes are active. Statistics give equal weight to all measured pixels with finite processed values. **Missing** counts empty bins. **Excluded** counts measured bins whose processed value is non-finite.
- **Profile** — Choose **Horizontal** or **Vertical**, then click or drag on the map or enter a one-based row or column number. The graph follows increasing column or row indices and leaves gaps at missing or excluded pixels.
- **Brush range** — Drag across the distribution to highlight all measured pixels in the selected value range in gold. Both endpoints are included.
- **Before / after** — Compare the reconstructed and processed maps side by side. Zoom or pan either view. Each map shows its own scale and color limits.

ROI standard deviation uses the population formula, dividing by the number of included pixels. Uniformity is `100 × (1 − σ / |mean|)`. It can be negative for highly variable data and is undefined when the mean is zero.

### Figure

Display-only controls include:

- palette;
- palette inversion;
- Y flip;
- auto / percentile / manual color range.

Display controls do not mutate the processed map array.

### Distribution

The histogram can use:

- automatic or manual displayed range;
- automatic binning;
- fixed bin count;
- fixed bin width.

## Export

### Export a scientific figure

In **Map Analysis → Export**, choose **Figure · PNG / SVG / TIFF**. The preview shows the full processed matrix in acquisition orientation with the current Flip Y setting, palette, display units and physical calibration. Zoom, selections, gap previews and smoothing do not alter this export. Missing and non-finite bins use the selected swatch. Calibration applies to the outside edges of the grid. Uncalibrated axes use one-based bin centers.

Edit the optional title, colorbar label, limits in display units and tick count. For uneven spacing, enter 2–12 increasing tick values separated by commas. Explicit ticks override the count. Values beyond the limits take the endpoint colors. Figure edits affect only the downloaded file.

- **PNG** stores a lossless rendered image with print resolution metadata.
- **SVG** keeps labels, ticks, borders and the colorbar as vector elements and embeds the measured grid as a native-resolution PNG. No external files are required.
- **TIFF** stores uncompressed 8-bit RGB pixels with print resolution metadata.

Choose 480–6000 pixels per side, up to 16 megapixels total. For PNG and TIFF, DPI changes nominal print size without changing pixel count. Use **Processed map + JSON** for numerical analysis.

### Data and reports

Available exports include:

- prepared trace CSV;
- raw reconstructed map CSV;
- processed map CSV plus JSON sidecar;
- parameter summary text;
- self-contained HTML report;
- `.hmmap` project.

The HTML report includes current scientific outputs but is not a substitute for the `.hmmap` project when reproducible editing is required.

## Offline use

Use the CI-produced offline ZIP or copy the static repository files and open `index.html`. No local server is required.

Project SHA-256 verification includes a pure-JavaScript fallback for browser contexts where Web Crypto is unavailable under `file://`.
