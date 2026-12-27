// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9034) `export default x` keeps the value of the statement, whatever the module writes to `x` later. */
import { describe, it } from "vitest";

import { modulesAgreeWithNode, type ModuleFiles } from "./helpers/prepared-module-agreement.js";

const READER = `import d, { set, now } from "./lib.mjs"; import * as ns from "./lib.mjs";
const first = typeof d === "function" ? d(1) : d; set();
var out = [first, typeof d === "function" ? d(1) : d, typeof ns.default === "function" ? ns.default(1) : ns.default,
  now()].join();`;

const PROGRAMS: Readonly<Record<string, ModuleFiles>> = {
  "a variable written by a function": {
    "lib.mjs": `let x = 1; export default x; export function set() { x = 2; } export function now() { return x; }`,
    "entry.mjs": READER,
  },
  "a variable written at once, and stepped": {
    "lib.mjs": `let x = 1; export default x; x = 5; export function set() { x++; } export function now() { return x; }`,
    "entry.mjs": READER,
  },
  "a function replaced before the statement (lodash-es' getTag)": {
    "lib.mjs": `function base(v) { return "base" + v; } var tag = base;
if (tag(1) === "base1") { tag = function (v) { return "own" + v; }; }
export default tag; export function set() {} export function now() { return tag(2); }`,
    "entry.mjs": READER,
  },
  "a function declaration replaced later": {
    "lib.mjs": `export default f; function f(v) { return v + 1; }
export function set() { f = (v) => v + 10; } export function now() { return f(1); }`,
    "entry.mjs": READER,
  },
  "a `var` initialized after the statement": {
    "lib.mjs": `export default x; var x = 1; export function set() { x = 2; } export function now() { return x; }`,
    "entry.mjs": READER,
  },
  "a write through a pattern, and a loop head": {
    "lib.mjs": `let x = 1; export default x; [x] = [7];
export function set() { for (x of [8, 9]); } export function now() { return x; }`,
    "entry.mjs": READER,
  },
  "a re-export": {
    "inner.mjs": `let x = 1; export default x; export function set() { x = 2; } export function now() { return x; }`,
    "lib.mjs": `export { default, set, now } from "./inner.mjs";`,
    "entry.mjs": `import d, { set, now } from "./lib.mjs"; set(); var out = [d, now()].join();`,
  },
  "a module that imports its own default export": {
    "lib.mjs": `import own from "./lib.mjs"; let x = 1; export default x; x = 2; export const seen = own;`,
    "entry.mjs": `import { seen } from "./lib.mjs"; var out = String(seen);`,
  },
  "a global": {
    "inner.mjs": `export default Math;`,
    "lib.mjs": `export { default as M } from "./inner.mjs"; export default Infinity;`,
    "entry.mjs": `import d, { M } from "./lib.mjs"; var out = [d, M.max(1, 2)].join();`,
  },
  "a class named like a global": {
    "lib.mjs": `class Map { constructor(a) { this.a = a; } } export default Map;`,
    "entry.mjs": `import M from "./lib.mjs"; var out = String(new M(3).a);`,
  },
  "a member of a built-in or of the module's own object": {
    "inner.mjs": `export default Math.max;`,
    "lib.mjs": `export { default as max } from "./inner.mjs"; const o = { x: 1 }; export default o.x;
export function set() { o.x = 2; } export function now() { return o.x; }`,
    "entry.mjs": `import d, { max, set, now } from "./lib.mjs"; set(); var out = [d, now(), max(3, 4)].join();`,
  },
  "a static method, and a class of the same name elsewhere": {
    "lib.mjs": `class C { static m(v) { return v + 1; } } export default C.m;`,
    "entry.mjs": `import m from "./lib.mjs"; class C { m() { return 0; } } var out = [m(1), new C().m()].join();`,
  },
  "`export { x as default }` follows the writes": {
    "lib.mjs": `let x = 1; export { x as default }; export function set() { x = 2; } export function now() { return x; }`,
    "entry.mjs": READER,
  },
};

describe("#9034 export default of a written name", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_, files) => modulesAgreeWithNode(files), 120_000);
});
