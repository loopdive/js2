// (#11078) The two ways to draw the bars of the benchmarks, of which the visitor chooses one for the whole website. Each
// makes a chart from all its lanes: a `title`, a `heading()` above the bars, and `barsOf(builds)`, which returns what draws
// the bar of one of the builds of a program.
import { BAR_STYLE, speedBar, speedRange, speedScale } from "./benchmark-bar.js";
import { RUNTIME_STYLE, runtimeChart } from "./benchmark-runtime-bar.js";
import { hasSize, SIZE_STYLE, sizeChart } from "./benchmark-size-bar.js";
import { STACKED_STYLE } from "./benchmark-stacked-bar.js";

export const CHART_STYLE = BAR_STYLE + STACKED_STYLE + RUNTIME_STYLE + SIZE_STYLE;

function speedChart(lanes, options) {
  const range = speedRange(lanes, options);
  return { title: "Speed", heading: () => speedScale(range), barsOf: () => (lane) => speedBar(lane, range) };
}

const CHARTS = { speed: speedChart, runtime: runtimeChart };

/**
 * The charts of `lanes` by the name of their column: `speed` shows `bars`, and where a size is known there is `size`.
 * Where blue and red are other `states` than cold and warm, their times are no steps of one run and do not add up: there
 * the bars stay speeds. `engines` are those that the sizes count (`loadEngines`).
 */
export function chartsOf(lanes, { bars = "speed", engines, ...options }) {
  const speed = (options.states ? speedChart : CHARTS[bars])(lanes, options);
  return lanes.some(hasSize) ? { speed, size: sizeChart(lanes, { engines, ...options }) } : { speed };
}
