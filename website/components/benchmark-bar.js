// The bar of every speed chart, on the homepage, the benchmark page, the npm page and the Python page. One bar holds both
// speeds of a program: blue up to its first run (cold), red from there to its speed after many (warm). Two marks show the
// same two speeds of the baseline (V8, unless the page says otherwise).
//
// Every position is a speed relative to the warm baseline, on a logarithmic scale. There the same factor is the same length
// everywhere, so the distance from an end of the bar to the mark of its color is the figure beside the bar (medians aside).
//
// A lane has `cold` and `warm`, relative to the baseline's own first run and its speed after many, and two speeds relative
// to the warm baseline: `first` of its own first run and `baselineCold` of the baseline's. Null was not measured.

/**
 * The scale that shows all speeds of `lanes`. Its ends are powers of ten and reach from at least 0.05× to 2×, with some
 * room. `states` names what blue and red stand for where that is not the first run and the speed after many.
 */
export function speedRange(lanes, { baseline = "V8", states = ["cold", "warm"] } = {}) {
  const speeds = lanes.flatMap(({ first, warm, baselineCold }) => [first, warm, baselineCold]).filter(Boolean);
  const from = Math.log10(Math.min(0.05, ...speeds) / 2);
  return { from, to: Math.log10(Math.max(2, ...speeds) * 1.25), baseline, states };
}

/** Where a speed stands on a scale, as a share of its width. */
export const barPosition = (speed, { from, to }) => (Math.log10(speed) - from) / (to - from);

const percent = (share) => `${(share * 100).toFixed(2)}%`;

const tint = (from, to, text) => ({
  fill: `linear-gradient(to right, rgba(${from}, 0.35), rgb(${to}))`,
  text: `rgb(${text})`,
});

export const SPEED_TINTS = {
  cold: tint("50, 120, 240", "70, 140, 255", "120, 180, 255"),
  warm: tint("240, 70, 60", "250, 100, 85", "255, 150, 130"),
};

const tintStyle = ([name, { fill, text }]) => `
  :host { --${name}: ${text}; }
  .value.${name} { color: ${text}; }
  .fill.${name} { background: ${fill}; }`;

/** For `problemCell`, which BAR_STYLE includes. */
export const PROBLEM_STYLE = `
  .problem summary { width: fit-content; cursor: pointer; }
  .problem summary:hover { color: var(--fg); }
  tr:has(.problem [open]) > .build { vertical-align: top; }
  .problem pre { text-align: left; max-height: 320px; margin: 8px 0 4px; overflow: auto; font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
`;

export const BAR_STYLE = `
  .bar { display: grid; grid-template-columns: 6ch 6ch 1fr; gap: 14px; align-items: center; font-family: var(--mono, monospace); font-size: 13px; }
  .track { position: relative; height: 22px; border-radius: 4px; background: rgba(150, 170, 210, 0.08); }
  .fill { position: absolute; top: 0; bottom: 0; min-width: 3px; border-radius: 4px; animation: grow 1.2s ease-out; }
  .fill.cold + .fill.warm { border-radius: 0 4px 4px 0; }
  .mark { position: absolute; top: -5px; bottom: -5px; width: 2px; margin-left: -1px; box-shadow: 0 0 0 1px rgba(6, 10, 20, 0.7); }
  .mark.cold { background: repeating-linear-gradient(#b9d5ff 0 4px, transparent 4px 6px); box-shadow: none; }
  .mark.warm { background: #fff; }
  .value.none { color: var(--fg-faint); }
  .scale { position: relative; height: 20px; font-size: 11px; color: var(--fg-faint); }
  .scale span { position: absolute; bottom: 0; transform: translateX(-50%); white-space: nowrap; }
  .key { display: flex; flex-wrap: wrap; gap: 2px 18px; font-size: 11px; color: var(--fg-soft); }
  .key .mark { position: static; display: inline-block; height: 11px; margin: 0 7px 0 0; vertical-align: -1px; }
  .heading { align-items: end; }
  .heading .value { font-size: 11px; }
  ${PROBLEM_STYLE}
  ${Object.entries(SPEED_TINTS).map(tintStyle).join("")}
  @keyframes grow { from { width: 0; } }
  @media (prefers-reduced-motion: reduce) { .fill { animation: none; } }
  @media (max-width: 860px) { .bar { grid-template-columns: 6ch 6ch 1fr; gap: 6px; font-size: 12px; } }
`;

