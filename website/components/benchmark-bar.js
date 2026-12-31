// The bar of every speed chart, on the homepage and on the benchmark page: a cold run is blue, a warm run is red, and
// the white line is the baseline (V8, unless the page says otherwise).
//
// Every bar has the same scale, so the baseline stands at the same place everywhere and no bar is cut off.

/** Where the baseline stands in a bar, and how often the speed doubles between it and the end of the bar. */
const BASELINE = 0.36;
const DOUBLINGS = 6;
const MARKS = [4, 16];

/** The filled share of a bar. Up to the baseline it is proportional to the speed, beyond it every doubling adds the same. */
export const barLength = (speed) =>
  speed <= 1 ? speed * BASELINE : Math.min(1, BASELINE + (Math.log2(speed) / DOUBLINGS) * (1 - BASELINE));

const percent = (share) => `${(share * 100).toFixed(2)}%`;

const tint = (track, from, to) => ({
  track: `linear-gradient(to right, rgba(${track}, 0.18), rgba(${track}, 0.05))`,
  fill: `linear-gradient(to right, rgba(${from}, 0.35), rgb(${to}))`,
  text: `rgb(${to})`,
});

export const SPEED_TINTS = {
  cold: tint("50, 120, 240", "70, 140, 255", "120, 180, 255"),
  warm: tint("240, 70, 60", "250, 100, 85", "255, 150, 130"),
};

const tintStyle = ([name, { track, fill, text }]) => `
  :host { --${name}: ${text}; }
  .track.${name} { background: ${track}; }
  .track.${name} .fill { background: ${fill}; }`;

export const BAR_STYLE = `
  .bar { display: grid; grid-template-columns: 6ch 1fr; gap: 14px; align-items: center; font-family: var(--mono, monospace); font-size: 13px; }
  .track { position: relative; height: 22px; border-radius: 4px; }
  .fill { height: 100%; border-radius: 4px; animation: grow 1.2s ease-out; }
  .track::after {
    content: ""; position: absolute; top: -5px; bottom: -5px; left: ${percent(BASELINE)}; width: 2px; margin-left: -1px;
    background: rgba(255, 255, 255, 0.78); box-shadow: 0 0 0 1px rgba(6, 10, 20, 0.6);
  }
  .none { color: var(--fg-faint); }
  .scale { grid-column: 2; position: relative; height: 20px; font-size: 11px; color: var(--fg-faint); }
  .scale span { position: absolute; bottom: 0; transform: translateX(-50%); white-space: nowrap; }
  .scale span:first-child { color: var(--fg-soft); }
  ${Object.entries(SPEED_TINTS).map(tintStyle).join("")}
  @keyframes grow { from { width: 0; } }
  @media (prefers-reduced-motion: reduce) { .fill { animation: none; } }
  @media (max-width: 860px) { .bar { grid-template-columns: 5.4ch 1fr; gap: 8px; font-size: 12px; } }
`;

export function element(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

/** The bar of one speed, after its figure: behind the bar the figure would seem to belong to the next column (#10130). `kind` is cold or warm; a speed of null was not measured. */
export function speedBar(kind, speed) {
  const track = element("div", `track ${kind}`);
  if (speed === null) {
    const none = element("span", "value none", "–");
    none.title = "Not measured yet";
    return element("div", "bar", none, track);
  }
  const fill = element("div", "fill");
  fill.style.width = percent(barLength(speed));
  track.append(fill);
  return element("div", "bar", element("span", "value", `${speed.toFixed(speed < 10 ? 2 : 1)}×`), track);
}

/** The scale above a column of bars. */
export function speedScale(baseline) {
  const scale = element("div", "scale");
  for (const speed of [1, ...MARKS]) {
    const mark = element("span", "", speed === 1 ? baseline : `${speed}×`);
    mark.style.left = percent(barLength(speed));
    scale.append(mark);
  }
  return element("div", "bar", scale);
}
