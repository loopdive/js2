// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

/** Before each program: `show` spells an array-like with its own keys, `failure` names what a call throws. */
const PRELUDE = `
  var out = [];
  function show(a) { out.push(Array.prototype.join.call(a) + ":" + Object.getOwnPropertyNames(a).join("+")); }
  function failure(f) { try { f(); out.push("no error"); } catch (e) { out.push(e.name || String(e)); } }
`;
const agrees = (source: string) =>
  agreesWithNode(`${PRELUDE}${source}\nout = out.join(" ");`, true, runnerOptions(), freshRealmOut);

it("fill sets the value at each index of the relative range and answers the receiver", async () => {
  await agrees(`
    var a = [1, 2, 3, 4];
    out.push(a.fill(0) === a); show(a);
    show([1, 2, 3, 4].fill(9, 1)); show([1, 2, 3, 4].fill(9, 1, 3)); show([1, 2, 3, 4].fill(9, -3, -1));
    show([1, 2, 3, 4].fill(9, 3, 1)); show([1, 2, 3, 4].fill(9, "1", 2.9)); show([1, 2, 3, 4].fill(9, NaN, Infinity));
    show([1, 2].fill()); show(new Array(3).fill("x")); show([, 1, , ].fill(7, 0, 1)); show([].fill(1));
    out.push([].fill.name + [].fill.length);
  `);
}, 600_000);

it("copyWithin moves a range over itself in either direction, holes with it", async () => {
  await agrees(`
    var a = [1, 2, 3, 4, 5];
    out.push(a.copyWithin(0, 3) === a); show(a);
    show([1, 2, 3, 4, 5].copyWithin(1, 0)); show([1, 2, 3, 4, 5].copyWithin(1, 0, 3)); show([1, 2, 3, 4, 5].copyWithin(-2, -3, -1));
    show([1, 2, 3, 4, 5].copyWithin(0, 1, 2)); show([1, 2, 3, 4, 5].copyWithin(3, 1)); show([1, 2, 3, 4, 5].copyWithin(9, 0));
    show([1, 2, 3, 4, 5].copyWithin(2, 4, 1)); show([1, 2, 3, 4, 5].copyWithin()); show([1, 2, 3].copyWithin(1, undefined, undefined));
    show([1, , 3, 4, , ].copyWithin(0, 1)); show([0, 1, , , 1].copyWithin(1, 0, 4));
    out.push([].copyWithin.name + [].copyWithin.length);
  `);
}, 600_000);

it("the arguments convert in order after the length, and a refused write is a TypeError", async () => {
  await agrees(`
    var log = [];
    function number(name, n) { return { valueOf: function () { log.push(name); return n; } }; }
    function like() {
      return {
        get length() { log.push("length"); return 3; },
        get 0() { log.push("get 0"); return "a"; }, set 0(v) { log.push("set 0 " + v); },
        get 1() { log.push("get 1"); return "b"; }, set 1(v) { log.push("set 1 " + v); },
      };
    }
    var p = Array.prototype;
    p.fill.call(like(), "v", number("start", 0), number("end", 2));
    p.copyWithin.call(like(), number("target", 1), number("start", 0), number("end", 1));
    out.push(log.join());
    failure(function () { Object.freeze([1, 2]).fill(0); });
    failure(function () { Object.freeze([1, 2]).copyWithin(0, 1); });
    show(Object.freeze([1, 2]).fill(0, 2)); show(Object.freeze([1, 2]).copyWithin(0, 2));
    failure(function () { p.fill.call(null, 1); }); failure(function () { p.copyWithin.call(undefined, 0, 1); });
    failure(function () { p.fill.call({ length: 1, set 0(v) { throw "set"; } }, 1); });
  `);
}, 600_000);

it("an array-like without a length limit, and a String object", async () => {
  await agrees(`
    var p = Array.prototype, max = 9007199254740991;
    var like = { length: Infinity };
    p.fill.call(like, "x", max - 2); out.push(Object.getOwnPropertyNames(like).join("+"));
    var moved = { length: max + 5 }; moved[max - 1] = "last"; moved[0] = "first";
    p.copyWithin.call(moved, max - 1, 0, 1); out.push(Object.getOwnPropertyNames(moved).join("+"), moved[max - 1]);
    failure(function () { p.fill.call(new String("ab"), "x"); });
    failure(function () { p.copyWithin.call(new String("ab"), 0, 1); });
    out.push(p.fill.call(new String("ab"), "x", 2) + "", p.copyWithin.call(new String("ab"), 0, 2) + "");
    out.push(typeof p.fill.call(5, 1), typeof p.copyWithin.call(true, 0, 1));
  `);
}, 600_000);
