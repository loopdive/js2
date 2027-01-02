// (#11078) The bar of a speed chart as runtimes: the time of a program's steps one after another, so that the whole bar is
// the whole time. The thin bar below it is the same for the baseline (V8, unless the page says otherwise).
//
// The steps, and the `times` of a lane, are those of benchmark-speed-data.js.
import { element } from "./benchmark-bar.js";
import { stepsOf, totalOf } from "./benchmark-speed-data.js";
import { barWith, figure, inWords, partKey, partStyle, stackedTrack } from "./benchmark-stacked-bar.js";

const STEPS = {
  startup: { name: "startup", fill: "#8492ad" },
  init: { name: "init", fill: "#d9a62e" },
  first: {
    name: "first run, steps not split",
    fill: "repeating-linear-gradient(135deg, #4a8cf7 0 5px, #8492ad 5px 9px)",
  },
  cold: { name: "cold", fill: "#4a8cf7" },
  warm: { name: "warm", fill: "#f4604f" },
};

export const RUNTIME_STYLE = `
  .bar.runtime { grid-template-columns: 7ch 7ch 1fr; }
  ${partStyle(STEPS)}
`;

const UNITS = [
  [1e6, "s"],
  [1e3, "ms"],
  [1, "µs"],
];

/** At most seven characters. */
export function duration(us) {
  if (us < 0.1) return "<0.1 µs";
  const [size, unit] = UNITS.find(([size]) => us >= size * 0.9995) ?? UNITS.at(-1);
  const value = us / size;
  return `${value.toFixed(value < 9.95 ? 1 : 0)} ${unit}`;
}

const share = (total) => (total < 0.01 ? "<0.01×" : `${total.toFixed(total < 9.995 ? 2 : total < 99.95 ? 1 : 0)}×`);

/** The times of a program in words. One without a first run has no whole time, but can still have a warm one. */
function timesInWords(name, { warm } = {}, steps, write) {
  if (!steps) return `${name} not measured${warm > 0 ? `, only warm ${write(warm)}` : ""}`;
  return inWords(name, steps, STEPS, write);
}

/** The bar of a lane where the scale ends at `longest`, after its own whole time and that of the baseline. */
function runtimeBar({ times = {} }, longest, baselineName) {
  const write = times.relative ? share : duration;
  const [own, baseline] = [stepsOf(times.own), stepsOf(times.baseline)];
  return barWith(
    "runtime",
    `${timesInWords("Total", times.own, own, write)}; ${timesInWords(baselineName, times.baseline, baseline, write)}`,
    figure("total", own, write),
    figure("reference", baseline, write),
    stackedTrack(own, baseline, longest),
  );
}

/** The names of the figures and of the steps, above a column of bars. */
function heading(lanes, baselineName) {
  const bars = lanes.flatMap(({ times }) => [stepsOf(times?.own), stepsOf(times?.baseline)]);
  return element(
    "div",
    "bar heading runtime",
    element("span", "value", "total"),
    element("span", "value", baselineName),
    partKey(STEPS, bars, baselineName),
  );
}

/** Each program has a scale of its own: a step of some microseconds would not be seen beside one of seconds. */
export function runtimeChart(lanes, { baseline = "V8" } = {}) {
  return {
    title: "Runtime",
    heading: () => heading(lanes, baseline),
    barsOf(builds) {
      const totals = builds.flatMap(({ times }) => [totalOf(times?.own), totalOf(times?.baseline)]);
      const longest = Math.max(...totals.filter(Boolean));
      return (lane) => runtimeBar(lane, longest, baseline);
    },
  };
}
