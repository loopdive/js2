// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9411: after an operation that throws for undefined and null, the receiver is an instance or an array, and nothing
 * tests it again. Each program answers as the JS engine does, also where the operation throws.
 */
import { describe, expect, it } from "vitest";
import { checkCalls, REPORT, textOf } from "./helpers/sealed-programs.js";

/** `get()` gives a node, null or undefined, so a reference holds all three (`absent: "both"`). */
const LIST = `${REPORT}
function Node(v) { this.v = v; this.next = null; this.items = null; }
Node.prototype.sum = function () { return this.v + (this.next ? this.next.sum() : 0); };
function List() { this.all = new Array(); }
List.prototype.add = function (n) { this.all.push(n); };
List.prototype.at = function (i) { return this.all[i]; };
List.prototype.last = function () { return this.all.pop(); };
function made(n) { var l = new List(); for (var i = 0; i < n; i++) l.add(new Node(i)); l.add(null); return l; }
`;

describe("#9411 values that are neither undefined nor null", { timeout: 120_000 }, () => {
  it("throw for undefined and null at each kind of access, and go on otherwise", () =>
    checkCalls(
      `${LIST} var log = ""; function n(v) { log += v; return v; }
      function each(l, i) {
        t(function () { return l.at(i).v; });
        t(function () { l.at(i).v = n(i) + 10; return l.at(i).v; });
        t(function () { return l.at(i).sum(n("s")); });
        t(function () { return l.at(i).v++; });
        t(function () { l.at(i).items = [n(1), 2]; return l.at(i).items.length; });
      }
      function test() { var l = made(2); each(l, 0); each(l, 2); each(l, 3); each(l, 1); return out.join() + log; }`,
      ["l.add", "l.at", "l.at(i).sum"],
    ));

  it("throw for an array that is undefined or null", () =>
    checkCalls(
      `${REPORT} function H() { this.a = [1, 2]; this.b = null; this.c = undefined; }
      function use(h) {
        t(function () { return h.b.length; }); t(function () { return h.b[0]; }); t(function () { return h.b.push(3); });
        t(function () { h.b[0] = 5; return h.b[0]; }); t(function () { h.b.length = 1; return h.b.pop(); });
        t(function () { return h.c.length; }); t(function () { return h.c.pop(); });
      }
      function test() { var h = new H(); use(h); h.b = h.a; h.c = [7]; use(h); return out.join(); }`,
      [],
    ));

  it("keep undefined and null apart after a caught exception", () =>
    checkCalls(
      `${LIST} function kind(n) { var r = ""; try { r += n.v; } catch (e) { r += "!"; }
        r += (n === null) + "," + (n === undefined) + "," + (n == null) + "," + typeof n;
        try { r += n.sum(); } catch (e) { r += "?"; } return r; }
      function test() { var l = made(1); return [kind(l.at(0)), kind(l.at(1)), kind(l.at(2)), kind(l.last())].join(";"); }`,
      ["l.add", "l.at", "l.last", "n.sum"],
    ));

  it("test a variable again that got another value, in a loop and after a branch", () =>
    checkCalls(
      `${LIST} function walk(l) { var n = l.at(0), s = 0;
        for (var i = 0; i < 4; i++) { try { s += n.v; n = l.at(i); s += n.v + 1; } catch (e) { s += 100; n = l.at(0); } }
        return s; }
      function pick(l, c) { var n; if (c) { n = l.at(0); n.v += 1; } return n.v; }
      function test() { var l = made(2); t(function () { return walk(l); }); t(function () { return pick(l, true); });
        t(function () { return pick(l, false); }); return out.join(); }`,
      ["l.add", "l.at"],
    ));

  it("run a finally block, and a method that a getter-like call replaces the receiver in", () =>
    checkCalls(
      `${LIST} var cur; function swap() { var o = cur; cur = null; return 5; }
      function test() { var s = "", l = made(1); cur = l.at(0);
        try { cur.v = swap(); s += l.at(0).v; } finally { s += "f"; }
        try { cur.v = swap(); s += "no"; } catch (e) { s += e instanceof TypeError; } finally { s += "g"; }
        return s; }`,
      ["l.add", "l.at"],
    ));

  it("are so because the operation ends there", async () => {
    const source = `${LIST} export function told() { var l = made(1); return l.at(0).v + l.at(0).sum(); }`;
    const code = await textOf(`${source} function test() { return told(); }`, "told");
    expect(code.match(/\bthrow\b/g)).toHaveLength(2);
  });
});
