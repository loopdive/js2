// How the time of each small program changed from one published run to the next.

const LANES = [
  { lane: "js", label: "JavaScript (V8)", color: "#8b949e", width: "0.9", dashes: "4 5" },
  { lane: "linear-memory", label: "Linear memory", color: "#d29922", width: "1.1" },
  { lane: "gc-native", label: "WasmGC", color: "#3fb950", width: "2.75" },
];

/** Every lane's name and color, for a legend. */
export const TREND_LEGEND = LANES.map(({ lane, label, color }) => [label, color, lane]);

/** Runs of today's compiler path. The older ones measured another compiler, and would squeeze these into the margin. */
const currentRuns = (history) => history.filter(({ compilerPaths }) => compilerPaths?.["gc-native"]);

/**
 * `{ runs, programs: [{ name, lanes, change }] }` of a history: for each lane its time in each run, or undefined, and
 * how the time of the WasmGC build changed. Runs come from different machines, so `change` compares times
 * relative to V8 in the same run.
 */
export function trends(history) {
  const runs = currentRuns(history);
  const names = [...new Set(runs.flatMap(({ benchmarks }) => Object.keys(benchmarks)))].sort();
  const programs = names.map((name) => {
    const lanes = Object.fromEntries(LANES.map(({ lane }) => [lane, runs.map((run) => run.benchmarks[name]?.[lane])]));
    const relative = lanes["gc-native"].map((ms, run) => ms / lanes.js[run]).filter((time) => time > 0);
    return { name, lanes, change: relative.length > 1 ? relative.at(-1) / relative[0] - 1 : null };
  });
  return { runs, programs: programs.filter(({ change }) => change !== null) };
}

const WIDTH = 300;
const HEIGHT = 80;
const PADDING = 4;

function svgElement(tag, attributes) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined) element.setAttribute(name, value);
  return element;
}

/** The lines of one program's lanes, from zero up. */
export function trendChart({ lanes }) {
  const highest = Math.max(...Object.values(lanes).flatMap((times) => times.filter((time) => time > 0)));
  const svg = svgElement("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: "none", height: HEIGHT });
  for (const { lane, color, width, dashes } of LANES) {
    const times = lanes[lane];
    const place = (time, run) => {
      const x = PADDING + (run / (times.length - 1)) * (WIDTH - 2 * PADDING);
      const y = HEIGHT - PADDING - (time / highest) * (HEIGHT - 2 * PADDING);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    };
    svg.append(
      svgElement("polyline", {
        points: times.flatMap((time, run) => (time > 0 ? [place(time, run)] : [])).join(" "),
        fill: "none",
        stroke: color,
        "stroke-width": width,
        "stroke-dasharray": dashes,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "vector-effect": "non-scaling-stroke",
      }),
    );
  }
  return svg;
}
