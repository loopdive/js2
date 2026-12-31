// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#6614 accessor-literal return carrier, standalone — single module", () => {
  itAnswersAsNode([
    [
      "carries the accessor object out of every function spelling the existing arm does not reach",
      `const M = { mk() { return { get g() { return 5; } }; } }; const r = M.mk();
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "carries the accessor object out of every function spelling the existing arm does not reach (2)",
      `const mk = function () { return { get g() { return 5; } }; }; const r = mk();
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "carries the accessor object out of every function spelling the existing arm does not reach (3)",
      `const mk = () => ({ get g() { return 5; } }); const r = mk();
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "carries the accessor object out of every function spelling the existing arm does not reach (4)",
      `function o() { function mk() { return { get g() { return 5; } }; } return mk(); } const r = o();
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "carries the accessor object out of every function spelling the existing arm does not reach (5)",
      `class C { mk() { return { get g() { return 5; } }; } } const r = new C().mk();
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "carries the accessor object out of every function spelling the existing arm does not reach (6)",
      `const r = (function () { return { get g() { return 5; } }; })();
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "carries the accessor object out of every function spelling the existing arm does not reach (7)",
      `const M = { mk() { const o = { get g() { return 5; } }; return o; } }; const r = M.mk();
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "observes the getter exactly once, in spec order, for the real harness shape",
      `const H = {
  toPrimitiveObserver(calls, primitiveValue, propertyName) {
    return {
      get valueOf() {
        calls.push("get " + propertyName + ".valueOf");
        return function () { calls.push("call " + propertyName + ".valueOf"); return primitiveValue; };
      },
      get toString() {
        calls.push("get " + propertyName + ".toString");
        return function () { calls.push("call " + propertyName + ".toString"); return primitiveValue.toString(); };
      },
    };
  },
}; const calls = []; const obs = H.toPrimitiveObserver(calls, 2, "p");
  let __s = "";
  export function prepare() { try { __s = "" + ((function () { const n = +obs; return calls.join("|") + "=>" + n; })()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
  export function at(i) { return __s.charCodeAt(i); }`,
      [
        ["prepare"],
        ["at", 0],
        ["at", 1],
        ["at", 2],
        ["at", 3],
        ["at", 4],
        ["at", 5],
        ["at", 6],
        ["at", 7],
        ["at", 8],
        ["at", 9],
        ["at", 10],
        ["at", 11],
        ["at", 12],
        ["at", 13],
        ["at", 14],
        ["at", 15],
        ["at", 16],
        ["at", 17],
        ["at", 18],
        ["at", 19],
        ["at", 20],
        ["at", 21],
        ["at", 22],
        ["at", 23],
        ["at", 24],
        ["at", 25],
        ["at", 26],
        ["at", 27],
        ["at", 28],
        ["at", 29],
        ["at", 30],
      ],
    ],
    [
      "observes the getter exactly once, in spec order, for the real harness shape (2)",
      `const H = {
  toPrimitiveObserver(calls, primitiveValue, propertyName) {
    return {
      get valueOf() {
        calls.push("get " + propertyName + ".valueOf");
        return function () { calls.push("call " + propertyName + ".valueOf"); return primitiveValue; };
      },
      get toString() {
        calls.push("get " + propertyName + ".toString");
        return function () { calls.push("call " + propertyName + ".toString"); return primitiveValue.toString(); };
      },
    };
  },
}; const calls = []; const obs = H.toPrimitiveObserver(calls, 7, "q");
  let __s = "";
  export function prepare() { try { __s = "" + ((function () { const s = \`\${obs}\`; return calls.join("|") + "=>" + s; })()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
  export function at(i) { return __s.charCodeAt(i); }`,
      [
        ["prepare"],
        ["at", 0],
        ["at", 1],
        ["at", 2],
        ["at", 3],
        ["at", 4],
        ["at", 5],
        ["at", 6],
        ["at", 7],
        ["at", 8],
        ["at", 9],
        ["at", 10],
        ["at", 11],
        ["at", 12],
        ["at", 13],
        ["at", 14],
        ["at", 15],
        ["at", 16],
        ["at", 17],
        ["at", 18],
        ["at", 19],
        ["at", 20],
        ["at", 21],
        ["at", 22],
        ["at", 23],
        ["at", 24],
        ["at", 25],
        ["at", 26],
        ["at", 27],
        ["at", 28],
        ["at", 29],
        ["at", 30],
        ["at", 31],
        ["at", 32],
      ],
    ],
    [
      "observes the getter exactly once, in spec order, for the real harness shape (3)",
      `const H = {
  toPrimitiveObserver(calls, primitiveValue, propertyName) {
    return {
      get valueOf() {
        calls.push("get " + propertyName + ".valueOf");
        return function () { calls.push("call " + propertyName + ".valueOf"); return primitiveValue; };
      },
      get toString() {
        calls.push("get " + propertyName + ".toString");
        return function () { calls.push("call " + propertyName + ".toString"); return primitiveValue.toString(); };
      },
    };
  },
}; const calls = []; const obs = H.toPrimitiveObserver(calls, 3, "r");
  let __s = "";
  export function prepare() { try { __s = "" + ((function () { const n = +obs + +obs; return calls.length + ":" + n; })()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
  export function at(i) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1], ["at", 2]],
    ],
    [
      "leaves every spelling that already worked exactly as it was",
      `function mk() { return { get g() { return 5; } }; } const r = mk();
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "leaves every spelling that already worked exactly as it was (2)",
      `const r = { get g() { return 5; } };
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "leaves every spelling that already worked exactly as it was (3)",
      `const M = { mk(v) { return { g: v }; } }; const r = M.mk(5);
    let __s = "";
    export function prepare() { try { __s = "" + (r.g); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "leaves every spelling that already worked exactly as it was (4)",
      `const M = { mk(v) { return { m() { return v; } }; } }; const r = M.mk(5);
    let __s = "";
    export function prepare() { try { __s = "" + (r.m()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "leaves every spelling that already worked exactly as it was (5)",
      `const M = { mk(v) { return function () { return v; }; } }; const r = M.mk(5);
    let __s = "";
    export function prepare() { try { __s = "" + (r()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      { prepare: [], at: [0] },
    ],
    [
      "leaves every spelling that already worked exactly as it was (6)",
      `const M = { mk(a, b) { return { a: a, b: b }; } }; const r = M.mk(2, 3);
    let __s = "";
    export function prepare() { try { __s = "" + (r.a * 10 + r.b); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1]],
    ],
  ]);
});
