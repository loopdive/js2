// The parts that the pages under /demos/ are made of: source files side by side, and tables.
import { element } from "./element.js";
import { highlighted } from "./highlight.js";

/** `sources`: `{ title, about, text, language }` of each file, whose language is else the extension in its title. */
export const sourcePanes = (sources) =>
  element(
    "div",
    { className: "panes" },
    ...sources.map(({ title, about, text, language = title.split(".").pop() }) =>
      element(
        "div",
        {},
        element("h3", { textContent: title }),
        element("p", { className: "facts", textContent: about }),
        element("pre", { tabIndex: 0 }, ...highlighted(text, language)),
      ),
    ),
  );

const heading = ({ title, about }, scope) =>
  element("th", { scope }, title, ...(about ? [element("span", { textContent: about })] : []));

/** A table with a heading, `{ title, about }`, for each column and row. `cells[row][column]` are its empty cells. */
export function table(corner, columns, rows) {
  const cells = rows.map(() => columns.map(() => element("td")));
  const head = element("tr", {}, heading({ title: corner }, "col"), ...columns.map((column) => heading(column, "col")));
  const body = rows.map((row, index) => element("tr", {}, heading(row, "row"), ...cells[index]));
  const content = element("table", {}, element("thead", {}, head), element("tbody", {}, ...body));
  return { node: element("div", { className: "table" }, content), cells };
}

/** Three significant digits, in the unit that fits. */
export function duration(milliseconds) {
  const [value, unit] = milliseconds < 1 ? [milliseconds * 1000, "µs"] : [milliseconds, "ms"];
  return `${Number(value.toPrecision(3)).toLocaleString("en-US")} ${unit}`;
}
