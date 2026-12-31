// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6973: `==` and `===` of values of unknown type.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

const SRC = `
function mk(v) { return v; }
var vals = [mk(1), mk(0), mk(-0), mk(-1), mk(2147483647), mk(1073741823), mk(1073741824), mk(-1073741824), mk(1.5), mk(NaN), mk("1"), mk(true), mk(null), mk(undefined)];
export function t_eq_matrix() {
  var h = 0;
  for (var i = 0; i < vals.length; i++) {
    for (var j = 0; j < vals.length; j++) {
      var a = vals[i], b = vals[j];
      h = (h * 31 + ((a == b) ? 1 : 0) * 2 + ((a === b) ? 1 : 0)) % 1000000007;
    }
  }
  return h;
}
export function t_ne() {
  var a = vals[0], b = vals[0], c = vals[3];
  return (a != b ? 1 : 0) + (a !== c ? 10 : 0) + (a == c ? 100 : 0);
}
var Direction = new Object();
Direction.FORWARD = 1;
Direction.BACKWARD = -1;
function Con() { this.direction = Direction.BACKWARD; }
Con.prototype.pick = function () { return (this.direction == Direction.FORWARD) ? 1 : 2; };
export function t_loop() {
  var c = new Con(), s = 0;
  for (var i = 0; i < 200; i++) { s += c.pick(); c.direction = i % 2 ? Direction.FORWARD : Direction.BACKWARD; }
  return s;
}
`;

it("#6973 `==` and `===` of values of unknown type answer as in Node", async () => {
  const { js2, node } = await allAnswers(SRC);
  expect(js2).toEqual(node);
});
