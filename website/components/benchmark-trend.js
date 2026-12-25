// Trends of a benchmark: warm speed relative to V8 over time, small in a table row and large in its details.
import { median } from "./benchmark-programs.js";

const SVG = "http://www.w3.org/2000/svg";
const DAY = 86_400_000;

const shape = (tag, attributes, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};

/** A long history as one point per day, the median of its runs, so that single noisy runs do not hide the trend. */
function thin(trend) {
  if (trend.length <= 40) return trend;
  const days = new Map();
  for (const run of trend) {
    const day = Math.floor(run.time / DAY);
    days.set(day, [...(days.get(day) ?? []), run]);
  }
  return [...days.values()].map((runs) => ({ time: runs.at(-1).time, speed: median(runs.map(({ speed }) => speed)) }));
}

function scales(lanes, width, height, pad) {
  const points = lanes.flatMap(({ trend }) => trend);
  const from = Math.min(...points.map(({ time }) => time));
  const to = Math.max(...points.map(({ time }) => time), from + 1);
  const top = Math.max(1.15, ...points.map(({ speed }) => speed * 1.08));
  return {
    from,
    to,
    top,
    x: (time) => pad.left + ((time - from) / (to - from)) * (width - pad.left - pad.right),
    y: (speed) => height - pad.bottom - (speed / top) * (height - pad.top - pad.bottom),
  };
}

/** For a small drawing: at most 16 points, medians of neighbouring runs. The first and the last run stay as they are. */
function condense(points) {
  const size = Math.ceil((points.length - 2) / 14);
  if (size <= 1) return points;
  const condensed = [points[0]];
  for (let start = 1; start < points.length - 1; start += size) {
    const runs = points.slice(start, Math.min(start + size, points.length - 1));
    condensed.push({ time: runs.at(-1).time, speed: median(runs.map(({ speed }) => speed)) });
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

export function trendChart(lanes) {
  const [width, height] = [560, 200];
  const scale = scales(lanes, width, height, { left: 34, right: 8, top: 8, bottom: 24 });
  const text = (x, y, content, anchor) => shape("text", { x, y, "text-anchor": anchor }, content);
  const step = scale.top > 6 ? 2 : scale.top > 2.5 ? 1 : 0.5;
  const grid = [];
  for (let speed = 0; speed < scale.top; speed += step) {
    const y = scale.y(speed);
    grid.push(shape("line", { x1: 34, x2: width - 8, y1: y, y2: y, class: speed === 1 ? "baseline" : "grid" }));
    grid.push(text(26, y + 4, `${speed}×`, "end"));
  }
  const ticks =
    scale.to - scale.from > 60 * DAY
      ? months(scale.from, scale.to).map((time) => text(scale.x(time), height - 6, monthName(time), "middle"))
      : [text(34, height - 6, moment(scale.from), "start"), text(width - 8, height - 6, moment(scale.to), "end")];
  const names = ["line", "line second"];
  const chart = drawing(width, height, "chart", ...grid, ...ticks);
  lanes.forEach(({ trend }, index) => {
    const points = thin(trend).map(({ time, speed }) => [scale.x(time), scale.y(speed)]);
    chart.append(...line(points, names[index], points.length <= 12));
  });
  const readout = document.createElement("p");
  readout.className = "readout";
  const show = (time) => {
    const parts = lanes.flatMap(({ label, trend }, index) => {
      const point = trend.reduce((best, next) =>
        Math.abs(next.time - time) < Math.abs(best.time - time) ? next : best,
      );
      const key = document.createElement("i");
      key.className = names[index];
      return [key, `${label} ${point.speed.toFixed(2)}× (${date(point.time)})  `];
    });
    readout.replaceChildren(...parts);
  };
  chart.addEventListener("pointermove", ({ clientX }) => {
    const box = chart.getBoundingClientRect();
    const share = (((clientX - box.left) / box.width) * width - 34) / (width - 42);
    show(scale.from + share * (scale.to - scale.from));
  });
  chart.addEventListener("pointerleave", () => show(scale.to));
  show(scale.to);
  const figure = document.createElement("div");
  figure.append(chart, readout);
  return figure;
}
