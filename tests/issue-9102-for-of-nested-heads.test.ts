// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9102) A for-of head with a nested or object pattern whose names hide outer ones, against Node.
import { expect, it } from "vitest";
import { modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";
import { abortBodies, runnerOptions } from "./helpers/prepared-node-agreement.js";

const BRACKETS = `const classes = { "[:a:]": ["x", 1], "[:b:]": ["y", 0] };
const g = (text) => { let t = "q"; const out = [];
  scan: for (let at = 0; at < text.length; at++) { let t = text[at];
    if (t === "[") for (let [t, [n, r]] of Object.entries(classes)) if (text.startsWith(t, at)) { at += t.length - 1; out.push(r ? n : t); continue scan; }
    out.push(t); }
  return out.join() + t; };
console.log(g("c[:a:]d[:b:]"));`;

const loop = (head: string, printed: string, values: string): string =>
  `const g = (list) => { let n = 4, k = "z", out = []; for (const ${head} of list) out.push(() => ${printed}); return [n, ...out.map((f) => f())]; };
console.log(JSON.stringify(g(${values})));`;

it.each([
  ["minimatch's bracket expressions", BRACKETS],
  [
    "an object pattern with a default",
    loop("{ a: n, b: { c = n } = {} }", "[n, c]", "[{ a: 1 }, { a: 2, b: { c: 3 } }]"),
  ],
  ["a computed key and a rest", loop("{ [k]: n, ...r }", "[n, r]", "[{ z: 1, y: 2 }]")],
  ["a key that reads a bound name", loop("[n, { [n]: q }]", "[n, q]", `[["a", { a: 5 }]]`)],
])("#9102 %s", async (_what, text) => {
  await modulesPrintAsNode({ "entry.mjs": text });
});

it.each(["{ x = n, n }", "{ [n]: q, n }", "[[q = n], n]", "[q = () => n, n]"])(
  "#9102 still refuses %s, which reads the name too early",
  async (head) => {
    const bodies = await abortBodies(
      `function g(list, n) { for (const ${head} of list) return n; } g([], 1);`,
      runnerOptions(),
    );
    expect(bodies).toEqual([expect.stringContaining("loop head default may observe an uninitialized binding")]);
  },
);
