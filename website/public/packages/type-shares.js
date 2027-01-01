// How much the compiler knows of a package's types (`types`, `runs`, `repeated` and `guessable` of its performance
// report, written by scripts/package-modules/observed-types.mts).

import { element } from "../shared/element.js";

const PROOFS = [
  ["proven", "proven: the compiler knows the type, nothing is checked"],
  ["guessed", "guessed: a check at run time leads to code for one type, beside general code or without it"],
  ["dynamic", "dynamic: the program finds out each time what the value is"],
];

/** The percentages of the three, rounded so that they make 100 together. */
function percentages(counts) {
  const all = PROOFS.reduce((sum, [proof]) => sum + counts[proof], 0);
  let [sum, before] = [0, 0];
  return PROOFS.map(([proof]) => {
    sum += counts[proof];
    const upTo = Math.round((sum / all) * 100);
    const percentage = upTo - before;
    before = upTo;
    return { proof, percentage };
  });
}

function row(title, counts) {
  const shares = percentages(counts);
  const bar = element("div", { className: "shares", ariaHidden: "true" });
  for (const { proof, percentage } of shares)
    bar.append(element("span", { className: proof, style: `flex-grow: ${percentage}` }));
  const figures = shares.map(({ proof, percentage }) =>
    element("span", { className: proof }, element("strong", {}, `${percentage} %`), ` ${proof}`),
  );
  return element("div", { className: "share-row" }, element("h4", { textContent: title }), bar, ...figures);
}

export function typeShares({ types, runs, repeated, guessable }) {
  const count = Object.values(types).reduce((sum, part) => sum + part, 0);
  const notes = [
    `Counted are the ${count.toLocaleString("en")} operations of the source that need to know a type: calculations, comparisons, conditions, calls, and reading or writing a property. Each counts once, by its worst part. What the compiler removed is not counted.`,
    "A property that is looked up by its name counts as dynamic, also where a cache makes the lookup short.",
  ];
  if (repeated > 0)
    notes.push(
      `More could be guessed: of the ${repeated.toLocaleString("en")} dynamic operations that ran more than once in the examples and showed all their operands, ${Math.floor((guessable / repeated) * 100)} % always saw the same type.`,
    );
  return element(
    "div",
    { className: "types" },
    row("In the source", types),
    row("Weighted by how often the examples run them", runs),
    element("ul", { className: "facts" }, ...PROOFS.map(([, meaning]) => element("li", { textContent: meaning }))),
    ...notes.map((textContent) => element("p", { className: "facts", textContent })),
  );
}
