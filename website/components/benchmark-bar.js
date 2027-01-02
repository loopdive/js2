// The bar of every speed chart, on the homepage, the benchmark page, the npm page and the Python page. It holds both speeds
// of a program: blue its first run (cold), red below it its speed after many (warm). Each is relative to the baseline (V8,
// unless the page says otherwise) in the same state, so one mark at 1× stands for both, and the scale is linear (#11104):
// a program with a quarter of the baseline's speed gets a quarter of the way to the mark.
//
// A lane has these two speeds as `cold` and `warm`. Null was not measured.

/** Where a scale can end. */
const ENDS = [2, 4, 10, 20, 40, 100];

/**
 * The scale for the speeds of `lanes`: the smallest that holds two thirds of them. So a few programs that are many
 * times as fast do not squeeze the others; their bars end in an arrow. `states` names what blue and red stand for where
 * that is not the first run and the speed after many.
 */
export function speedRange(lanes, { baseline = "V8", states = ["cold", "warm"] } = {}) {
  const speeds = lanes.flatMap(({ cold, warm }) => [cold, warm]).filter(Boolean);
  const end =
    ENDS.find((each) => speeds.filter((speed) => speed <= each).length >= (speeds.length * 2) / 3) ?? ENDS.at(-1);
  return { end, baseline, states, cutsOff: speeds.some((speed) => speed > end) };
}

/** Where a speed stands on a scale, as a share of its width. Behind the last step is some room. */
const barPosition = (speed, { end }) => speed / (end * 1.05);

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
  .bar { display: grid; grid-template-columns: 6ch 6ch 1fr; gap: 14px; align-items: center; font-family: var(--mono, monospace); font-size: 13px; }
  .track { position: relative; height: 22px; border-radius: 4px; background: rgba(150, 170, 210, 0.08); }
  .fill { position: absolute; top: 0; bottom: 0; min-width: 3px; border-radius: 4px; animation: grow 1.2s ease-out; }
  .speeds .fill.cold { bottom: calc(50% + 1px); }
  .speeds .fill.warm { top: calc(50% + 1px); }
  .speeds .fill { border-radius: 3px; }
  .fill.beyond { border-radius: 3px 0 0 3px; clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 50%, calc(100% - 6px) 100%, 0 100%); }
  .mark { position: absolute; top: -5px; bottom: -5px; width: 2px; margin-left: -1px; box-shadow: 0 0 0 1px rgba(6, 10, 20, 0.7); }
  .mark.cold { background: repeating-linear-gradient(#b9d5ff 0 4px, transparent 4px 6px); box-shadow: none; }
  .mark.warm { background: #fff; }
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
  @media (max-width: 860px) { .bar { grid-template-columns: 6ch 6ch 1fr; gap: 6px; font-size: 12px; } }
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
const barInWords = (lane, { baseline, states }) =>
  KINDS.flatMap((kind, index) => (lane[kind] ? `${states[index]} ${factor(lane[kind])} of ${baseline}` : [])).join(
    ", ",
  );

function speedFill(kind, speed, range) {
  const isBeyond = speed > range.end;
  return placed(`fill ${kind}${isBeyond ? " beyond" : ""}`, 0, isBeyond ? 1 : barPosition(speed, range));
}

/**
 * The bar of a lane on a scale (`speedRange`), after its two figures: behind the bar they would seem to belong to the next
 * column (#10130).
 */
export function speedBar(lane, range) {
  const fills = KINDS.filter((kind) => lane[kind]).map((kind) => speedFill(kind, lane[kind], range));
  const track = element("div", "track", ...fills, placed("mark warm", barPosition(1, range)));
  const bar = element("div", "bar speeds", ...KINDS.map((kind) => figure(kind, lane[kind])), track);
  bar.setAttribute("role", "img");
  bar.title = barInWords(lane, range);
  bar.setAttribute("aria-label", bar.title);
  return bar;
}

/** The names of the figures, the mark and the scale, above a column of bars. Five steps fit on a phone. */
export function speedScale(range) {
  const { end, baseline, states, cutsOff } = range;
  const steps = [0, 0.25, 0.5, 0.75, 1].map((share) => {
    const step = element("span", "", `${share * end}×`);
    step.style.left = percent(barPosition(share * end, range));
    return step;
  });
  const key = [
    element("span", "", element("i", "mark warm"), `${baseline} (1×)`),
    ...(cutsOff ? [element("span", "", element("i", "fill beyond"), "beyond the scale")] : []),
    element("span", "better", "higher is better"),
  ];
  return element(
    "div",
    "bar heading",
    ...KINDS.map((kind, index) => element("span", `value ${kind}`, states[index])),
    element("div", "", element("div", "key", ...key), element("div", "scale", ...steps)),
  );
}
