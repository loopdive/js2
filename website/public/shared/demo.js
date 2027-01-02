// The parts that the pages under /demos/ are made of: source files side by side, and tables.
import { element, kilobytes } from "./element.js";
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

/** Buttons of which one is pressed. `choose` gets its item. */
export function choice(items, label, choose) {
  const buttons = items.map((item) => element("button", { type: "button", textContent: label(item) }));
  const press = (index) => {
    buttons.forEach((button, each) => button.setAttribute("aria-pressed", each === index));
    choose(items[index]);
  };
  buttons.forEach((button, index) => button.addEventListener("click", () => press(index)));
  return { buttons, press };
}

function heading({ title, about, better }, scope) {
  const notes = [about, better && `${better} is better`].filter(Boolean).join(" · ");
  return element("th", { scope }, title, ...(notes ? [element("span", { textContent: notes })] : []));
}

/** A column with times or sizes. */
export const cost = (column) => ({ ...column, better: "lower" });

/** A table with a heading, `{ title, about, better }`, for each column and row. `cells[row][column]` are its empty cells. */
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

export async function load(file) {
  const response = await fetch(file);
  if (!response.ok) throw new Error(`${file} failed to load: HTTP ${response.status}`);
  return response;
}

/** Lets `buttons` run one at a time over the page: runs side by side would slow each other down. */
export const pressesOf =
  (...buttons) =>
  /** `button` runs `work`, whose answer `status` shows. */
  (button, status, work) => {
    button.addEventListener("click", async () => {
      for (const each of buttons) each.disabled = true;
      try {
        status.textContent = await work(status);
      } catch (error) {
        status.textContent = `Failed: ${error.message}`;
      }
      for (const each of buttons) each.disabled = false;
    });
    button.disabled = false;
  };

const compressed = (bytes) => (bytes < 10_000 ? `${(bytes / 1000).toFixed(1)} kB` : kilobytes(bytes));

/**
 * The figures of `builds`, `{ id, title, about }`, as index.json has them. `show` puts other times into the table. A
 * build without files there is a program that a page cannot load. The warm times are compared with those of `base`.
 */
export function figuresTable(builds, { builds: made, measured }, base = { id: "javascript", name: "JavaScript" }) {
  const columns = [...["Cold", "Warm", "Size, compressed"].map((title) => cost({ title })), { title: "Files" }];
  const { node, cells } = table("Build", columns, builds);
  const show = (times) =>
    builds.forEach(({ id }, row) => {
      if (!times[id]) return;
      const { cold, warm } = times[id];
      const factor = Number((warm / times[base.id].warm).toPrecision(2)).toLocaleString("en-US");
      const compared = id === base.id ? [] : [element("span", { textContent: `${factor} × ${base.name}` })];
      cells[row][0].textContent = duration(cold);
      cells[row][1].replaceChildren(duration(warm / 1000), ...compared);
    });
  builds.forEach(({ id }, row) => {
    const files = made[id]?.files;
    if (!files) {
      for (const cell of cells[row].slice(2)) cell.textContent = "–";
      return;
    }
    cells[row][3].textContent = files.length;
    cells[row][2].textContent = compressed(files.reduce((sum, { gzipBytes }) => sum + gzipBytes, 0));
  });
  show(measured.times);
  const { engine, processor, samples, date } = measured;
  return { node, show, source: `${engine}, ${processor}, median of ${samples} runs, ${date}` };
}
