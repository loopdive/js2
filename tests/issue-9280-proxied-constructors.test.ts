// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const NAME = `function name(f) { try { return f(); } catch (e) { return e.name; } }`;

describe("#9280 a built-in constructor behind a proxy or a variable", () => {
  it.each([
    [
      "new on a proxy without a trap",
      `var D = new Proxy(Date, {}), M = new Proxy(new Proxy(Map, {}), {}), A = new Proxy(Array, {}), E = new Proxy(TypeError, {});
       var m = new M([[1, "one"]]), a = new A(1, 2, 3), e = new E("text");
       var out = [new D(5).getTime(), m.get(1), m instanceof Map, Object.getPrototypeOf(m) === Map.prototype, Array.isArray(a), a.join("|"),
         new A(3).length, e.message, e instanceof TypeError, e instanceof E, new (new Proxy(Uint8Array, {}))([1, 300]).join("|")].join();`,
    ],
    [
      "a trap that passes the construction on",
      `var log = [], P = new Proxy(Date, { construct: function (t, list, n) { log.push(list.length, n === P); return Reflect.construct(t, list, n); } });
       var d = new P(7), out = [d.getTime(), d instanceof Date, log.join("|")].join();`,
    ],
    [
      "a proxy of a class, whose trap passes new.target on, beside a bound function",
      `class C { constructor(x) { this.x = x; this.own = new.target === P; } } function f() { return this; }
       var P = new Proxy(C, { construct: (t, list, n) => Reflect.construct(t, list, n) });
       var p = new P(4), out = [p.x, p.own, p instanceof C, f.bind(3)() == 3].join();`,
    ],
    [
      "Reflect.construct of a constructor in a variable, with another newTarget",
      `function N() {} N.prototype.n = 1; var out = [];
       [Map, Set, Date, RangeError, Array, String].forEach(function (C) {
         var o = Reflect.construct(C, [], N); out.push(Object.getPrototypeOf(o) === N.prototype, o.n, Object.prototype.toString.call(o)); });
       out = out.join();`,
    ],
    [
      "a proxy as newTarget, whose get trap finds the prototype",
      `var log = [], proto = { own: true }, N = new Proxy(function () {}, { get: function (t, k) { log.push(String(k)); return k === "prototype" ? proto : t[k]; } });
       var C = [Map][0], m = Reflect.construct(C, [], N), o = Reflect.construct(function () { this.z = 1; }, [], N);
       Map.prototype.set.call(m, 1, 2); var out = [Map.prototype.get.call(m, 1), m.own, o.own, o.z, log.join("|")].join();`,
    ],
    [
      "a newTarget whose prototype is no object keeps the built-in's own",
      `function N() {} N.prototype = 3; var out = [Date, Error, Set].map(function (C) {
         return Object.getPrototypeOf(Reflect.construct(C, [], N)) === C.prototype; }).join();`,
    ],
    [
      "what is no constructor throws",
      `${NAME} var P = new Proxy(Map, {}), arrow = new Proxy(() => 1, {});
       var out = [name(() => new arrow()), name(() => Reflect.construct(Map, [], arrow)), name(() => Reflect.construct(arrow, [])), name(() => P()),
         name(() => Reflect.construct(Map, [], 3)), name(() => new (new Proxy(Symbol, {}))())].join();`,
    ],
    [
      "a class that extends the built-in, made through the proxy",
      `var P = new Proxy(Array, {}); class Mine extends Array { get mine() { return true; } }
       var a = Reflect.construct(P, [1, 2], Mine), out = [a.mine, a.length, a instanceof Mine, Array.isArray(a)].join();`,
    ],
  ])("%s", { timeout: 120_000 }, (_name, source) => agreesWithNode(source, true, runnerOptions()));
});
