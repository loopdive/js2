// (#11078) The two ways to draw the bars of the benchmarks, of which the visitor chooses one for the whole website. Each
// makes a chart from all its lanes: a `title`, a `heading()` above the bars, and `barsOf(builds)`, which returns what draws
// the bar of one of the builds of a program.
import { BAR_STYLE, speedBar, speedRange, speedScale } from "./benchmark-bar.js";
import { RUNTIME_STYLE, runtimeChart } from "./benchmark-runtime-bar.js";

export const CHART_STYLE = BAR_STYLE + RUNTIME_STYLE;

function speedChart(lanes, options) {
  const range = speedRange(lanes, options);
  return { title: "Speed", heading: () => speedScale(range), barsOf: () => (lane) => speedBar(lane, range) };
}

const CHARTS = { speed: speedChart, runtime: runtimeChart };

/**
 * The chart of `lanes` that shows `bars`. Where blue and red are other `states` than cold and warm, their times are no steps
 * of one run and do not add up: there the bars stay speeds.
 */
export const chartOf = (bars, lanes, options = {}) => (options.states ? speedChart : CHARTS[bars])(lanes, options);
