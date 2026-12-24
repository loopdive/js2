// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9119) The default of a parameter of a function that stands where the checker expects a type, against Node.
import { it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const PROGRAMS: Record<string, string> = {
  "an object, under Object.assign":
    "const f = Object.assign((a, o = {}) => [a, o], { z: 1 }); console.log(JSON.stringify([f(1), f(1, 2), f.z]));",
  "an array and a number, of a function expression":
    "const f = Object.assign(function (a = [], n = 3) { a.push(n); return a; }, {}); console.log(JSON.stringify([f(), f(), f([1], 2)]));",
  "under Object.freeze, a default that reads the parameter before it":
    "const f = Object.freeze((a, b = a.x) => [a, b]); console.log(JSON.stringify([f({ x: 5 }), f({}, null), f({ x: 1 }, undefined)]));",
  "a callback of a declared method":
    "console.log(JSON.stringify([1, 2].map((v, i, all, o = { v }) => [v, i, all.length, o])));",
  "a pattern beside it":
    "const f = Object.assign(({ a = {} } = {}, b = a) => [a, b, a === b], {}); console.log(JSON.stringify([f(), f({ a: 1 }), f({}, 2)]));",
  "minimatch's merged options": `const merge = (a, b) => ({ ...a, ...b });
const defaults = (options) => Object.assign((p, o = {}) => [p, merge(options, o)], { escape: (p, o = {}) => [p, merge(o, options)] });
const m = defaults({ dot: true });
console.log(JSON.stringify([m("a"), m("a", { dot: false }), m.escape("b", { dot: 1, x: 2 })]));`,
};

it.each(Object.entries(PROGRAMS))("#9119 %s", async (_what, text) => {
  await modulesPrintAsNode({ "entry.mjs": text });
});
