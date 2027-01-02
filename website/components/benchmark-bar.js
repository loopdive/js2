// The bar of every speed chart, on the homepage, the benchmark page, the npm page and the Python page. One bar holds both
// speeds of a program: blue up to its first run (cold), red from there to its speed after many (warm). Two marks show the
// same two speeds of the baseline (V8, unless the page says otherwise).
//
// Every position is a speed relative to the warm baseline, on a linear scale (#11104, #11119): a program with a quarter of
// its speed gets a quarter of the way to its mark. A first run can be thousands of times slower than later ones. Blue is then
// only a line at the start, and the figure before the bar says how it compares.
//
// A lane has `cold` and `warm`, relative to the baseline's own first run and its speed after many, and two speeds relative
// to the warm baseline: `first` of its own first run and `baselineCold` of the baseline's. Null was not measured.

/** Where a scale can end. */
const ENDS = [2, 4, 10, 20, 40, 100];

/**
 * The scale for `lanes`: the smallest that holds the bars of two thirds of them, or the largest. So a few programs that are
 * many times as fast do not squeeze the others; their bars end in an arrow. `states` names what blue and red stand for
 * where that is not the first run and the speed after many.
 */
export function speedRange(lanes, { baseline = "V8", states = ["cold", "warm"] } = {}) {
  const speeds = lanes.map(({ first, warm }) => Math.max(first, warm)).filter(Boolean);
  const end =
    ENDS.find((each) => speeds.filter((speed) => speed <= each).length >= (speeds.length * 2) / 3) ?? ENDS.at(-1);
  return { end, baseline, states, cutsOff: speeds.some((speed) => speed > end) };
}

/** Where a speed stands on a scale, as a share of its width. Behind the last step is some room. */
const barPosition = (speed, { end }) => (speed > end ? 1 : speed / (end * 1.05));

const percent = (share) => `${(share * 100).toFixed(2)}%`;

/** The colors of a part of a bar, which gets brighter towards its end, and of its figure. */
export const tint = (from, to, text) => ({
  fill: `linear-gradient(to right, rgba(${from}, 0.35), rgb(${to}))`,
  text: `rgb(${text})`,
});

export const SPEED_TINTS = {
  cold: tint("50, 120, 240", "70, 140, 255", "120, 180, 255"),
  warm: tint("240, 70, 60", "250, 100, 85", "255, 150, 130"),
};

const KINDS = Object.keys(SPEED_TINTS);

export const tintStyle = ([name, { fill, text }]) => `
  :host { --${name}: ${text}; }
  .value.${name} { color: ${text}; }
  .fill.${name} { background: ${fill}; }`;

export const BAR_STYLE = `
  .bar { display: grid; grid-template-columns: 7ch 7ch 1fr; gap: 14px; align-items: center; font-family: var(--mono, monospace); font-size: 13px; }
  .track { position: relative; height: 22px; border-radius: 4px; background: rgba(150, 170, 210, 0.08); }
  .fill { position: absolute; top: 0; bottom: 0; min-width: 3px; border-radius: 4px; animation: grow 1.2s ease-out; }
  .fill + .fill { border-radius: 0 4px 4px 0; }
  /* The first part lies on top, so it is seen where it is only a few pixels long. */
  .fill:has(+ .fill) { z-index: 1; border-top-right-radius: 0; border-bottom-right-radius: 0; }
  .fill.beyond { border-radius: 3px 0 0 3px; clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 50%, calc(100% - 6px) 100%, 0 100%); }
  .mark { position: absolute; z-index: 2; top: -5px; bottom: -5px; width: 2px; margin-left: -1px; box-shadow: 0 0 0 1px rgba(6, 10, 20, 0.7); }
  .mark.cold { background: repeating-linear-gradient(#b9d5ff 0 4px, transparent 4px 6px); box-shadow: none; }
  .mark.warm { background: #fff; }
  .bar > .caption { display: none; margin-top: -8px; font-size: 11px; line-height: 1.3; color: var(--fg-faint); }
  .value.none { color: var(--fg-faint); }
  .scale { position: relative; height: 20px; font-size: 11px; color: var(--fg-faint); }
  .scale span { position: absolute; bottom: 0; transform: translateX(-50%); white-space: nowrap; }
  .key { display: flex; flex-wrap: wrap; gap: 2px 18px; font-size: 11px; color: var(--fg-soft); }
  .key .fill { position: static; display: inline-block; width: 11px; height: 11px; margin: 0 7px 0 0; border-radius: 2px; vertical-align: -1px; animation: none; }
  .key .fill.beyond { background: var(--fg-faint); }
  .key .mark { position: static; display: inline-block; height: 11px; margin: 0 7px 0 0; vertical-align: -1px; }
  .heading { align-items: end; }
  .heading .value { font-size: 11px; }
  ${Object.entries(SPEED_TINTS).map(tintStyle).join("")}
  @keyframes grow { from { width: 0; } }
  @media (prefers-reduced-motion: reduce) { .fill { animation: none; } }
  @media (max-width: 860px) {
    .bar { gap: 6px; font-size: 12px; }
    /* There the heading is soon out of sight, so the first speed bar of each program says again what it shows. */
    .bar > .caption { margin-top: 0; }
    tbody tr:nth-child(1 of :has(.bar:not(.sizes))) .bar > .caption { display: block; }
    tbody tr:nth-child(1 of :has(.bar:not(.sizes))) .bar > .caption.key { display: flex; }
  }
`;

