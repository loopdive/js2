// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4157 constant number boxing hoisted to module globals", () => {
  itAnswersAsNode([
    [
      "source",
      `var state: any = Infinity;
function sink(x: any): number { return x === state ? 1 : 0; }
export function seeded(): number { return state === Infinity ? 1 : 0; }
export function run(): number {
  var out = 0;
  var bit = 1;
  var a: any = Infinity;
  var b: any = Infinity;
  if (a === b) { out += bit; } bit *= 2;
  var n1: any = NaN;
  var n2: any = NaN;
  if (n1 === n2) { out += bit; } bit *= 2;
  if (n1 === n1) { out += bit; } bit *= 2;
  if (n1 !== n1) { out += bit; } bit *= 2;
  var z: any = 0;
  var mz: any = -0;
  if (z === mz) { out += bit; } bit *= 2;
  if (1 / (mz as number) === -Infinity) { out += bit; } bit *= 2;
  if (Object.is(z, mz)) { out += bit; } bit *= 2;
  if (Object.is(mz, mz)) { out += bit; } bit *= 2;
  if (Object.is(n1, n2)) { out += bit; } bit *= 2;
  var big: any = 3000000000;
  var big2: any = 3000000000;
  if (big === big2) { out += bit; } bit *= 2;
  var f: any = 1.5;
  var f2: any = 1.5;
  if (f === f2) { out += bit; } bit *= 2;
  var small: any = 42;
  var small2: any = 42;
  if (small === small2) { out += bit; } bit *= 2;
  var s = new Set();
  s.add(Infinity); s.add(Infinity); s.add(NaN); s.add(NaN); s.add(-0);
  out += s.size * bit; bit *= 8;
  if (s.has(Infinity)) { out += bit; } bit *= 2;
  if (s.has(NaN)) { out += bit; } bit *= 2;
  if (s.has(0)) { out += bit; } bit *= 2;
  var m = new Map();
  m.set(Infinity, 5); m.set(NaN, 9);
  out += (m.get(Infinity) as number) * bit; bit *= 16;
  out += (m.get(NaN) as number) * bit; bit *= 16;
  var arr: any[] = [Infinity, NaN, 42];
  out += (arr.indexOf(Infinity) + 2) * bit; bit *= 8;
  out += (arr.indexOf(NaN) + 2) * bit; bit *= 8;
  if (arr.includes(NaN)) { out += bit; } bit *= 2;
  if (a + 1 === Infinity) { out += bit; } bit *= 2;
  return out;
}
export function loop(n: number): number {
  var hits = 0;
  for (var i = 0; i < n; i++) {
    hits += sink(Infinity);
    hits += sink(-0);
    hits += sink(42);
    hits += sink(1.5);
  }
  return hits;
}`,
      { seeded: [], run: [], loop: [3] },
    ],
  ]);
});
