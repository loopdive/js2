// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7241 — two shapes of class the compiler once missed: a class that extends
// `Iterator`, which TypeScript's library declares as an interface only, and the
// members of `Intl.ListFormat` that return arrays. Each answers what Node answers.
import { describe } from "vitest";
import { programsAgreeWithNode } from "../helpers/rows-in-one-module.js";

const ITERATOR_CASES: Record<string, string> = {
  "own methods take the IR; the explicit constructor stays legacy": `
class C extends Iterator {
  constructor() { super(); this.i = 0; }
  m() { return 2; }
  w(d) { this.i = this.i + d; }
  next() { this.i++; return { value: this.i, done: this.i > 3 }; }
}
export function test() { const c = new C(); c.w(4); return c.m() * 100 + c.i; }`,
  "a method used as a value and through .call": `
class C extends Iterator {
  constructor() { super(); this.k = 5; }
  val() { return 7; }
  next() { return { value: this.k, done: true }; }
}
export function test() { const c = new C(); const f = c.val; return f() + C.prototype.val.call(c) * 10; }`,
  "a static method; a throwing method": `
class C extends Iterator {
  static k() { return 4; }
  t() { throw new RangeError("r"); }
}
export function test() { return C.k(); }`,
  "a get next accessor stays legacy": `
let n = 0;
class C extends Iterator {
  get next() { n++; return function () { return { value: 1, done: true }; }; }
  m() { return 3; }
}
export function test() { const c = new C(); return c.m() + n; }`,
  "a super-referencing method of a subclass of the subclass stays legacy": `
class A extends Iterator { m() { return 2; } }
class B extends A { m() { return super.m() * 10; } }
export function test() { return new B().m() + new A().m(); }`,
};

describe("#7241 classes extending a lib interface get a flat shape", () => {
  programsAgreeWithNode(Object.entries(ITERATOR_CASES), { extension: "js" });
});

const LIST_FORMAT_SOURCE = `
function h(s) { let r = 0; for (let i = 0; i < s.length; i++) r = (r * 31 + s.charCodeAt(i)) | 0; return r; }
export function test() {
  const lf = new Intl.ListFormat("en", { type: "disjunction" });
  const parts = lf.formatToParts(["x", "y", "z"]);
  const supported = Intl.ListFormat.supportedLocalesOf(["en-US"]);
  return parts.length * 1000 + h(parts[1].value + parts.map((p) => p.type).join("")) % 1000 +
    supported.length * 100000 + (Array.isArray(supported) ? 1000000 : 0) + h(JSON.stringify(parts)) % 7;
}`;

describe("#7241 array-returning ListFormat members", () => {
  programsAgreeWithNode([["formatToParts / supportedLocalesOf", LIST_FORMAT_SOURCE]], { extension: "js" });
});
