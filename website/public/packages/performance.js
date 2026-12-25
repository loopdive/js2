// The performance report of a package (<name>.performance.json, scripts/package-modules/build.mts): where its examples
// spend their time, and what the compiler could not prove there.

import { element } from "../shared/element.js";

const FUNCTIONS = 15;
const PLACES = 8;
const UNPROVEN = 10;

const percent = (share) => `${(share * 100).toFixed(1)} %`;
const times = (count) => (count > 1 ? ` (${count} times)` : "");

/** The text with what stands between backquotes as code. */
const withCode = (text) => text.split("`").map((part, i) => (i % 2 ? element("code", { textContent: part }) : part));

function place({ line, work, reason, fix, count }) {
  const because = reason ? `, because ${reason}` : "";
  const fixes = fix ? [element("div", { className: "facts" }, ...withCode(`Fix: ${fix}`))] : [];
  return element(
    "li",
    {},
    element("code", {}, `line ${line}`),
    ...withCode(` ${work}${times(count)}${because}`),
    ...fixes,
  );
}

function functionRow({ name, file, line, time, placeCount, places }) {
  const shown = places.slice(0, PLACES);
  const rest = placeCount - shown.reduce((sum, { count }) => sum + count, 0);
  const more = rest > 0 ? [element("li", { className: "facts", textContent: `and ${rest} more` })] : [];
  const where = element("span", { className: "facts", textContent: `${file.replace(/^node_modules\//, "")}:${line}` });
  const meter = element("meter", { value: time, textContent: percent(time) });
  const summary = element("summary", {}, element("strong", {}, percent(time)), meter, element("code", {}, name), where);
  const list = shown.length > 0 ? element("ul", {}, ...shown.map(place), ...more) : "Nothing slow is left here.";
  return element("details", {}, summary, list);
}

function unprovenRow({ name, count, cost }) {
  return element("li", {}, ...withCode(`${name}: ${count} ${count === 1 ? "place" : "places"}, ${percent(cost)}`));
}

/** The section about the speed of `pkg`. */
export async function performanceSection(pkg) {
  const response = await fetch(`./${pkg.name}.performance.json`);
  if (!response.ok) return element("p", { textContent: `The report failed to load: HTTP ${response.status}` });
  const { functions, unproven } = await response.json();
  return element(
    "div",
    { className: "performance" },
    element("p", {
      className: "facts",
      textContent:
        "Measured in Node while the examples above run again and again, in the module before its last optimization. Open a function to see what it decides at run time " +
        "because the compiler could not prove a type. The js2 command writes this report for every program.",
    }),
    ...functions
      .filter(({ time }) => time > 0)
      .slice(0, FUNCTIONS)
      .map(functionRow),
    element("h4", { textContent: "What has no proven type, with its share of the estimated cost" }),
    element("ul", {}, ...unproven.slice(0, UNPROVEN).map(unprovenRow)),
  );
}
