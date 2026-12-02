// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7694: Array.prototype.push on the Prepared standalone path, through the array-method table.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, throwsAsNode } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("pushes onto an array held in a variable, a property and this.x of a prototype method", () =>
  agrees(`
    function P() { this.ctx = [1, 2]; }
    P.prototype.enter = function (v) { return this.ctx.push(v, 9); };
    var p = new P();
    var out = String(p.enter(5)) + ":" + String(p.ctx.length) + ":" + String(p.ctx[2]) + String(p.ctx[3]);
    var o = {};
    o.a = [1, 2, 3];
    var a = o.a;
    out += ":" + String(a.push(4, 5)) + ":" + String(a[4]) + ":" + String(a.push()) + ":" + String(a.length);
    var holes = [1, , 3];
    o.h = holes;
    out += ":" + String(o.h.push(4)) + ":" + String(holes.hasOwnProperty(1)) + ":" + String(holes[3]);
  `));

it("pushes onto a typed array in a program that creates no function value", () =>
  agrees(`
    var a = [1, 2, 3];
    var n = a.push(4);
    var out = String(n) + ":" + String(a.length) + ":" + String(a[3]) + ":" + String(a.push(5, 6)) + String(a[5]);
  `));

it("borrows push on array-likes through call and apply, setting each element before length", () =>
  agrees(`
    var push = Array.prototype.push;
    var log = "";
    var r = { length: "1" };
    var out = String(push.call(r, "x", "y")) + ":" + r[1] + r[2] + ":" + String(r.length);
    var s = { length: 2 };
    out += ":" + String(push.apply(s, ["a", "b", "c", "d"])) + ":" + s[2] + s[5] + ":" + String(s.length);
    out += ":" + String([].push.apply([], []));
    var t = {
      get length() { log += "L"; return 1; },
      set length(n) { log += "S" + String(n); },
      set 1(v) { log += "1" + v; },
      set 2(v) { log += "2" + v; }
    };
    out += ":" + String(push.call(t, "p", "q")) + ":" + log;
  `));

it("throws the TypeError for String, nullish, oversized and read-only receivers", () =>
  agrees(`
    var push = Array.prototype.push;
    var out = "";
    try { push.call("ab", 1); } catch (e) { out += String(e instanceof TypeError); }
    try { push.call(new String("")); } catch (e) { out += String(e instanceof TypeError); }
    try { push.call(null, 1); } catch (e) { out += String(e instanceof TypeError); }
    var big = { length: 9007199254740991 };
    try { push.call(big, 1); } catch (e) { out += String(e instanceof TypeError) + String(big.hasOwnProperty("9007199254740991")); }
    var fixed = {};
    Object.defineProperty(fixed, "length", { value: 0 });
    try { push.call(fixed); } catch (e) { out += String(e instanceof TypeError); }
  `));

it("throws out of an uncaught push onto a String", () => throwsAsNode(`Array.prototype.push.call("ab", 1);`));
