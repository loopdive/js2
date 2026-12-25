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

function lines(trend, { x, y }, className) {
  const points = thin(trend);
  const path = points.map(
    ({ time, speed }, index) => `${index ? "L" : "M"}${x(time).toFixed(1)},${y(speed).toFixed(1)}`,
  );
  const dots = points.length > 12 ? [points.at(-1)] : points;
  return [
    shape("path", { d: path.join(""), class: className }),
    ...dots.map(({ time, speed }) => shape("circle", { cx: x(time), cy: y(speed), r: 2.5, class: `${className} dot` })),
  ];
}

const drawing = (width, height, className, ...children) =>
  shape("svg", { viewBox: `0 0 ${width} ${height}`, class: className }, ...children);

/** The shape of one history. Its height shows at least a range of 20 %, so that noise stays small. */
export function sparkline(trend) {
  const [width, height] = [120, 26];
  const points = thin(trend);
  const [from, to] = [points[0].time, points.at(-1).time];
  const speeds = points.map(({ speed }) => speed);
  const middle = (Math.min(...speeds) + Math.max(...speeds)) / 2;
  const range = Math.max(Math.max(...speeds) - Math.min(...speeds), middle * 0.2);
  const scale = {
    x: (time) => 3 + ((time - from) / (to - from || 1)) * (width - 6),
    y: (speed) => height / 2 - ((speed - middle) / range) * (height - 6),
  };
  const chart = drawing(width, height, "sparkline", ...lines(trend, scale, "line"));
  const text = `Warm speed ${trend[0].speed.toFixed(2)}× on ${date(from)}, ${trend.at(-1).speed.toFixed(2)}× on ${date(to)}`;
  chart.append(shape("title", {}, text));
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
  lanes.forEach(({ trend }, index) => chart.append(...lines(trend, scale, names[index])));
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
