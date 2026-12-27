// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#7106 Stage 4 — harness member-closure shapes", () => {
  itAnswersAsNode([
    [
      "plans a throw-only member closure as void",
      `/** @returns {number} */ function subject() { return 0; }
subject.thrower = function (message) { throw message; };
export function run() {
  var n = 0;
  try { subject.thrower("x"); } catch (e) { if (e === "x") n += 1; }
  try { subject.thrower(); } catch (e) { if (e === undefined) n += 10; }
  return n;
}`,
      { run: [] },
    ],
    [
      "joins a dynamic parameter and a literal in a conditional value",
      `/** @returns {number} */ function subject() { return 0; }
subject.cmp = function (actual, expected, message) {
  message = message === undefined ? '' : message;
  if (actual === expected) return;
  throw message;
};
subject.pick = function (value, fallback) {
  var chosen = value ? value : 7;
  throw chosen;
};
export function run() {
  var n = 0;
  try { subject.cmp(1, 2); } catch (e) { if (e === "") n += 10; }
  try { subject.cmp(1, 2, "m"); } catch (e) { if (e === "m") n += 100; }
  try { subject.cmp(1, 1, "m"); n += 1000; } catch (e) { n += 5; }
  try { subject.pick(0); } catch (e) { if (e === 7) n += 10000; }
  try { subject.pick("v"); } catch (e) { if (e === "v") n += 100000; }
  return n;
}`,
      { run: [] },
    ],
    [
      "admits the conditional into a dynamic-shaped local",
      `/** @returns {number} */ function subject() { return 0; }
subject.a = function (m) { var r; r = m ? m : 1; throw r; };
subject.b = function (m) { var r = m; r = m ? m : 2; throw r; };
export function run() {
  var n = 0;
  try { subject.a(0); } catch (e) { if (e === 1) n += 1; }
  try { subject.a("x"); } catch (e) { if (e === "x") n += 10; }
  try { subject.b(0); } catch (e) { if (e === 2) n += 100; }
  try { subject.b("y"); } catch (e) { if (e === "y") n += 1000; }
  return n;
}`,
      { run: [] },
    ],
    [
      "admits `+=` into a dynamic slot (dynamic, literal and undefined right-hand sides)",
      `/** @returns {number} */ function subject() { return 0; }
subject.a = function (m) { var r = m ? m : 1; m += r; throw m; };
subject.b = function (m) { var r = m ? m : 1; var s; s += r; throw s; };
subject.c = function (m) { var r = m ? m : 1; r += 1; throw r; };
subject.d = function (m) { var r = m ? m : 1; r += undefined; throw r; };
export function run() {
  var n = 0;
  try { subject.a(3); } catch (e) { if (e === 6) n += 1; }
  try { subject.a(0); } catch (e) { if (e === 1) n += 10; }
  try { subject.a("a"); } catch (e) { if (e === "aa") n += 100; }
  try { subject.b("z"); } catch (e) { if (e === "undefinedz") n += 1000; }
  try { subject.c(2); } catch (e) { if (e === 3) n += 10000; }
  try { subject.c("a"); } catch (e) { if (e === "a1") n += 100000; }
  try { subject.d(1); } catch (e) { if (e !== e) n += 1000000; }
  return n;
}`,
      { run: [] },
    ],
    [
      "admits null as a throw operand and as a folded equality operand",
      `/** @returns {number} */ function subject() { return 0; }
subject.a = function (m) { var r = m ? m : 1; if (r === 1) throw null; throw r; };
subject.b = function (m) { var r = m ? m : 1; if (r === null) throw "n"; if (r !== null) throw r; };
subject.c = function (m) { var r = m ? m : 1; var q = 5; if (q === null) throw "n"; throw r; };
subject.d = function (m) { var r = m ? m : 1; try { throw r; } catch (e) { if (e === null) throw "n"; throw e; } };
subject.e = function (m) { var r = m ? m : 1; if (r === 1) throw (1, null); throw r; };
export function run() {
  var n = 0;
  try { subject.a(0); } catch (e) { if (e === null) n += 1; }
  try { subject.a("x"); } catch (e) { if (e === "x") n += 10; }
  try { subject.b(0); } catch (e) { if (e === 1) n += 100; }
  try { subject.b("y"); } catch (e) { if (e === "y") n += 1000; }
  try { subject.c(0); } catch (e) { if (e === 1) n += 10000; }
  try { subject.d(0); } catch (e) { if (e === 1) n += 100000; }
  try { subject.e(0); } catch (e) { if (e === null) n += 1000000; }
  return n;
}`,
      { run: [] },
    ],
    [
      "admits null in a discarded position",
      `/** @returns {number} */ function subject() { return 0; }
subject.a = function (m, k) { null; throw m; };
subject.b = function (m, k) { (1, null); throw m; };
subject.c = function (m, k) { throw (null, m); };
subject.d = function (m, k) { void null; throw m; };
subject.e = function (m, k) { k ? null : 1; throw m; };
export function run() {
  var n = 0;
  try { subject.a(2, 0); } catch (e) { if (e === 2) n += 1; }
  try { subject.b(2, 0); } catch (e) { if (e === 2) n += 10; }
  try { subject.c(2, 0); } catch (e) { if (e === 2) n += 100; }
  try { subject.d(2, 0); } catch (e) { if (e === 2) n += 1000; }
  try { subject.e(2, 1); } catch (e) { if (e === 2) n += 10000; }
  return n;
}`,
      { run: [] },
    ],
    [
      "admits null under a value-position void",
      `/** @returns {number} */ function subject() { return 0; }
subject.a = function (m, k) { if (void null) throw "n"; throw m; };
subject.b = function (m, k) { while (void null) { k = 0; } throw m; };
subject.c = function (m, k) { var t = (void null) ? 1 : 2; if (t === 2) throw m; throw "n"; };
subject.d = function (m, k) { if (!(void null)) throw m; throw "n"; };
subject.e = function (m, k) { if (void null === null) throw "n"; throw m; };
export function run() {
  var n = 0;
  try { subject.a(2, 0); } catch (e) { if (e === 2) n += 1; }
  try { subject.b(2, 0); } catch (e) { if (e === 2) n += 10; }
  try { subject.c(2, 0); } catch (e) { if (e === 2) n += 100; }
  try { subject.d(2, 0); } catch (e) { if (e === 2) n += 1000; }
  try { subject.e(2, 0); } catch (e) { if (e === 2) n += 10000; }
  return n;
}`,
      { run: [] },
    ],
    [
      "admits a minting closure whose values are all in the lowerable families",
      `/** @returns {number} */ function subject() { return 0; }
subject.a = function (m, k) { var r = m ? m : 1; var a = [1, 2]; var b = a; if (b === null) throw "n"; throw r; };
subject.b = function (m, k) { var r = m ? m : 1; var s = "3"; var t = -s; if (t === -3) throw r; throw "n"; };
subject.c = function (m, k) { var r = m ? m : 1; r = "s"; throw r; };
subject.d = function (m, k) { var r = m ? m : 1; var q = 1; q += 2; if (q === 3) throw r; throw "n"; };
export function run() {
  var n = 0;
  try { subject.a(2, 0); } catch (e) { if (e === 2) n += 1; }
  try { subject.b(0, 0); } catch (e) { if (e === 1) n += 10; }
  try { subject.c(2, 0); } catch (e) { if (e === "s") n += 100; }
  try { subject.d(2, 0); } catch (e) { if (e === 2) n += 1000; }
  return n;
}`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: throw of a numeric literal in a throw-only body (void plan)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (message) { throw 42; };
export function run() { var n = 0; try { subject.f(0); } catch (e) { if (e === 42) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: throw of a numeric literal after a conditional throw",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (message) { if (message) { throw message; } throw 1; };
export function run() { var n = 0; try { subject.f(0); } catch (e) { if (e === 1) n += 1; } try { subject.f("y"); } catch (e) { if (e === "y") n += 2; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: dynamic-arm conditional flowing into a typed slot",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var n = 5; n = m ? m : 1; throw n; };
export function run() { var n = 0; try { subject.f(0); } catch (e) { if (e === 1) n += 1; } try { subject.f("s"); } catch (e) { if (e === "s") n += 2; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: dynamic-arm conditional laundered through an untyped local into a typed slot",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m) { var r = m ? m : 1; var s = "a"; s = r; throw s; };
export function run() { var n = 0; try { subject.f(0); } catch (e) { if (e === 1) n += 1; } try { subject.f("x"); } catch (e) { if (e === "x") n += 2; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: `+=` of a bare null into the minted dynamic local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; r += null; throw r; };
export function run() { var n = 0; try { subject.f(0, 0); } catch (e) { if (e === 1) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: `=` of a bare null into the minted dynamic local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; r = null; throw r; };
export function run() { var n = 0; try { subject.f(0, 0); } catch (e) { if (e === null) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: `+=` of a null behind `??` into the minted dynamic local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; r += null ?? 1; throw r; };
export function run() { var n = 0; try { subject.f(0, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: loose `==` of the minted dynamic local against null",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; if (r == null) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f(0, 0); } catch (e) { if (e === 1) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: strict equality of a string local against null beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var s = "a"; if (s === null) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f(0, 0); } catch (e) { if (e === 1) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: a null-initialized local beside the minted dynamic local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var nul = null; r += nul; throw r; };
export function run() { var n = 0; try { subject.f(0, 0); } catch (e) { if (e === 1) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: strict equality of an object-literal local against null beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var o = { a: 1 }; if (o === null) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f(0, 0); } catch (e) { if (e === 1) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: loose `==` of a dynamic member read against null beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; if (m.x == null) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f({ x: 1 }, 0); } catch (e) { if (e !== "n") n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: `??` with the minted dynamic local on the left",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var t = r ?? 1; throw t; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: an object-literal local behind an alias compared with null beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var o = { a: 1 }; var p = o; if (p === null) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: an object-valued property compared with null beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var o = { a: { b: 1 } }; if (o.a === null) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: an array literal of objects beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var o = [{ a: 1 }]; throw r; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: an object literal written into an uninitialized local beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var o; o = { a: 1 }; throw r; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: unary `-` of an object local beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var o = { a: 1 }; var t = -o; throw r; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: `??` on a member read of the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var t = r.x ?? 1; throw t; };
export function run() { var n = 0; try { subject.f({ x: 2 }, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: `??` on a string local beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var s = "a"; var t = s ?? "b"; throw r; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: a dynamic sum written into a string slot beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var s = "a"; s = r + 1; throw s; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 3) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: a write into a const local beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; const s = m; s = r; throw s; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e instanceof TypeError) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: `+=` of a numeric array into the minted dynamic local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var a = [4]; r += a; throw r; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === "24") n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: throw of `void 0`",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; throw void 0; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === undefined) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: throw of `void null`",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; throw void null; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === undefined) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: a value `void` as a declaration initializer",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var t = void null; throw m; };
export function run() { var n = 0; try { subject.f(2, 0); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: a chained write of the dynamic parameter into a string slot",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m) { var s = "a"; var r; s = r = m; throw s; };
export function run() { var n = 0; try { subject.f("x"); } catch (e) { if (e === "x") n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: dynamic parameter joined with undefined",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : undefined; throw r; };
export function run() { var n = 0; try { subject.f(0); } catch (e) { if (e === undefined) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses at select, without a post-claim withdrawal: dynamic-arm conditional laundered through an untyped local into a string `+=` slot",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var s = "a"; s += r; throw s; };
export function run() { var n = 0; try { subject.f(0, 0); } catch (e) { if (e === "a1") n += 1; } try { subject.f("x", 0); } catch (e) { if (e === "ax") n += 2; } return n; }`,
      {},
    ],
    [
      "refuses at select, without a post-claim withdrawal: dynamic-arm conditional laundered into a string `+=` slot in a throw-only body",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m) { var r = m ? m : 1; var s = "a"; s += r; throw s; };
export function run() { var n = 0; try { subject.f(0); } catch (e) { if (e === "a1") n += 1; } try { subject.f("x"); } catch (e) { if (e === "ax") n += 2; } return n; }`,
      {},
    ],
    [
      "refuses at select, without a post-claim withdrawal: numeric compound `-=` of a dynamic-shaped local into the dynamic parameter",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; m -= r; throw m; };
export function run() { var n = 0; try { subject.f(5, 0); } catch (e) { if (e === 0) n += 1; } try { subject.f(0, 0); } catch (e) { if (e === -1) n += 2; } return n; }`,
      {},
    ],
    [
      "refuses at select, without a post-claim withdrawal: numeric compound `-=` of a dynamic-shaped local into an uninitialized local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var s; s -= r; throw s; };
export function run() { var n = 0; try { subject.f(5, 0); } catch (e) { if (e !== e) n += 1; } return n; }`,
      {},
    ],
    [
      "refuses at select, without a post-claim withdrawal: numeric compound `-=` of a literal into the minted dynamic local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; r -= 1; throw r; };
export function run() { var n = 0; try { subject.f(5, 0); } catch (e) { if (e === 4) n += 1; } return n; }`,
      {},
    ],
    [
      "refuses at select, without a post-claim withdrawal: numeric compound `-=` of a literal into the dynamic parameter beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; m -= 1; throw r; };
export function run() { var n = 0; try { subject.f(5, 0); } catch (e) { if (e === 5) n += 1; } return n; }`,
      {},
    ],
    [
      "refuses at select, without a post-claim withdrawal: `null === undefined` beside the minted local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; if (null === undefined) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f(0, 0); } catch (e) { if (e === 1) n += 1; } return n; }`,
      {},
    ],
    [
      "joins a dynamic parameter and a value `void` on the carrier's real undefined",
      `/** @returns {number} */ function subject() { return 0; }
subject.a = function (m, k) { var r = k ? m : void 0; if (typeof r === "undefined") throw "u"; throw r; };
subject.b = function (m) { var r = m ? void 0 : m; if (r === undefined) throw "v"; throw r; };
subject.c = function (m, k) { throw k ? m : void 0; };
export function run() {
  var n = 0;
  try { subject.a(2, 0); } catch (e) { if (e === "u") n += 1; }
  try { subject.a(2, 1); } catch (e) { if (e === 2) n += 10; }
  try { subject.b(3); } catch (e) { if (e === "v") n += 100; }
  try { subject.b(0); } catch (e) { if (e === 0) n += 1000; }
  try { subject.c(4, 0); } catch (e) { if (e === undefined) n += 10000; }
  return n;
}`,
      { run: [] },
    ],
    [
      "admits a dynamic or string throw operand in a member closure",
      `/** @returns {number} */ function subject() { return 0; }
subject.a = function (m) { throw m; };
subject.b = function (m, k) { throw "s" + k; };
subject.c = function (m) { var r = m ? m : "z"; throw r; };
export function run() {
  var n = 0;
  try { subject.a("x"); } catch (e) { if (e === "x") n += 1; }
  try { subject.b(0, 7); } catch (e) { if (e === "s7") n += 10; }
  try { subject.c(0); } catch (e) { if (e === "z") n += 100; }
  return n;
}`,
      { run: [] },
    ],
    [
      "refuses on the carrier at select, without a post-claim withdrawal: a loose `==` on the minted carrier local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m) { var r = m ? m : 1; if (r == 2) throw "e"; throw r; };
export function run() { var n = 0; try { subject.f(2); } catch (e) { if (e === "e") n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses on the carrier at select, without a post-claim withdrawal: a loose `!=` on the dynamic parameter",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m) { if (m != "2") throw "e"; throw m; };
export function run() { var n = 0; try { subject.f(2); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses on the carrier at select, without a post-claim withdrawal: a regex literal",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m) { var re = /a/; throw m; };
export function run() { var n = 0; try { subject.f(2); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses on the carrier at select, without a post-claim withdrawal: a property store on the minted carrier local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m) { var r = m ? m : 1; r.x = 1; throw r; };
export function run() { var n = 0; try { subject.f({}); } catch (e) { if (e.x === 1) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses on the carrier at select, without a post-claim withdrawal: an element store on the dynamic parameter",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { k[0] = m; throw m; };
export function run() { var n = 0; try { subject.f(2, []); } catch (e) { if (e === 2) n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "refuses on the carrier at select, without a post-claim withdrawal: a switch on the minted carrier local",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m) { var r = m ? m : 1; switch (r) { case 2: throw "two"; } throw r; };
export function run() { var n = 0; try { subject.f(2); } catch (e) { if (e === "two") n += 1; } return n; }`,
      { run: [] },
    ],
    [
      "reads `.length` of the joined carrier on standalone and gc, and falls back to legacy on wasi (#7177)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; throw r.length; };
export function run() { var n = 0; try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f([7, 8, 9], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "reads `.length` of the joined carrier on standalone and gc, and falls back to legacy on wasi (#7177) (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; throw r.length; };
export function run() { var n = 0; try { subject.f("ab", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("xyz", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "refuses an element read of the joined carrier at select on every lane",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; throw r[1]; };
export function run() { var n = 0; try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f([7, 8, 9], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("ab", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("xyz", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "refuses an element read of the parameter beside a joined carrier at select on every lane",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; var t = m[k]; throw r; };
export function run() { var n = 0; try { subject.f(null, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("ab", 1); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "keeps carrier method calls and wasi `.length` out of a throw-only closure",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (m.g() === null) throw "n"; throw m; };
export function run() { var n = 0; try { subject.f(null, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f({ g: function () { return 1; } }, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "keeps carrier method calls and wasi `.length` out of a throw-only closure (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { throw m.length; };
export function run() { var n = 0; try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f([7, 8, 9], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("ab", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("xyz", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "refuses the loose equality `r == 1` on wasi, where an object carrier traps (#7178)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; if (r == 1) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f({ a: 1 }, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f({}, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(2, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "refuses the loose equality `r == 1` on wasi, where an object carrier traps (#7178) (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; if (r == 1) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f([1], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      {},
    ],
    [
      "refuses the loose equality `r != 1` on wasi, where an object carrier traps (#7178)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; if (r != 1) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f({ a: 1 }, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f({}, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(2, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "refuses the loose equality `r != 1` on wasi, where an object carrier traps (#7178) (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; if (r != 1) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f([1], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      {},
    ],
    [
      "refuses the loose equality `r == 1` over a string join on wasi, where an object carrier traps (#7178)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : "a"; if (r == 1) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f({ a: 1 }, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f({}, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(2, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "refuses the loose equality `r == 1` over a string join on wasi, where an object carrier traps (#7178) (2)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : "a"; if (r == 1) throw "n"; throw r; };
export function run() { var n = 0; try { subject.f([1], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      {},
    ],
    [
      "keeps a loose equality against a string claimed on wasi",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; if (r == "1") throw "n"; throw r; };
export function run() { var n = 0; try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f({}, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("1", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "claims `String(<carrier>)` on standalone and gc (#7193)",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; throw String(r); };
export function run() { var n = 0; try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f([7, 8, 9], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("ab", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("xyz", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
    [
      "refuses a direct call to a module function on wasi only",
      `/** @returns {number} */ function subject() { return 0; }
subject.f = function (m, k) { if (k === 9) return; var r = m ? m : 1; subject(); throw r; };
export function run() { var n = 0; try { subject.f([1, 2], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f([7, 8, 9], 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("ab", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f("xyz", 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } try { subject.f(0, 0); n = n * 31 + 7; } catch (e) { n = n * 31 + (typeof e === "number" ? e : typeof e === "string" ? 100 + e.length : e === undefined ? -3 : -2); } return n; }`,
      { run: [] },
    ],
  ]);
});
