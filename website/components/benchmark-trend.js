// Trends of a benchmark: warm speed relative to V8 over time, small in a table row and large in its details.
import { element } from "./benchmark-bar.js";
import { groupBy, median } from "./benchmark-speed-data.js";

const SVG = "http://www.w3.org/2000/svg";
const DAY = 86_400_000;

const shape = (tag, attributes, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};

/** Neighbouring runs as one point. */
const medianRun = (runs) => ({ time: runs.at(-1).time, speed: median(runs.map(({ speed }) => speed)) });

/** A long history as one point per day, the median of its runs, so that single noisy runs do not hide the trend. */
function thin(trend) {
  if (trend.length <= 40) return trend;
  return [...groupBy(trend, ({ time }) => Math.floor(time / DAY)).values()].map(medianRun);
}

/** For a small drawing: at most 16 points, medians of neighbouring runs. The first and the last run stay as they are. */
function condense(points) {
  const size = Math.ceil((points.length - 2) / 14);
  if (size <= 1) return points;
  const condensed = [points[0]];
  for (let start = 1; start < points.length - 1; start += size) {
    condensed.push(medianRun(points.slice(start, Math.min(start + size, points.length - 1))));
  }
  return [...condensed, points.at(-1)];
}

/**
 * A smooth curve through all points [x, y]: a monotone cubic spline (Fritsch and Carlson). It never swings beyond its
 * points, so it shows no peak that was not measured.
 */
function curve(points) {
  const slopes = points.slice(1).map(([x, y], index) => (y - points[index][1]) / (x - points[index][0] || 1));
  const tangents = points.map((_, index) => {
    const [before, after] = [slopes[index - 1] ?? slopes[index], slopes[index] ?? slopes[index - 1]];
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  const parts = points.slice(1).map(([x, y], index) => {
    const [fromX, fromY] = points[index];
    const third = (x - fromX) / 3;
    const controls = [fromX + third, fromY + tangents[index] * third, x - third, y - tangents[index + 1] * third, x, y];
    return `C${controls.map((value) => value.toFixed(2)).join(",")}`;
  });
  return `M${points[0].map((value) => value.toFixed(2)).join(",")}${parts.join("")}`;
}

function line(points, className, everyDot) {
  const dots = everyDot ? points : [points.at(-1)];
  return [
    shape("path", { d: curve(points), class: className }),
    ...dots.map(([cx, cy]) => shape("circle", { cx, cy, r: 2, class: `${className} dot` })),
  ];
}

const drawing = (width, height, className, ...children) =>
  shape("svg", { viewBox: `0 0 ${width} ${height}`, class: className }, ...children);

/**
 * The shape of one history, its runs evenly spaced. Its height shows at least a range of 20 %, so that noise stays small.
 */
export function sparkline(trend) {
  const [width, height] = [120, 26];
  const points = condense(thin(trend));
  const speeds = points.map(({ speed }) => speed);
  const [low, high] = [Math.min(...speeds), Math.max(...speeds)];
  const middle = (low + high) / 2;
  const range = Math.max(high - low, middle * 0.2);
  const place = ({ speed }, index) => [
    3 + (index / (points.length - 1)) * (width - 6),
    height / 2 - ((speed - middle) / range) * (height - 6),
  ];
  const chart = drawing(width, height, "sparkline", ...line(points.map(place), "line", trend.length <= 12));
  const describe = ({ time, speed }) => `${speed.toFixed(2)}× on ${date(time)}`;
  chart.append(shape("title", {}, `Warm speed ${describe(trend[0])}, ${describe(trend.at(-1))}`));
  return chart;
}

export const date = (time) =>
  new Date(time).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });

const monthName = (time) => new Date(time).toLocaleDateString("en", { month: "short", timeZone: "UTC" });
const moment = (time) => `${date(time)}, ${new Date(time).toISOString().slice(11, 16)}`;

function months(from, to) {
  const all = [];
  const month = new Date(from);
  month.setUTCDate(1);
  month.setUTCHours(0, 0, 0, 0);
  for (month.setUTCMonth(month.getUTCMonth() + 1); month.getTime() < to; month.setUTCMonth(month.getUTCMonth() + 1)) {
    all.push(month.getTime());
  }
  return all;
}

const WIDTH = 560;
const HEIGHT = 200;
const PAD = { left: 34, right: 8, top: 8, bottom: 24 };
const LINES = ["line", "line second", "line third"];

function scales(lanes) {
  const points = lanes.flatMap(({ trend }) => trend);
  const from = Math.min(...points.map(({ time }) => time));
  const to = Math.max(...points.map(({ time }) => time), from + 1);
  const top = Math.max(1.15, ...points.map(({ speed }) => speed * 1.08));
  return {
    from,
    to,
    top,
    x: (time) => PAD.left + ((time - from) / (to - from)) * (WIDTH - PAD.left - PAD.right),
    y: (speed) => HEIGHT - PAD.bottom - (speed / top) * (HEIGHT - PAD.top - PAD.bottom),
  };
}

const label = (x, y, content, anchor) => shape("text", { x, y, "text-anchor": anchor }, content);

/** A line and its speed at every step. */
function grid({ top, y }) {
  const step = top > 6 ? 2 : top > 2.5 ? 1 : 0.5;
  const speeds = Array.from({ length: Math.ceil(top / step) }, (_, index) => index * step);
  return speeds.flatMap((speed) => [
    shape("line", {
      x1: PAD.left,
      x2: WIDTH - PAD.right,
      y1: y(speed),
      y2: y(speed),
      class: speed === 1 ? "baseline" : "grid",
    }),
    label(PAD.left - 8, y(speed) + 4, `${speed}×`, "end"),
  ]);
}

/** The months of a long history, the first and the last run of a short one. */
function timeAxis({ from, to, x }) {
  const y = HEIGHT - 6;
  if (to - from > 60 * DAY) return months(from, to).map((time) => label(x(time), y, monthName(time), "middle"));
  return [label(x(from), y, moment(from), "start"), label(x(to), y, moment(to), "end")];
}

/** The run of every lane that is nearest to `time`, in words. */
function readings(lanes, time) {
  const distance = (run) => Math.abs(run.time - time);
  return lanes.flatMap(({ build, trend }, index) => {
    const run = trend.reduce((best, next) => (distance(next) < distance(best) ? next : best));
    return [element("i", LINES[index]), `${build} ${run.speed.toFixed(2)}× (${date(run.time)})  `];
  });
}

/** The histories of one program's lanes on a common scale, and the figures of the run under the pointer. */
export function trendChart(lanes) {
  const scale = scales(lanes);
  const chart = drawing(WIDTH, HEIGHT, "chart", ...grid(scale), ...timeAxis(scale));
  lanes.forEach(({ trend }, index) => {
    const points = thin(trend).map(({ time, speed }) => [scale.x(time), scale.y(speed)]);
    chart.append(...line(points, LINES[index], points.length <= 12));
  });
  const readout = element("p", "readout");
  const show = (time) => readout.replaceChildren(...readings(lanes, time));
  chart.addEventListener("pointermove", ({ clientX }) => {
    const box = chart.getBoundingClientRect();
    const share = (((clientX - box.left) / box.width) * WIDTH - PAD.left) / (WIDTH - PAD.left - PAD.right);
    show(scale.from + share * (scale.to - scale.from));
  });
  chart.addEventListener("pointerleave", () => show(scale.to));
  show(scale.to);
  return element("div", "", chart, readout);
}
