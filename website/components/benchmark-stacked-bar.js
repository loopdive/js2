// A bar whose parts stand one after another and add up, for charts where the whole counts: times (benchmark-runtime-bar.js)
// and sizes (benchmark-size-bar.js). The thin bar below it is the same for the baseline (V8, unless the page says otherwise).
//
// The parts of a bar are `[name, amount]` in their order. A chart describes each name as `{ name, fill }`.
import { element, placed } from "./benchmark-bar.js";
import { sumOf } from "./benchmark-speed-data.js";

export const STACKED_STYLE = `
  .stacked .value { white-space: nowrap; }
  .track .part { position: absolute; }
  .stacked .own { top: 0; height: 64%; }
  .stacked .baseline { bottom: 0; height: 22%; opacity: 0.75; }
  .key .part { display: inline-block; width: 11px; height: 11px; margin: 0 7px 0 0; border-radius: 2px; vertical-align: -1px; }
  .key .part.thin { height: 4px; vertical-align: 3px; background: var(--fg-faint); }
`;

export const partStyle = (kinds) =>
  Object.entries(kinds)
    .map(([part, { fill }]) => `.part.${part} { background: ${fill}; }`)
    .join("\n  ");

function stacked(className, parts, longest) {
  let from = 0;
  return parts.map(([part, amount]) => {
    const node = placed(`part ${className} ${part}`, from / longest, amount / longest);
    from += amount;
    return node;
  });
}

/** Both bars on a scale that ends at `longest`. Parts that were not measured are null. */
export const stackedTrack = (own, baseline, longest) =>
  element(
    "div",
    "track",
    ...(own ? stacked("own", own, longest) : []),
    ...(baseline ? stacked("baseline", baseline, longest) : []),
  );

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

/** The names of those `kinds` that are in one of `bars`, of the thin bar, and how to read them. */
export function partKey(kinds, bars, baselineName) {
  const shown = new Set(bars.flatMap((parts) => (parts ?? []).map(([part]) => part)));
  const keys = Object.entries(kinds)
    .filter(([part]) => shown.has(part))
    .map(([part, { name }]) => element("span", "", element("i", `part ${part}`), name));
  const thin = element("span", "", element("i", "part thin"), baselineName);
  const note = element("span", "better", "lower is better, each program has its own scale");
  return element("div", "key", ...keys, thin, note);
}
