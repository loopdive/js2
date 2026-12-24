// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9007) Objects whose prototype is a function, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows)) it(title, () => printsAsNode(`${source}\nprint("end");`));
};

describe("#9007 a function as the prototype", () => {
  agree({
    "of Object.create": `
      function f() {} f.p = 7;
      var o = Object.create(f); o.a = 1;
      print([typeof o, o.a, o.p, "p" in o, "call" in o, Object.keys(o), Object.getPrototypeOf(o) === f].join());
      print([o instanceof Function, f.isPrototypeOf(o), Function.prototype.isPrototypeOf(o)].join());
      print([o.hasOwnProperty("a"), o.hasOwnProperty("call"), Object.hasOwn(o, "p"), o.propertyIsEnumerable("a")].join());`,
    "of Object.create, by the prototype of a function (esbuild's __toESM)": `
      function mod() { return 5; } mod.extra = 2;
      var toESM = function (m) {
        var target = m != null ? Object.create(Object.getPrototypeOf(m)) : {};
        for (var key of Object.getOwnPropertyNames(m)) if (key === "extra") target[key] = m[key];
        return target;
      };
      var o = toESM(mod); o.default = mod;
      print([o.default(), o.extra, o instanceof Function].join());`,
    "of what a constructor makes": `
      function F() { this.own = 1; }
      F.prototype = function () {}; F.prototype.type = "monster";
      var o = new F();
      print([o.own, o.type, o instanceof F, F.prototype.isPrototypeOf(o), Object.prototype.isPrototypeOf(o)].join());
      try { o(); } catch (e) { print(e instanceof TypeError); }
      try { o.call(); } catch (e) { print(e instanceof TypeError); }`,
    "asked of a primitive": `
      var F = Function("name", "this.name = name;");
      print([1 instanceof F, "s" instanceof F, new F("n") instanceof F].join());`,
    "given by its name or by Function": `
      function P() {} P.x = 3; function F() {} F.prototype = P;
      function G() {} G.prototype = Function();
      print([new F().x, new F() instanceof F, typeof new G().apply, new G() instanceof Function].join());`,
  });
});

describe("#9007 the shared walk still asks a proxy", () => {
  agree({
    "whose getPrototypeOf trap answers": `
      var p = new Proxy({}, { getPrototypeOf: function () { return Array.prototype; } });
      print([p instanceof Array, Array.prototype.isPrototypeOf(p), p instanceof Function].join());`,
    "whose getOwnPropertyDescriptor trap answers Object.hasOwn": `
      var o = new Proxy({ a: 1 }, {
        getOwnPropertyDescriptor: function (t, k) { print("trap " + k); return Object.getOwnPropertyDescriptor(t, k); },
      });
      print([Object.hasOwn(o, "a"), Object.hasOwn(o, "b")].join());`,
  });
});
