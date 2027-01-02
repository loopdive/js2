// (#11078) The bar of a speed chart as runtimes: the time of a program's steps one after another, so that the whole bar is
// the whole time. Two lines show the first run and the whole time of the baseline (V8, unless the page says otherwise).
//
// The steps, and the `times` of a lane, are those of benchmark-speed-data.js.
import { element, SPEED_TINTS, tint } from "./benchmark-bar.js";
import { stepsOf, sumOf } from "./benchmark-speed-data.js";
import { barWith, figure, inWords, partKey, partStyle, scaleOf, stackedTrack } from "./benchmark-stacked-bar.js";

const STEPS = {
  startup: { name: "startup", tint: tint("110, 125, 160", "150, 165, 200", "175, 188, 218") },
  init: { name: "init", tint: tint("190, 130, 20", "235, 180, 60", "240, 195, 100") },
  first: { name: "first run, steps not split", tint: tint("60, 110, 150", "115, 185, 225", "150, 205, 235") },
  cold: { name: "cold", tint: SPEED_TINTS.cold },
  warm: { name: "warm", tint: SPEED_TINTS.warm },
};

/** Where the baseline's first run ends, and where its later one does. */
const linesOf = (baselineName) => [
  { name: `${baselineName} first run`, kind: "cold", at: (steps) => sumOf(steps.filter(([step]) => step !== "warm")) },
  { name: `${baselineName} total`, kind: "warm", at: sumOf },
];

export const RUNTIME_STYLE = `
  .bar.runtime { grid-template-columns: 7ch 7ch 1fr; }
  .mark.cold { background: repeating-linear-gradient(#b9d5ff 0 4px, transparent 4px 6px); box-shadow: none; }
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

/** The bar of a lane where the scale ends at `end`, after its own whole time and that of the baseline. */
function runtimeBar({ times = {} }, end, baselineName) {
  const write = times.relative ? share : duration;
  const [own, baseline] = [stepsOf(times.own), stepsOf(times.baseline)];
  return barWith(
    "runtime",
    `${timesInWords("Total", times.own, own, write)}; ${timesInWords(baselineName, times.baseline, baseline, write)}`,
    figure("total", own, write),
    figure("reference", baseline, write),
    stackedTrack(own, baseline, { end, lines: linesOf(baselineName) }),
  );
}

/** The names of the figures and of the steps, above a column of bars. */
function heading(lanes, baselineName) {
  const bars = lanes.map(({ times }) => stepsOf(times?.own));
  return element(
    "div",
    "bar heading runtime",
    element("span", "value", "total"),
    element("span", "value", baselineName),
    partKey(STEPS, bars, linesOf(baselineName)),
  );
}

/** Each program has a scale of its own: a step of some microseconds would not be seen beside one of seconds. */
export function runtimeChart(lanes, { baseline = "V8" } = {}) {
  return {
    title: "Runtime",
    heading: () => heading(lanes, baseline),
    barsOf(builds) {
      const end = scaleOf(builds.flatMap(({ times }) => [stepsOf(times?.own), stepsOf(times?.baseline)]));
      return (lane) => runtimeBar(lane, end, baseline);
    },
  };
}
