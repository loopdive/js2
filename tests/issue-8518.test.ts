// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it("splice removes and inserts for every shape of start, count and items", async () => {
  await agrees(`
    var out = [];
    function show(removed, a) { out.push(removed.join() + "/" + removed.length + "/" + a.join() + "/" + a.length); }
    function of() { return [1, 2, 3, 4, 5]; }
    var a = of(); show(a.splice(1, 2), a);
    a = of(); show(a.splice(1, 0, 8, 9), a);
    a = of(); show(a.splice(1, 1, 8), a);
    a = of(); show(a.splice(1, 1, 7, 8, 9), a);
    a = of(); show(a.splice(0, 3, 9), a);
    a = of(); show(a.splice(), a);
    a = of(); show(a.splice(undefined), a);
    a = of(); show(a.splice(2), a);
    a = of(); show(a.splice(2, undefined), a);
    a = of(); show(a.splice(-2), a);
    a = of(); show(a.splice(-9, 1), a);
    a = of(); show(a.splice(9, 1, 6), a);
    a = of(); show(a.splice(1, -3, 6), a);
    a = of(); show(a.splice("1", "2.9"), a);
    a = of(); show(a.splice(NaN, Infinity), a);
    var splice = a.splice, args = [1, 1, "x", "y"];
    a = of(); show(splice.apply(a, args), a);
    a = of(); show(Array.prototype.splice.call(a, 3), a);
    a = of(); show(splice.apply(a, []), a);
    out = out.join(" ");
  `);
}, 600_000);

it("splice keeps holes, reads and writes in the specified order and answers a new Array", async () => {
  await agrees(`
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
    function number(name, n) { return { valueOf: function () { log.push(name); return n; } }; }
    function run(o, args) {
      var removed = Array.prototype.splice.apply(o, args);
      log.push(Object.getOwnPropertyNames(removed).join("+"), Array.isArray(removed) + "", Object.getOwnPropertyNames(o).join("+"));
    }
    run(logged(5, { 0: "a", 1: "b", 3: "d", 4: "e" }), [number("start", 1), number("count", 2)]);
    run(logged(3, { 0: "a", 2: "c" }), [1, 0, "x", "y"]);
    run(logged(3, { 0: "a", 2: "c" }), [0, 1, "x"]);
    run({ length: 0 }, []);
    var h = [1, , 3, , 5], r = h.splice(1, 2);
    log.push((0 in r) + "" + (1 in r) + (1 in h) + (2 in h) + h.length);
    var out = log.join();
  `);
}, 600_000);

it("splice throws where a step fails, after the steps before it", async () => {
  await agrees(`
    var out = [];
    function kind(name, f) { try { out.push(name + f()); } catch (e) { out.push(name + (e.constructor === TypeError)); } }
    var frozen = Object.freeze([1, 2]);
    kind("frozen", function () { return frozen.splice(0, 1); });
    var fixed = [1, 2, 3]; Object.defineProperty(fixed, "length", { writable: false });
    kind("fixed", function () { return fixed.splice(0, 1); });
    out.push(fixed[0], fixed[1], 2 in fixed);
    var sealed = Object.seal([1, 2, 3]);
    kind("sealed", function () { return sealed.splice(0, 1); });
    out.push(sealed.join());
    kind("null", function () { return Array.prototype.splice.call(null); });
    kind("long", function () { return Array.prototype.splice.call({ length: 9007199254740991 }, 0, 0, 1); });
    kind("near", function () { return Array.prototype.splice.call({ length: 9007199254740991 }, 9007199254740990, 1).length; });
    out = out.join();
  `);
}, 600_000);

it("splice puts the removed elements into what a species constructor makes", async () => {
  await agrees(`
    function S(length) { this.made = length; }
    var a = [1, 2, 3, 4]; a.constructor = { [Symbol.species]: S };
    var r = a.splice(1, 2, "x");
    var out = [r instanceof S, Array.isArray(r), r.made, r.length, r[0], r[1], a.join()].join("|");
  `);
}, 600_000);

it("(#9073) splice of a Proxy, into what a species constructor makes as a Proxy", async () => {
  await agrees(`
    var a = new Proxy([1, 2, 3], {}), C = {};
    C[Symbol.species] = function () { return new Proxy([], {}); };
    var b = [4, 5]; b.constructor = C;
    var r = Array.prototype.splice.call(a, 0, 1), s = b.splice(0, 1);
    var out = [r.length, r[0], Array.isArray(r), a.length, a[0], s.length, s[0], b.join()].join("|");
  `);
}, 600_000);

it("(#9735) splice, push and unshift of a String or a String object write what they can, then throw", async () => {
  await agrees(`
    var lines = [], names = ["splice", "push", "unshift"];
    names.forEach(function (name) {
      [[], [1], [1, 1], [3, 0, "x"]].forEach(function (args) {
        ["", "abc", new String("abc")].forEach(function (receiver) {
          try { lines.push(Array.prototype[name].apply(receiver, args).length); } catch (e) { lines.push(e.name); }
          lines.push(Object.getOwnPropertyNames(receiver).join());
        });
      });
    });
    var out = lines.join("|");
  `);
}, 180_000);
