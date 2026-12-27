// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7146 — `keys.sort().join(",")` on a module-level `const keys = []` filled by
// `for…in` emitted invalid wasm under native strings: the storage vec holds
// externref elements, but the native join skips its receiver probe for a
// `.sort()` receiver and took the checker's `string[]` vec type instead. Each
// row is diffed against native JS on the standalone lane.
import { describe } from "vitest";
import { programsAgreeWithNode } from "../helpers/rows-in-one-module.js";

// Keys are enumerated already in order: the comparator-less `sort()` of an
// externref-element vec is still a no-op on these lanes (#2502 fallback), a
// separate gap this file does not pin. The comparator row uses real reordering.
const FILL = `const keys = [];\nfor (const k in { a: 1, b: 2, c: 3 }) keys.push(k);\n`;

describe("#7146 native join of a sorted array reads the storage vec", () => {
  const rows: [string, string, string][] = [
    ["for…in keys, sort().join(sep)", FILL, `keys.sort().join(",")`],
    ["for…in keys, sort().join()", FILL, `keys.sort().join()`],
    ["for…in keys, sort().toString()", FILL, `keys.sort().toString()`],
    ["for…in keys, sort(cmp).join(sep)", FILL, `keys.sort((x, y) => (x < y ? 1 : -1)).join("-")`],
    ["top-level for…in + sort().join", `${FILL}const s = keys.sort().join(",");\n`, `s`],
    ["top-level sort(cmp).join", `${FILL}const s = keys.sort((x, y) => (x < y ? 1 : -1)).join("-");\n`, `s`],
    ["top-level push-grown", `const t = [];\nt.push("y");\nt.push("z");\nconst s = t.sort().join();\n`, `s`],
    ["top-level literal", `const t = ["c", "a", "b"];\nconst s = t.sort().join("|");\n`, `s`],
    ["push-grown", `const a = [];\na.push("y");\na.push("z");\n`, `a.sort().join()`],
    ["literal", `const l = ["c", "a", "b"];\n`, `l.sort().join("|")`],
    ["unsorted join (control)", FILL, `keys.join("+")`],
    ["reverse().join", FILL, `keys.reverse().join()`],
    ["slice().join", FILL, `keys.slice(1).join()`],
    ["concat().join", FILL, `keys.concat(["q"]).join()`],
    ["sort().indexOf", FILL, `keys.sort().indexOf("b")`],
    ["sort().includes", FILL, `keys.sort().includes("a")`],
    // Chains whose `.sort()` receiver is not an identifier (#7146 review). The
    // reverse row sorts with a comparator: comparator-less sort is #7151.
    ...[
      `keys.slice().sort().join(",")`,
      `keys.sort().sort().join()`,
      `keys.reverse().sort((x, y) => (x < y ? -1 : 1)).join()`,
      `keys.concat([]).sort().join()`,
      `keys.sort((x, y) => (x < y ? -1 : 1)).sort().join()`,
      `keys.filter((x) => x !== "b").sort().join(",")`,
      `keys.filter((x) => x !== "b").join(",")`,
    ].map((e): [string, string, string] => [`top-level ${e}`, `${FILL}const s = ${e};\n`, `s`]),
  ];
  programsAgreeWithNode(
    rows.map(([name, prelude, expr]) => [name, `${prelude}export function test() { return String(${expr}); }`]),
    { extension: "js" },
  );
});
