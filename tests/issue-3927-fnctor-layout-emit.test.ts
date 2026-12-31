// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#3927 per-type fnctor layout emission", () => {
  itAnswersAsNode([
    [
      "disable spellings are byte-identical to each other; the DEFAULT equals explicit ON and differs from OFF",
      `function Node() { this.type = "?"; this.start = 0; }
function Tok(g) { this.flag = g ? 1 : 0; }
function Parser() { this.pos = 0; }
var pp = Parser.prototype;
pp.startNode = function () { return new Node(); };
pp.alpha = function () { var node = this.startNode(); node.alpha = 11; return node; };
pp.beta = function () { var node = this.startNode(); node.beta = 22; return node; };
pp.withFlag = function () { var node = this.startNode(); node.flag = true; return node; };
// Laundering identity the may-flow analysis cannot summarise (the
// arguments[0] read defeats both the identity summary and the return join).
pp.launder = function (x) { return x ? arguments[0] : null; };
// A direct dynamically-used site is what APPROVES Node for the up-front
// escape-gate reservation (acorn's copyNode plays this role there); layouts
// only apply to reserved fnctors, and a keep-static/keep-typed-only fnctor
// stays on the union struct. Note: no typed own-field read (n.type) here —
// one would flip this site to keep-typed and un-reserve Node.
export function mkDyn() {
  var n = new Node();
  n["k"] = 1;
  return n["k"] | 0;
}
export function sum() {
  var p = new Parser();
  var t = new Tok(1);
  return (p.alpha().alpha | 0) + (p.beta().beta | 0) + (t.flag | 0);
}
export function absentReads() {
  var p = new Parser();
  var a = p.alpha();
  var b = p.beta();
  // alpha's layout has no beta slot and vice versa — both must answer undefined.
  return (a.beta === undefined ? 1 : 0) + (b.alpha === undefined ? 1 : 0);
}
export function residRoundTrip() {
  var p = new Parser();
  var box = { n: null };
  box.n = p.alpha();
  // The analysis cannot see either flow (property round-trip / laundering
  // call), so the beta writes land in the residual carrier of an
  // {alpha}-layout instance — the layout has no beta slot, and the only two
  // arms whose ref.test matches are the canonical-twin {beta} layout (stamp
  // mismatch, falls through) and the family's resid arm.
  box.n.beta = 7;
  var m = p.launder(box.n);
  var got = box.n.beta === 7 ? 1 : 0;
  var hasOwn = m.hasOwnProperty("beta") ? 1 : 0;
  var viaIn = "beta" in m ? 1 : 0;
  var alphaStill = m.alpha === 11 ? 1 : 0;
  return got + hasOwn + viaIn + alphaStill;
}
export function reflectiveSurface() {
  var p = new Parser();
  var a = p.alpha();
  var own = a.hasOwnProperty("alpha") ? 1 : 0;
  var notOwn = a.hasOwnProperty("beta") ? 0 : 1;
  var viaIn = "alpha" in a ? 1 : 0;
  var keys = Object.keys(a);
  var sawAlpha = 0;
  var sawBeta = 0;
  for (var i = 0; i < keys.length; i++) {
    if (keys[i] === "alpha") sawAlpha = 1;
    if (keys[i] === "beta") sawBeta = 1;
  }
  return own + notOwn + viaIn + sawAlpha + (sawBeta ? 0 : 1);
}
export function structTypedFold() {
  // The default-ON gate blocker (2026-08-08): static in/hasOwnProperty on a
  // STRUCT-TYPED receiver fold from the base field list, which the split
  // empties of flow-grown names — without the closed-struct-presence
  // side-table arm both answered a constant false for a property the
  // instance carries (probe: native 111, flag-ON 1). The dynamic-receiver
  // reflectiveSurface() above can NEVER catch this — the fold only fires on
  // this spelling (the #3920 receiver-spelling confound, third occurrence).
  var p = new Parser();
  var n = new Node();               // struct-typed binding — the fold path
  var a = p.launder(n);
  a.beta = 7;                        // dynamic write into split-family storage
  var viaIn = "beta" in n ? 1 : 0;
  var hasOwn = n.hasOwnProperty("beta") ? 10 : 0;
  var neverIn = "alpha" in n ? 0 : 100; // never-written union name stays absent
  return viaIn + hasOwn + neverIn;
}
export function voteSeam() {
  var p = new Parser();
  var n = p.withFlag();
  var t = new Tok(1);
  // n.flag is a BOXED true whose only findAlternateStructsForField-visible
  // carrier of "flag" is Tok's scalar slot. If the Phase-3 vote narrows on
  // the visible candidates alone, the boxed true is dragged through
  // __unbox_number and answers a constant false (#4217's generator defect).
  return (n.flag === true ? 1 : 0) + (t.flag === 1 ? 1 : 0);
}`,
      {
        mkDyn: [],
        sum: [],
        absentReads: [],
        residRoundTrip: [],
        reflectiveSurface: [],
        structTypedFold: [],
        voteSeam: [],
      },
    ],
  ]);
});
