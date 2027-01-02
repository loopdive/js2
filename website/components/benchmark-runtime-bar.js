// (#11078) The bar of a speed chart as runtimes: the time of a program's steps one after another, so that the whole bar is
// the whole time. The thin bar below it is the same for the baseline (V8, unless the page says otherwise).
//
// The steps, and the `times` of a lane, are those of benchmark-speed-data.js.
import { element, placed } from "./benchmark-bar.js";
import { stepsOf, sumOf, totalOf } from "./benchmark-speed-data.js";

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
  .runtime .value { white-space: nowrap; }
  .track .step { position: absolute; }
  .runtime .own { top: 0; height: 64%; }
  .runtime .baseline { bottom: 0; height: 22%; opacity: 0.75; }
  .key .step { display: inline-block; width: 11px; height: 11px; margin: 0 7px 0 0; border-radius: 2px; vertical-align: -1px; }
  .key .step.thin { height: 4px; vertical-align: 3px; background: var(--fg-faint); }
  ${Object.entries(STEPS)
    .map(([step, { fill }]) => `.step.${step} { background: ${fill}; }`)
    .join("\n  ")}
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

const figure = (kind, steps, write) =>
  steps ? element("span", `value ${kind}`, write(sumOf(steps))) : element("span", "value none", "–");

/** The steps of one program, one after another on a scale that ends at `longest`. */
function stacked(className, steps, longest) {
  let from = 0;
  return steps.map(([step, time]) => {
    const part = placed(`step ${className} ${step}`, from / longest, time / longest);
    from += time;
    return part;
  });
}

/** The times of a program in words. One without a first run has no whole time, but can still have a warm one. */
function inWords(name, { warm } = {}, steps, write) {
  if (!steps) return `${name} not measured${warm > 0 ? `, only warm ${write(warm)}` : ""}`;
  const parts = steps.map(([step, time]) => `${STEPS[step].name} ${write(time)}`);
  return `${name} ${write(sumOf(steps))}: ${parts.join(", ")}`;
}

/** The bar of a lane where the scale ends at `longest`, after its own whole time and that of the baseline. */
function runtimeBar({ times = {} }, longest, baselineName) {
  const write = times.relative ? share : duration;
  const [own, baseline] = [stepsOf(times.own), stepsOf(times.baseline)];
  const track = element(
    "div",
    "track",
    ...(own ? stacked("own", own, longest) : []),
    ...(baseline ? stacked("baseline", baseline, longest) : []),
  );
  const figures = [figure("total", own, write), figure("reference", baseline, write)];
  const bar = element("div", "bar runtime", ...figures, track);
  bar.setAttribute("role", "img");
  bar.title = `${inWords("Total", times.own, own, write)}; ${inWords(baselineName, times.baseline, baseline, write)}`;
  bar.setAttribute("aria-label", bar.title);
  return bar;
}

/** The names of the figures and of the steps, above a column of bars. */
function heading(lanes, baselineName) {
  const shown = new Set(
    lanes.flatMap(({ times }) =>
      [times?.own, times?.baseline].flatMap((each) => (stepsOf(each) ?? []).map(([step]) => step)),
    ),
  );
  const keys = Object.entries(STEPS)
    .filter(([step]) => shown.has(step))
    .map(([step, { name }]) => element("span", "", element("i", `step ${step}`), name));
  const thin = element("span", "", element("i", "step thin"), baselineName);
  const notes = element("span", "better", "lower is better, each program has its own scale");
  return element(
    "div",
    "bar heading runtime",
    element("span", "value", "total"),
    element("span", "value", baselineName),
    element("div", "key", ...keys, thin, notes),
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
