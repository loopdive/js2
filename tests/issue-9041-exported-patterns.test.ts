// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9041) Exports whose binding a pattern, a loop head or a nested `var` declares.
import { describe, it } from "vitest";
import { modulesAgreeWithNode, type ModuleFiles } from "./helpers/prepared-module-agreement.js";

const PROGRAMS: Record<string, ModuleFiles> = {
  "patterns, loops and nested variables": {
    "a.mjs": `const o = { a: 1, b: { c: [2, 3] }, r: 4, s: 5 };
      const { a, b: { c: [first, ...others] }, ...rest } = o; export { a, first as c, others, rest };
      export const { b, missing = "default" } = o; export let [x, , y = x] = "xyz"; var v = 1; var v = 2; export { v };
      for (var i = 0; i < 3; i++) { var inner = i; } export { i, inner }; for (var k in o); export { k };
      export function swap() { [x, y] = [y, x]; ({ v } = { v: "written" }); }`,
    "b.mjs": `export let own = 1; export { a, rest as default } from "./a.mjs"; export * from "./a.mjs";`,
    "entry.mjs": `import rest, * as A from "./b.mjs"; import { a, c, others, b, missing, x, y, v, i, inner, k, swap } from "./a.mjs";
      const all = () => JSON.stringify([a, c, others, rest, b, missing, x, y, v, i, inner, k, A.x, A.v, Object.keys(A)]);
      var out = all(); swap(); out += all();`,
  },
  "a pattern whose default throws, read from a function": {
    "a.mjs": `export function get() { return typeof late; } export const early = (() => { try { return get(); } catch (e) { return e.name; } })();
      export const { late } = { late: "l" };`,
    "entry.mjs": `import { early, get, late } from "./a.mjs"; var out = early + get() + late;`,
  },
  "patterns the entry exports": {
    "a.mjs": `export let own = 1;`,
    "entry.mjs": `import { own } from "./a.mjs"; export var { x = own } = {}; export const { p: [y, ...z], t } = { p: [1, 2], t: true };
      for (var i = 0; i < 1; i++); export { i }; var out = JSON.stringify([x, y, z, t, i]);`,
  },
};

describe("#9041 exported patterns", { timeout: 240_000 }, () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_label, files) => {
    await modulesAgreeWithNode(files);
  });
});
