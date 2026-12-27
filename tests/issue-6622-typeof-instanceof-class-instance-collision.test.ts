// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#6622 mechanism A: __reflect_is_constructor's bare $__ta_ctor ref.test", () => {
  itAnswersAsNode([
    [
      "Reflect.construct(fn, [], <field-less class instance>) throws TypeError (IsConstructor(newTarget) must be false — fix-witness, module-local, base answered 'no-throw')",
      `    class C {}
    const T = Int8Array; // registers $__ta_ctor in THIS module
    void T.of(1, 2, 3).length; // .of() is what actually registers $__ta_ctor here
    function idAny(x) { return x; } // force the DYNAMIC IsConstructor(newTarget) path
    function __run() {
      try {
        const nt = idAny(new C());
        Reflect.construct(Object, [], nt);
        return "no-throw";
      } catch (e) {
        return e && e.name ? e.name : String(e);
      }
    }
let __s = "";
export function prepare() { try { __s = "" + (__run()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
export function at(i: number) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1], ["at", 2], ["at", 3], ["at", 4], ["at", 5], ["at", 6], ["at", 7], ["at", 8]],
    ],
    [
      "a genuine TypedArray constructor is still a valid Reflect.construct newTarget (control)",
      `  class C {}
  function idAny(x) { return x; }
  function __run() {
    const nt = idAny(Int8Array);
    const r = Reflect.construct(Object, [], nt);
    return typeof r;
  }
let __s = "";
export function prepare() { try { __s = "" + (__run()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
export function at(i: number) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1], ["at", 2], ["at", 3], ["at", 4], ["at", 5]],
    ],
    [
      "a class WITH a declared field (not field-less) never collides with $__ta_ctor (control)",
      `  class D { constructor(y) { this.y = y; } }
  const T = Int8Array;
  void T.of(1, 2, 3).length; // .of() is what actually registers $__ta_ctor here
  function idAny(x) { return x; }
  function __run() {
    try {
      const nt = idAny(new D(1));
      Reflect.construct(Object, [], nt);
      return "no-throw";
    } catch (e) {
      return e && e.name ? e.name : String(e);
    }
  }
let __s = "";
export function prepare() { try { __s = "" + (__run()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
export function at(i: number) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1], ["at", 2], ["at", 3], ["at", 4], ["at", 5], ["at", 6], ["at", 7], ["at", 8]],
    ],
    [
      "an ordinary $Object prototype pair (no class involved) is unaffected (control)",
      `  function idAny(x) { return x; }
  function __run() {
    const a = {};
    const b = Object.create(a);
    return idAny(a).isPrototypeOf(idAny(b)) ? "yes" : "no";
  }
let __s = "";
export function prepare() { try { __s = "" + (__run()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
export function at(i: number) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1], ["at", 2]],
    ],
  ]);
});