export function element(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

/** Why a lane has no speed: a few words, which open to the whole message where there is one in `error`. */
export function problemCell({ problem, error }) {
  if (!error) return element("td", "problem", problem);
  return element("td", "problem", element("details", "", element("summary", "", problem), element("pre", "", error)));
}

/** At most six characters, as wide as the columns of the figures. */
const factor = (speed) =>
  speed < 0.01 ? "<0.01×" : `${speed.toFixed(speed < 0.1 ? 3 : speed < 10 ? 2 : speed < 100 ? 1 : 0)}×`;

const SMALL_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
/** 0.001×, and 10⁻⁴× where the zeros get hard to count. */
const powerOfTen = (power) =>
  power > -4 ? `${10 ** power}×` : `10⁻${String(-power).replace(/\d/g, (digit) => SMALL_DIGITS[digit])}×`;

function figure(kind, speed) {
  if (speed) return element("span", `value ${kind}`, factor(speed));
  const none = element("span", "value none", "–");
  none.title = "Not measured yet";
  return none;
}

const placed = (className, left, width) => {
  const node = element("div", className);
  node.style.left = percent(left);
  if (width !== undefined) node.style.width = percent(width);
  return node;
};

/** The bar of a lane in words, for who cannot see it or points at it. */
function barInWords({ cold, warm, baselineCold }, { baseline, states }) {
  const own = [cold, warm].map((speed, index) => speed && `${states[index]} ${factor(speed)} of ${baseline}`);
  const other = baselineCold && `${baseline} itself ${states[0]} ${factor(baselineCold)} of ${states[1]}`;
  return [...own, other].filter(Boolean).join(", ");
}

/**
 * The bar of a lane on a scale (`speedRange`), after its two figures: behind the bar they would seem to belong to the next
 * column (#10130). A program that got slower after its first run shows its warm speed as a red line inside the blue.
 */
export function speedBar(lane, range) {
  const at = (speed) => barPosition(speed, range);
  const { first } = lane;
  const coldEnd = first ? at(first) : 0;
  const warmEnd = at(lane.warm);
  const track = element(
    "div",
    "track",
    ...(first ? [placed("fill cold", 0, coldEnd)] : []),
    placed("fill warm", Math.min(coldEnd, warmEnd), Math.max(0, warmEnd - coldEnd)),
    ...(lane.baselineCold ? [placed("mark cold", at(lane.baselineCold))] : []),
    placed("mark warm", at(1)),
  );
  const bar = element("div", "bar", figure("cold", lane.cold), figure("warm", lane.warm), track);
  bar.setAttribute("role", "img");
  bar.title = barInWords(lane, range);
  bar.setAttribute("aria-label", bar.title);
  return bar;
}

/** The names of the figures, the marks and the scale, above a column of bars. Five steps fit on a phone. */
export function speedScale(range) {
  const scale = element("div", "scale");
  const powers = Array.from({ length: Math.ceil(range.to - range.from) }, (_, index) => Math.ceil(range.from) + index);
  const every = Math.ceil(powers.length / 5);
  for (const power of powers.filter((each) => each % every === 0 && each < range.to)) {
    const step = element("span", "", powerOfTen(power));
    step.style.left = percent(barPosition(10 ** power, range));
    scale.append(step);
  }
  const { baseline, states } = range;
  const kinds = ["cold", "warm"];
  const names = kinds.map((kind, index) => element("span", `value ${kind}`, states[index]));
  const marks = kinds.map((kind, index) =>
    element("span", "", element("i", `mark ${kind}`), `${baseline} ${states[index]}`),
  );
  return element("div", "bar heading", ...names, element("div", "", element("div", "key", ...marks), scale));
}
