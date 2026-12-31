// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6973: own, inherited and accessor properties of a function.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

const SRC = `
function S(v) { this.v = v; }
S.weaker = function (a, b) { return a.v > b.v; };
S.weakestOf = function (a, b) { return this.weaker(a, b) ? a : b; };
S.K = 7;
S.U = undefined;
Object.defineProperty(S, "G", { get: function () { return this === S ? 11 : 12; }, configurable: true });
Function.prototype.inh = 5;
export function t_static() {
  var a = new S(1), b = new S(2);
  return S.weakestOf(a, b).v * 100 + S.K + (S.U === undefined ? 1000 : 0) + ("U" in S ? 10000 : 0);
}
export function t_accessor() { return S.G; }
export function t_inherited() {
  var f = function () {};
  f.inh = 9;
  var r = f.inh;
  delete f.inh;
  return r * 10 + f.inh;
}
export function t_meta() {
  function named(a, b) {}
  named.extra = 1;
  return named.length * 100 + named.name.length * 10 + named.extra;
}
export function t_bound() {
  function g() { return this.x; }
  var b = g.bind({ x: 4 });
  b.tag = 6;
  return b() * 10 + b.tag;
}
export function t_loop() {
  var s = 0;
  for (var i = 0; i < 200; i++) s += S.K;
  return s;
}
`;

it("#6973 own, inherited and accessor properties of a function answer as in Node", async () => {
  const { js2, node } = await allAnswers(SRC);
  expect(js2).toEqual(node);
});
