const test = require("node:test");
const assert = require("node:assert/strict");
require("../src/shared.js");
require("../src/registration.js");
require("../src/line_registration.js");

const reg = globalThis.MapReconstructionWeb.lineRegistration;

// Every line moves forward, waits at the far end, then returns across the
// same profile in reverse. The Y step changes the next profile slightly.
function scan({ rows = 24, period = 5, active = 3, ratio = 3, drift = 0, lead = 1.1, noise = 0.004, dt = 0.009, mirror = true } = {}) {
  const t0 = 12.375, start = t0 + lead, time = [], values = [];
  const offsets = Array.from({ length: rows }, (_, r) => {
    const theta = 2 * Math.PI * r / rows;
    return drift * (Math.sin(theta) + 0.25 * Math.sin(2 * theta));
  });
  const starts = offsets.map((offset, r) => start + r * period + offset);
  const end = start + rows * period;
  let seed = 1207;
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  function line(x, row) {
    const bump = (center, width) => Math.exp(-(((x - center) / width) ** 2));
    return (1 + 0.08 * Math.sin(row / 4)) *
      (bump(0.19, 0.06) + 0.44 * bump(0.39, 0.025) - 0.21 * bump(0.56, 0.05) +
       0.65 * bump(0.79 + 0.015 * Math.sin(row / 5), 0.08));
  }
  let row = -1;
  for (let t = t0; t < end; t += dt * (0.75 + 0.5 * random())) {
    if (t >= starts[row + 1]) row++;
    const next = starts[row + 1] ?? end;
    let value = 0;
    if (row >= 0 && t < starts[row] + active) value = line((t - starts[row]) / active, row);
    else if (row >= 0 && mirror && t >= next - active / ratio) value = line((next - t) * ratio / active, row);
    time.push(t);
    values.push(value + 0.0003 * (t - t0) + noise * (2 * random() - 1));
  }
  return { time, values, offsets, params: { rows, start_s: start, period_s: period, active_s: active } };
}

test("known active span recovers absolute start, cadence and compressed mirror ratio", () => {
  const { time, values, params } = scan();
  const fit = reg.recommend(time, values, { rows: params.rows, active_s: params.active_s });
  assert.equal(fit.inferred, false);
  assert.equal(fit.active_s, params.active_s);
  assert.ok(Math.abs(fit.ratio - 3) < 0.15, "speed ratio " + fit.ratio);
  assert.ok(Math.abs(fit.start_s - params.start_s) < 0.04, "first line " + fit.start_s);
  // Check the last line too. Small per-cycle errors accumulate across the map.
  const last = p => p.start_s + (params.rows - 1) * p.period_s;
  assert.ok(Math.abs(last(fit) - last(params)) < 0.04, "last line " + last(fit));
});

test("unknown active span stays provisional even with a clear reverse trace", () => {
  const { time, values, params } = scan({ rows: 12, lead: 0.2, active: 3.3 });
  const fit = reg.recommend(time, values, { rows: params.rows });
  assert.equal(fit.inferred, true);
  assert.notEqual(fit.confidence_label, "high");
  assert.ok(Math.abs(fit.period_s - params.period_s) < 0.005);
  assert.ok(Math.abs(fit.start_s - params.start_s) < 0.05);
  assert.ok(fit.active_s > 0 && fit.active_s < fit.period_s);
  assert.ok(Math.abs(fit.active_s / params.active_s - 1) < 0.15);
});

test("adaptive line offsets reduce smooth drift on irregular acquisition times", () => {
  const { time, values, offsets, params } = scan({ drift: 0.075 });
  const fit = reg.adaptive(time, values, params);
  assert.equal(fit.offsets_s.length, params.rows);
  assert.ok(fit.matched >= 0.8 * params.rows);
  assert.ok(Math.abs(fit.ratio - 3) < 0.15);
  const rms = xs => Math.sqrt(xs.reduce((sum, x) => sum + x * x, 0) / xs.length);
  const residual = offsets.map((truth, r) => truth - fit.offsets_s[r]);
  assert.ok(rms(residual) < 0.4 * rms(offsets), "residual RMS " + rms(residual));
  for (let r = 1; r < params.rows; r++) {
    assert.ok(params.period_s + fit.offsets_s[r] - fit.offsets_s[r - 1] >= params.active_s);
  }
});

test("quiet flyback must not earn a high-confidence mirror match inside the forward profile", () => {
  const { time, values, params } = scan({ mirror: false });
  const fit = reg.recommend(time, values, { rows: params.rows, active_s: params.active_s });
  assert.equal(fit.confidence_label, "low");
  assert.equal(fit.ratio, null);
  assert.ok(Math.abs(fit.start_s - params.start_s) < 0.1);
  assert.throws(() => reg.adaptive(time, values, params), /weak/i);
});

test("flat readings and insufficient sampling cannot support automatic timing", () => {
  const { time, params } = scan({ rows: 8 });
  const flat = time.map(() => 1e-6);
  assert.throws(() => reg.recommend(time, flat, params), /contrast/i);
  assert.throws(() => reg.adaptive(time, flat, params), /contrast/i);
  assert.throws(() => reg.recommend(time.slice(0, 100), flat.slice(0, 100), params), /few readings/i);
  for (const rows of [1, 2.5, 4097]) {
    assert.throws(() => reg.recommend(time, flat, { rows }), /rows/i);
  }
});

test("reject nonphysical forward durations and adaptive timing without flyback", () => {
  const { time, values, params } = scan({ rows: 8 });
  for (const active_s of [0, -0.5, 8, NaN]) {
    assert.throws(() => reg.recommend(time, values, { rows: params.rows, active_s }), /duration/i);
  }
  for (const change of [{ start_s: NaN }, { active_s: params.period_s }, { period_s: 0 }, { period_s: Infinity }]) {
    assert.throws(() => reg.adaptive(time, values, { ...params, ...change }), /timing|flyback/i);
  }
});
