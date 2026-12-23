// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

/** An array-like whose elements `held` and `length` write down each read and write. */
const LOGGED = `
  var log = [];
  function logged(length, held) {
    var o = {};
    function track(k, v) {
      Object.defineProperty(o, k, {
        get: function () { log.push("get " + k); return v; },
        set: function (w) { log.push("set " + k + "=" + w); v = w; },
        configurable: true,
      });
    }
    track("length", length);
    for (var k in held) track(k, held[k]);
    return o;
  }
  function run(method, o, args) {
    log.push(method + " " + Array.prototype[method].apply(o, args) + " " + Object.getOwnPropertyNames(o).join("+"));
  }
`;

const KIND = `function kind(f) { try { return f() + ""; } catch (e) { return e.constructor === TypeError ? "TypeError" : "other"; } }`;

it.each([
  `var a = [1, 2]; var out = a.shift() + "|" + a.join() + "|" + a.length + "|" + a.shift() + a.shift() + a.length;`,
  `var a = [1, 2]; var out = a.unshift(8, 9) + "|" + a.join() + "|" + a.unshift() + "|" + a.join();`,
  `var a = [1, 2, 3]; var out = [a.at(0), a.at(-1), a.at(3), a.at(-4), a.at(), a.at(NaN), a.at("1"), a.at(-1.9), a.at(-0.5)].join();`,
  `var q = [0], n = 0; while (q.length && n < 20) { var x = q.shift(); n++; q.push(x + 1, x + 2); } var out = n + ":" + q.join();`,
  `var out = [].concat([].at(0), new Uint8Array([4, 5]).at(-1), new Uint8Array(2).at(2)).join();`,
])(
  "%s",
  async (source) => {
    await agrees(source);
  },
  600_000,
);

it("shift and unshift keep the holes and take the specified steps in order", async () => {
  await agrees(`${LOGGED}
    var a = [, 1, , 2]; a.shift(); log.push((0 in a) + "" + (1 in a) + (2 in a) + a.length);
    var h = [1, , 2]; h.unshift(7, 8); log.push((3 in h) + "" + (4 in h) + h.length);
    run("shift", logged(3, { 0: "a", 2: "c" }), []);
    run("shift", logged(0, {}), []);
    run("unshift", logged(2, { 1: "b" }), ["x", "y"]);
    run("unshift", logged(2, { 1: "b" }), []);
    run("at", logged("2", { 1: "b" }), [-1]);
    var out = log.join();
  `);
}, 600_000);

it("shift of an array the realm cannot move by itself takes the specified steps", async () => {
  await agrees(`
    var out = [];
    var hole = [1, , 3]; out.push(hole.shift(), 0 in hole, hole.length, hole[1]);
    var got = [1, 2, 3]; Object.defineProperty(got, "1", { get: function () { return "g"; }, set: function (v) { out.push("set" + v); }, configurable: true });
    out.push(got.shift(), got.length, got[0], got[1]);
    var none = [null, 2]; out.push(none.shift(), none.shift(), none.shift(), none.length);
    var long = []; long.length = 5; long[0] = "a"; out.push(long.shift(), long.length, 0 in long);
    Array.prototype[1] = "p"; var over = [7, , 9]; over.shift(); out.push(over[0], over.hasOwnProperty("0"), over.length); delete Array.prototype[1];
    var last = [1, 2]; Object.defineProperty(last, "1", { configurable: false }); try { last.shift(); } catch (e) { out.push(e.name, last.join("/"), last.length); }
    var fixed = [1, 2]; Object.defineProperty(fixed, "length", { writable: false }); try { fixed.shift(); } catch (e) { out.push(e.name, 1 in fixed, fixed.length); }
    var extra = [1, 2]; extra.x = "x"; extra.shift(); out.push(extra.join(), extra.x, Object.keys(extra).join("/"));
    out = out.join();
  `);
}, 600_000);

it("a receiver that cannot change, a String and a length past 2^53 - 1 are TypeErrors", async () => {
  await agrees(`${KIND}
    var frozen = Object.freeze([1, 2]);
    var out = [
      kind(function () { return frozen.shift(); }),
      kind(function () { return frozen.unshift(1); }),
      kind(function () { return Array.prototype.shift.call("ab"); }),
      kind(function () { return Array.prototype.shift.call(""); }),
      kind(function () { return Array.prototype.unshift.call("ab"); }),
      kind(function () { return Array.prototype.shift.call(null); }),
      kind(function () { return Array.prototype.at.call(undefined, 0); }),
      kind(function () { return Array.prototype.unshift.call({ length: 9007199254740991 }, 1); }),
      kind(function () { return Array.prototype.unshift.call({ length: 9007199254740991 }); }),
      kind(function () { return new Uint8Array(1).at.call([1], 0); }),
      kind(function () { return [1].at({ valueOf: function () { throw new TypeError(); } }); }),
    ].join();
  `);
}, 600_000);

it("the methods answer through call, apply, a variable and a computed name", async () => {
  await agrees(`
    var a = [1, 2, 3], shift = a.shift, name = "unshift";
    var out = [shift.call(a), a[name](5, 6), Array.prototype.unshift.apply(a, [7, 8, 9]), a.join("-"), a["at"](-2)].join();
  `);
}, 600_000);
