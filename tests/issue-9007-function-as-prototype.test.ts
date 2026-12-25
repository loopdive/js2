// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9007) Objects whose prototype is a function, on the strict Prepared entry against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    it(title, () => printsAsNode(`${source}\nprint("end");`, ["wasmgc", "linear"]));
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
    "by the statics under a bundler's names": `
      var __create = Object.create, __getProtoOf = Object.getPrototypeOf, __getOwnPropNames = Object.getOwnPropertyNames;
      var __defProp = Object.defineProperty, __getOwnPropDesc = Object.getOwnPropertyDescriptor;
      var __hasOwnProp = Object.prototype.hasOwnProperty;
      var __commonJS = (cb, mod) => function __require() {
        return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
      };
      var __copyProps = (to, from, except, desc) => {
        if (from && typeof from === "object" || typeof from === "function") {
          for (let key of __getOwnPropNames(from))
            if (!__hasOwnProp.call(to, key) && key !== except)
              __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
        }
        return to;
      };
      var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
        isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
        mod
      ));
      var require_lib = __commonJS({ "lib.js"(exports, module) {
        module.exports = function add(a, b) { return a + b; };
        module.exports.twice = function (a) { return 2 * a; };
      } });
      var lib = __toESM(require_lib());
      print([lib.default(1, 2), lib.twice(4), lib instanceof Function].join());`,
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
