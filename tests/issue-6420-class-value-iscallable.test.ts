// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { programOnPackage } from "./helpers/program-on-package.js";

describe("#6420 — a local class VALUE is a typeof-function but not callable", () => {
  it("rejects direct and super calls while preserving typeof, new, and plain-object rejection", async () => {
    const exports = await programOnPackage(
      "export const NS = undefined;",
      `
      class K { constructor(n) { this.n = n; } }
      function isFunction(v: any) { return typeof v === "function" ? 1 : 0; }
      function invoke(v: any) { return v(); }
      function construct(C: any) { return new C(41).n; }
      export function probe() {
        var n = 0;
        n += isFunction(K);
        try { invoke(K); } catch (e) { n += e instanceof TypeError ? 2 : 20; }
        var proto: any = { v: K };
        var o: any = { __proto__: proto, m() { return super.v(); } };
        try { o.m(); } catch (e) { n += e instanceof TypeError ? 4 : 40; }
        if (construct(K) === 41) n += 8;
        try { invoke({}); } catch (e) { n += e instanceof TypeError ? 16 : 160; }
        return n;
      }
    `,
    );
    expect(exports.probe!()).toBe(31);
  }, 300_000);

  it("continues to call ordinary, bound, arrow, getter, generator, async, and builtin values", async () => {
    const exports = await programOnPackage(
      "export const NS = undefined;",
      `
      function ordinary() { return 1; }
      function* generator() { yield 1; }
      async function asyncFunction() { return 1; }
      const getter = { get value() { return () => 4; } };
      function invoke(v: any) { v(); return 1; }
      function invoke2(v: any, a: any, b: any) { v(a, b); return 1; }
      export function ordinaryControl() { return invoke(ordinary); }
      export function boundControl() { return invoke(ordinary.bind(null)); }
      export function arrowControl() { return invoke(() => 2); }
      export function getterControl() { return invoke(getter.value); }
      export function generatorControl() { return invoke(generator); }
      export function asyncControl() { return invoke(asyncFunction); }
      export function builtinControl() { return invoke2(Math.max, 2, 5); }
    `,
    );
    expect({
      ordinary: exports.ordinaryControl!(),
      bound: exports.boundControl!(),
      arrow: exports.arrowControl!(),
      getter: exports.getterControl!(),
      generator: exports.generatorControl!(),
      async: exports.asyncControl!(),
      builtin: exports.builtinControl!(),
    }).toEqual({ ordinary: 1, bound: 1, arrow: 1, getter: 1, generator: 1, async: 1, builtin: 1 });
  }, 300_000);
});

describe("#6420 — a class of another module", () => {
  it("is a function that only `new` can call", async () => {
    const program = await programOnPackage(
      `class K { constructor(n) { this.n = n; } }
      function callable() { return 17; }
      function force(v) { return v(); }
      force(callable);
      export const NS = Object.freeze({ __proto__: null, K, callable });`,
      `function invoke(v) { return v(); }
      function construct(C) { return new C(9).n; }
      export function typeofK() { return typeof NS.K; }
      export function callK() {
        try { invoke(NS.K); return 0; } catch (e) { return e instanceof TypeError ? 2 : 3; }
      }
      export function callCallable() { return invoke(NS.callable); }
      export function newK() { return construct(NS.K); }`,
    );
    expect(program.typeofK!()).toBe("function");
    expect(program.callK!()).toBe(2);
    expect(program.callCallable!()).toBe(17);
    expect(program.newK!()).toBe(9);
  });
});
