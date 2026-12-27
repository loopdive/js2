// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#4616) Constructors, rest parameters and inner functions as jest and vitest use them.
import { rowsAgreeWithNode } from "./helpers/rows-in-one-module.js";

rowsAgreeWithNode([
  [
    "`new (…constructor)(2)` in one expression, and through a variable",
    `
function t9(): any {
  const arr: any = [1, 2];
  const n: any = new (Object.getPrototypeOf(arr).constructor)(2);
  return "len=" + String(n.length) + " isArr=" + String(Array.isArray(n));
}
function t10(): any {
  const arr: any = [1, 2];
  const c: any = Object.getPrototypeOf(arr).constructor;
  const n: any = new c(2);
  return "len=" + String(n.length) + " isArr=" + String(Array.isArray(n));
}
return t9() + t10();`,
  ],
  [
    "a function with a rest parameter in a variable of any type",
    `
function spy(...args: any[]) { return args.length; }
function t(): any { const f: any = spy; return String(f(1, 2)); }
return t();`,
  ],
  [
    "a parameter before the rest parameter",
    `
function spy(first: any, ...rest: any[]) { return String(first) + "|" + String(rest.length); }
function t(): any { const f: any = spy; return String(f("a", 1, 2)); }
return t();`,
  ],
  [
    "an inner function with a rest parameter as the answer",
    `
function make(): any {
  function spy(...args: any[]) { return args.length === 0 ? "none" : args[0]; }
  return spy;
}
function t(): any { const f: any = make(); return String(f("x")); }
return t();`,
  ],
  [
    "the shape of `vi.fn` and `vi.spyOn`",
    `
const spies: any = [];
const vi: any = {
  fn(implementation?: any) {
    const callList: any = [];
    function spy(...args: any[]) {
      callList.push(args);
      if (typeof implementation === "function") return implementation.apply(this, args);
    }
    spy.mock = { calls: callList };
    spy.mockImplementation = function (next: any) { implementation = next; return spy; };
    spy.mockRestore = function () {};
    return spy;
  },
  spyOn(object: any, key: any) {
    const original = object[key];
    const spy = vi.fn(function (this: any) { return original.apply(this, arguments); });
    spy.mockRestore = function () { object[key] = original; };
    spies.push({ object, key });
    object[key] = spy;
    return spy;
  },
};
function t1(): any {
  const f: any = vi.fn(function (x: any) { return x + 1; });
  return String(f(1)) + "|" + String(f.mock.calls.length);
}
function t4(): any {
  const s: any = vi.spyOn(Array, "isArray").mockImplementation(function () { return true; });
  const r = Array.isArray("not-an-array");
  s.mockRestore();
  return String(r) + "|" + String(s.mock.calls.length);
}
return t1() + t4();`,
  ],
  [
    "inner functions that use a variable of the method around them",
    `
const vi: any = {
  mk(kind: any) {
    const callList: any = [];
    function restSpy(...args: any[]) { callList.push(args); return callList.length; }
    function plainSpy(a?: any) { callList.push(a); return callList.length; }
    return kind === "rest" ? restSpy : plainSpy;
  },
};
function t(): any {
  const r: any = vi.mk("rest");
  const p: any = vi.mk("plain");
  return String(r(1)) + "|" + String(r(2)) + "|" + String(p("a")) + "|" + String(p("b"));
}
return t();`,
  ],
]);
