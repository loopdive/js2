// A bar whose parts stand one after another and add up, for charts where the whole counts: times (benchmark-runtime-bar.js)
// and sizes (benchmark-size-bar.js). It looks like the bar of a speed (benchmark-bar.js), lines for the baseline included (V8,
// unless the page says otherwise).
//
// The parts of a bar are `[name, amount]` in their order. A chart describes each name as `{ name, tint }`, and each line as
// `{ name, kind, at }`, where `at` says which amount of the baseline's parts it stands for.
import { element, placed, tintStyle } from "./benchmark-bar.js";
import { sumOf } from "./benchmark-speed-data.js";

export const STACKED_STYLE = `
  .stacked .value { white-space: nowrap; }
  .stacked .fill:has(+ .fill) { border-top-right-radius: 0; border-bottom-right-radius: 0; }
  .key .fill { position: static; display: inline-block; width: 11px; height: 11px; margin: 0 7px 0 0; border-radius: 2px; vertical-align: -1px; animation: none; }
`;

export const partStyle = (kinds) =>
  Object.entries(kinds)
    .map(([part, { tint }]) => tintStyle([part, tint]))
    .join("");

/** What the scale of the bars `all` ends at, with some room behind the longest. */
export const scaleOf = (all) => Math.max(...all.map((parts) => sumOf(parts ?? []))) * 1.04;

/** The parts of a program, and the `lines` of the baseline, on a scale that ends at `end`. Null was not measured. */
export function stackedTrack(own, baseline, { end, lines }) {
  let from = 0;
  const fills = (own ?? []).map(([part, amount]) => {
    const fill = placed(`fill ${part}`, from / end, amount / end);
    from += amount;
    return fill;
  });
  const marks = baseline ? lines.map(({ kind, at }) => placed(`mark ${kind}`, at(baseline) / end)) : [];
  return element("div", "track", ...fills, ...marks);
}

export const figure = (kind, parts, write) =>
  parts ? element("span", `value ${kind}`, write(sumOf(parts))) : element("span", "value none", "–");

/** The whole and its parts in words. */
export const inWords = (title, parts, kinds, write) =>
  `${title} ${write(sumOf(parts))}: ${parts.map(([part, amount]) => `${kinds[part].name} ${write(amount)}`).join(", ")}`;

/** A bar that says `words` to who cannot see it or points at it. */
export function barWith(className, words, ...children) {
  const bar = element("div", `bar stacked ${className}`, ...children);
  bar.setAttribute("role", "img");
  bar.title = words;
  bar.setAttribute("aria-label", words);
  return bar;
}

/** The names of those `kinds` that are in one of `bars`, of the lines, and how to read them. */
export function partKey(kinds, bars, lines) {
  const shown = new Set(bars.flatMap((parts) => (parts ?? []).map(([part]) => part)));
  const names = Object.entries(kinds).filter(([part]) => shown.has(part));
  return element(
    "div",
    "key",
    ...names.map(([part, { name }]) => element("span", "", element("i", `fill ${part}`), name)),
    ...lines.map(({ kind, name }) => element("span", "", element("i", `mark ${kind}`), name)),
    element("span", "better", "lower is better, each program has its own scale"),
  );
}