export function element(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

/** At most six characters, as wide as the columns of the figures. */
const factor = (speed) =>
  speed < 0.01 ? "<0.01×" : `${speed.toFixed(speed < 0.1 ? 3 : speed < 10 ? 2 : speed < 100 ? 1 : 0)}×`;

function figure(kind, speed) {
  if (speed) return element("span", `value ${kind}`, factor(speed));
  const none = element("span", "value none", "–");
  none.title = "Not measured yet";
  return none;
}

/** A part of a track, at a share of its width. */
export const placed = (className, left, width) => {
  const node = element("div", className);
  node.style.left = percent(left);
  if (width !== undefined) node.style.width = percent(width);
  return node;
};

/** The bar of a lane in words, for who cannot see it or points at it. */
function barInWords(lane, { baseline, states }) {
  const own = KINDS.flatMap((kind, index) =>
    lane[kind] ? `${states[index]} ${factor(lane[kind])} of ${baseline}` : [],
  );
  const other = lane.baselineCold
    ? [`${baseline} itself ${states[0]} ${factor(lane.baselineCold)} of ${states[1]}`]
    : [];
  return [...own, ...other].join(", ");
}

/** An entry of a legend: what a part of a bar (`fill`) or a line (`mark`) of a `kind` stands for. */
export const keyOf = (shape, kind, name) => element("span", "", element("i", `${shape} ${kind}`), name);

/**
 * A bar with its two figures before it: behind the bar they would seem to belong to the next column (#10130). `figures` are
 * `[node, name]`. Their names and `legend` stand below where the style shows a `caption`. It says `words` to who cannot see
 * it or points at it.
 */
export function barWith(className, words, figures, track, legend) {
  const names = figures.map(([, name]) => element("span", "caption", name));
  const nodes = figures.map(([node]) => node);
  const bar = element("div", `bar ${className}`, ...nodes, track, ...names, element("div", "caption key", ...legend));
  bar.setAttribute("role", "img");
  bar.title = words;
  bar.setAttribute("aria-label", words);
  return bar;
}

const marksOf = ({ baseline, states }) =>
  KINDS.map((kind, index) => keyOf("mark", kind, `${baseline} ${states[index]}`));

/**
 * The bar of a lane on a scale (`speedRange`). A program that got slower after its first run shows its warm speed as a red
 * line inside the blue.
 */
export function speedBar(lane, range) {
  const at = (speed) => barPosition(speed, range);
  const coldEnd = lane.first ? at(lane.first) : 0;
  const warmEnd = at(lane.warm);
  const fill = (kind, speed, from, width) =>
    speed ? [placed(`fill ${kind}${speed > range.end ? " beyond" : ""}`, from, width)] : [];
  const cold = fill("cold", lane.first, 0, coldEnd);
  const warm = fill("warm", lane.warm, Math.min(coldEnd, warmEnd), Math.max(0, warmEnd - coldEnd));
  const track = element(
    "div",
    "track",
    // The one that ends first comes first and lies on top.
    ...(warmEnd < coldEnd ? [...warm, ...cold] : [...cold, ...warm]),
    ...(lane.baselineCold ? [placed("mark cold", at(lane.baselineCold))] : []),
    placed("mark warm", at(1)),
  );
  const figures = KINDS.map((kind, index) => [figure(kind, lane[kind]), range.states[index]]);
  return barWith("speeds", barInWords(lane, range), figures, track, marksOf(range));
}

/** The names of the figures, the marks and the scale, above a column of bars. Five steps fit on a phone. */
export function speedScale(range) {
  const { end, states, cutsOff } = range;
  const steps = [0, 0.25, 0.5, 0.75, 1].map((share) => {
    const step = element("span", "", `${share * end}×`);
    step.style.left = percent(barPosition(share * end, range));
    return step;
  });
  const key = [
    ...marksOf(range),
    ...(cutsOff ? [keyOf("fill", "beyond", "beyond the scale")] : []),
    element("span", "better", "higher is better"),
  ];
  return element(
    "div",
    "bar heading",
    ...KINDS.map((kind, index) => element("span", `value ${kind}`, states[index])),
    element("div", "", element("div", "key", ...key), element("div", "scale", ...steps)),
  );
}
