// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11016: parameters of inner functions that take elements, and comparisons of two elements, either perhaps missing. */
import { expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { agrees } from "./helpers/sealed-programs.js";

const FIND = "function find(x) { while (a[x] !== x) x = a[x]; return x; }";

/** Each has the array `a` of five numbers, in which 3 leads to itself and 4 to a missing element, and runs for `n`. */
const BODIES: readonly string[] = [
  `${FIND} return find(n);`,
  `const find = (x) => { while (a[x] !== x) x = a[x]; return x; }; return String(find(n));`,
  "function same(x, y) { return [x === y, x !== y, x == y, x != y].join(); } return same(a[n], a[n + 1]);",
  "function same(x, y) { return [x === y, x == y, x !== y].join(); } return same(a[n + 9], a[n + 8]);",
  "function same(x, y) { return x === y; } return same(a[n], 0 / 0) || same(0 / 0, 0 / 0);",
  "function next(x) { x = a[x]; return x; } return typeof next(n) + next(n + 2);",
  "function next(x) { x = a[x]; return x ?? 'none'; } return next(n + 3);",
  "function next(x) { const inner = () => x; x = a[x]; return inner(); } return String(next(n + 3));",
  "const out = ['s']; function keep(x) { for (let i = 0; i < 3; i++) out[i] = x; } keep(a[n + 3]); return out.join();",
  "function one(x) { x = x; return String(x) + (x == null) + (x === null); } return one(a[n]) + one(null);",
  "function one(x) { x = x; return typeof x; } return one(a[n]) + one('3') + one(true) + one();",
  "const seen = [a[n + 1], 'k']; return seen.map((x) => { x = x === undefined ? 5 : x; return x; }).join();",
  "function add(x, y) { x = x + y; return x; } return String(add.call(null, a[n], a[n + 2])) + add.apply(null, [1]);",
  "class P { constructor(v) { this.v = v; } } function of(p) { p = p.v === 1 ? new P(8) : p; return p.v; } return String(of(new P(a[n])));",
  "function next(x, y) { if (x === y) x = 7; return x; } return String(next(a[n], a[n])) + next(-0, 0);",
];

it("#11016 answers what the JS engine does", { timeout: 120_000 }, async () => {
  const functions = BODIES.map((body, i) => `function f${i}(n) { const a = [1, 3, 0, 3, 9]; ${body} }`);
  await agrees(`${functions.join("\n")}
    function test() { return [${BODIES.flatMap((_, i) => [0, 1, 4].map((n) => `f${i}(${n})`)).join()}].join("|"); }`);
});

it("#11016 steps through the elements as numbers", { timeout: 60_000 }, () => {
  const source = `export function run() { const a = []; for (let i = 0; i < 9; i++) a.push(i >> 1); ${FIND} return find(8); }`;
  const ir = annotateIr("main.js", source);
  expect(ir).toContain("while.loop");
  expect(ir).not.toContain("js.value.strict_eq");
  expect(ir).not.toContain("slot $x: externref");
});
