// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { programOnPackage } from "./helpers/program-on-package.js";

const SINGLE = `
  function topFn(a) { return a; }
  class C { constructor() { this.x = 1; } m() { return 1; } }
  const registry = {};
  registry["%f%"] = topFn;
  registry["%m%"] = C.prototype.m;
  function lookup(k) { return registry[k]; }

  export function dynamicFunctionValue() {
    function ask(o) { return Object.getPrototypeOf(o) === Function.prototype ? 1 : 0; }
    return ask(topFn);
  }
  export function dynamicClassMethodValue() {
    function ask(o) { return Object.getPrototypeOf(o) === Function.prototype ? 1 : 0; }
    return ask(C.prototype.m);
  }
  export function registryFunctionValue() {
    return Object.getPrototypeOf(lookup("%m%")) === Function.prototype ? 1 : 0;
  }
  // The old answer, asserted directly so a future regression to it is named.
  export function dynamicFunctionIsNoLongerNull() {
    function ask(o) { return Object.getPrototypeOf(o) === null ? 1 : 0; }
    return ask(topFn);
  }

  export function dynamicPlainObject() {
    function ask(o) { return Object.getPrototypeOf(o) === Object.prototype ? 1 : 0; }
    return ask({ a: 1 });
  }
  export function dynamicArray() {
    function ask(o) { return Object.getPrototypeOf(o) === Array.prototype ? 1 : 0; }
    return ask([1, 2]);
  }
  export function staticClassInstance() {
    return Object.getPrototypeOf(new C()) === C.prototype ? 1 : 0;
  }
  export function staticFunctionExpression() {
    const g = function (a) { return a; };
    return Object.getPrototypeOf(g) === Function.prototype ? 1 : 0;
  }
`;

const PROVIDER = `
  export const NS = Object.freeze({
    __proto__: null,
    compare(a, b) { return a - b; },
    make() { return { tag: 7 }; },
    bag: { n: 1 },
  });`;

const CONSUMER = `
  export function providerMethod() {
    try { return Object.getPrototypeOf(NS.compare) === Function.prototype ? 1 : 0; } catch (e) { return -1; }
  }
  export function providerBagIsNotAFunction() {
    try { return Object.getPrototypeOf(NS.bag) === Function.prototype ? 1 : 0; } catch (e) { return -1; }
  }
  export function providerMethodHasNoOwnPrototype() {
    try { return NS.compare.hasOwnProperty("prototype") ? 1 : 0; } catch (e) { return -1; }
  }
`;

describe("#6609 Object.getPrototypeOf of a value that is callable only at runtime (standalone)", () => {
  it("answers %Function.prototype% module-locally, and keeps every non-callable receiver", async () => {
    const ex = await programOnPackage("export const NS = undefined;", SINGLE);
    expect(ex.dynamicFunctionValue()).toBe(1);
    expect(ex.dynamicClassMethodValue()).toBe(1);
    expect(ex.registryFunctionValue()).toBe(1);
    // The base answer, named: it was `null`, and it must not come back.
    expect(ex.dynamicFunctionIsNoLongerNull()).toBe(0);
    expect(ex.dynamicPlainObject()).toBe(1);
    expect(ex.dynamicArray()).toBe(1);
    expect(ex.staticClassInstance()).toBe(1);
    expect(ex.staticFunctionExpression()).toBe(1);
  });

  it("answers %Function.prototype% for a method reached across a standalone link", async () => {
    const ex = await programOnPackage(PROVIDER, CONSUMER);
    expect(ex.providerMethod()).toBe(1);
    expect(ex.providerBagIsNotAFunction()).toBe(0);
    expect(ex.providerMethodHasNoOwnPrototype()).toBe(0);
  });
});
