// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9113) A `let` whose name only an inner binding of the same name writes keeps its value, against Node.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const PROGRAMS: Record<string, string> = {
  "a text beside an inner text": `let r = "a"; { let r = "b"; r += x; if (x > 1) return r; } return r + "!";`,
  "an inner name written before its declaration": `let r = "a"; { try { r = "c"; } catch (e) { x = e.name; } let r = "b"; r = "d"; } return [x, r];`,
  "a loop's text of each turn": `let o = ""; for (let i = 0; i <= x; i++) { let r = "k" + i; { let r = "b"; r += i; o += r; } o += r; } return o;`,
  "a closure over the outer one": `let r = "a"; const g = () => r; { let r = "b"; r += x; } return g() + r;`,
  "a closure that writes the inner one": `let r = "a"; { let r = "b"; const g = () => { r += "c"; }; g(); if (x) return r; } return r;`,
  "an array and an object": `let r = [x, 1], o = { a: x }; { let r = [2], o = { a: 2 }; r = [3, x]; o = { b: 3 }; if (x) return [r, o]; } return [r, o];`,
  "a pattern's name": `let { r } = { r: "q" }; { let r = "b"; r += x; if (x) return r; } return r;`,
  "a for-of head's name": `let r = "a", o = ""; for (let r of ["p", "q"]) { r += x; o += r; } return o + r;`,
  "an outer one a closure writes": `let r = "a"; { let r = "b"; r += x; } const g = (v) => { r = v; }; if (x) g("w"); return r;`,
  "an outer one written too": `let r = "a"; { let r = "b"; r += x; } if (x) r += "z"; return r;`,
};

it.each(Object.entries(PROGRAMS))("#9113 %s", async (_what, body) => {
  await modulesPrintAsNode({
    "entry.mjs": `const f = (x) => { ${body} };\nconsole.log(JSON.stringify([0, 1, 2].map((x) => f(x))));`,
  });
});
