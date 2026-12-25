// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

describe("#9247 a TypedArray as a prototype", () => {
  it.each([
    [
      "reads and `in` end at its elements, and at its missing ones",
      `Uint8Array.prototype[5] = "never"; var t = new Uint8Array([7, 8]), o = Object.create(t);
       var out = [o[0], o["1"], o[5], o["-0"], o["1.5"], 0 in o, 5 in o, "-0" in o, "x" in o, o.x, o.hasOwnProperty(0),
         Object.getPrototypeOf(o) === t].join();`,
    ],
    [
      "a chain of several objects, whose own properties come first",
      `var t = new Float64Array([1.5, 2.5]), a = Object.create(t); Object.defineProperty(a, "1", { value: "a", writable: true });
       var o = Object.create(Object.create(a)); function F() {} F.prototype = t; var f = new F();
       o[1] = "o"; var out = [o[0], o[1], a[1], t[1], f[1], f[2], t.isPrototypeOf(o)].join();`,
    ],
    [
      "a write to an element's index makes an own property, one to a missing index nothing",
      `var n = 0, v = { valueOf: function () { n++; return 3; } }, t = new Uint8Array([7]), o = Object.create(t);
       o[0] = v; o[1] = v; o["1.5"] = v; o.x = 1;
       var out = [o[0] === v, t[0], o.hasOwnProperty(0), o.hasOwnProperty(1), Object.keys(o).join("|"), n].join();`,
    ],
    [
      "setPrototypeOf of an array, a String and an ordinary object",
      `var t = new Uint8Array([7]), a = Object.setPrototypeOf([], t), s = Object.setPrototypeOf(new String(""), t);
       var p = Object.setPrototypeOf({ q: 1 }, t);
       a[1] = 5; s[1] = 5; var out = [a.length, a.hasOwnProperty(1), s.hasOwnProperty(1), a[0], p[0], p.q]; a[0] = 6; s[0] = 6;
       out = out.concat([a.length, a[0], s[0], t[0]]).join();`,
    ],
    [
      "a hole of an array",
      `var a = [, 2, , 4]; Object.setPrototypeOf(a, new Uint8Array([7, 8, 9]));
       var s = ""; for (var i = 0; i < 6; i++) s += a[i] + (i in a) + ";"; var out = s;`,
    ],
    [
      "a non-extensible and a strict write",
      `var o = Object.preventExtensions(Object.create(new Uint8Array(1))), out = "";
       (function () { "use strict"; try { o[0] = 1; } catch (e) { out += e.name; } o[1] = 1; })(); out += Object.keys(o).length;`,
    ],
    [
      "Reflect with another receiver, and a proxy",
      `var t = new Uint8Array([7]), o = Object.create(t), n = 0, r = {};
       var out = [Reflect.set(o, 0, 5, r), r[0], Reflect.set(o, 3, 5, r), 3 in r, Reflect.get(o, 0, r), Reflect.has(o, 3)];
       var p = new Proxy(o, { defineProperty: function (x, k, d) { n++; return Reflect.defineProperty(x, k, d); } });
       p[0] = 9; p[4] = 9; out = out.concat([n, o[0], o.hasOwnProperty(4), t[0]]).join();`,
    ],
    [
      "for-in, delete, a TypedArray below a TypedArray and named accessors",
      `var t = new Uint8Array([7, 8]), o = Object.create(t), k = []; o.z = 1; for (var x in o) k.push(x);
       var u = Object.setPrototypeOf(new Uint8Array([1]), t), e = "";
       try { o.length; } catch (x) { e = x.name; } var out = [k.join("|"), delete o[0], o[0], u[0], u[1], 1 in u, e].join();`,
    ],
    [
      "a function, a class and a proxy of a function",
      `Uint8Array.prototype[5] = "never"; var t = new Uint8Array([7, 8]), below = Object.create(t);
       function read(o) { return [o[0], o[5], 0 in o, 5 in o, Object.getPrototypeOf(o) === t].join(); }
       var f = Object.setPrototypeOf(function () {}, t), g = Object.setPrototypeOf(() => 1, below), p = new Proxy(function () {}, {});
       Object.setPrototypeOf(p, below); f[5] = 2; f[0] = 3;
       var out = [read(f), read(g), read(p), f.hasOwnProperty(5), f.hasOwnProperty(0), t[0]].join("/");`,
    ],
    [
      "a generator object, whose function's prototype it is",
      `Uint8Array.prototype[5] = "never"; function* g() { yield 1; } g.prototype = new Uint8Array([7, 8]);
       var o = g(), out = [o[0], o[5], 0 in o, 5 in o].join();`,
    ],
    [
      "a long numeric key that an object below it has",
      `var o = Object.create(new Uint8Array(1)); Object.defineProperty(o, "123456789012345678", { value: 4 });
       var out = "" + o["123456789012345678"];`,
    ],
    [
      "with, whose object loses the name",
      `var o = Object.create(new Int32Array(10)), out; Object.defineProperty(o, "NaN", { configurable: true, value: 100 });
       with (o) { out = NaN; delete o.NaN; out += "," + NaN; }`,
    ],
  ])("%s", { timeout: 120_000 }, (_name, source) => agreesWithNode(source, true, runnerOptions()));
});
