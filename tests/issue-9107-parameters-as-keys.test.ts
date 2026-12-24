// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9107) A parameter that takes an element which may be missing, and is the key of a read or stands behind a test that
 * only a number passes, is a number parameter. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

const DATA = "const X = new Int32Array(8); const Y = new Int32Array(8); const T = [0.5, 1, 2];";
const FILL = "for (let i = 0; i < 8; i++) { X[i] = i * 3 + 1; Y[i] = 7 - i; } let o = 8; o += 0;";
/** `f` gets an element, a missing one and NaN. */
const CALLS = `${FILL} return f(Y[2]) * 10000 + f(Y[o]) * 100 + f(0 / (o - 8));`;

/** The arrays stay memory of numbers. */
const MEMORY: Readonly<Record<string, string>> = {
  "the key of a read": "function f(k) { return X[k] | 0; }",
  "the key of a comparison": "function f(k) { return (X[k] & 1) !== 0 ? 1 : 2; }",
  "the key of a read, handed on": "function g(k) { return X[k] | 0; } function f(k) { return g(k) + 1; }",
  "the key of two arrays": "function f(k) { return (X[k] | 0) + (Y[(k)] | 0); }",
  "an array that is filled": "function f(k) { X.fill(3); return (X[k] | 0) + X.length; }",
  "a store behind a test": "function f(k) { if (k >= 0) X[k] = 5; return X[5] + X[0]; }",
  "a copy behind a test": "function f(k) { const v = k > 0 ? k : -k; return v > 0 ? v : 9; }",
  "a store behind the truth": "function f(k) { if (k) X[k] = 6; return X[5] + X[0]; }",
};

/** Whatever the arrays are, the answer is that of the JS engine. */
const EITHER: Readonly<Record<string, string>> = {
  "a property that a missing key made":
    "function put(k) { X[k] = 50; } function f(k) { put(Y[8 + (o0 | 0)]); return X[k] | 0; } let o0 = 0;",
  "a property made by name": 'function f(k) { X["undefined"] = 40; return X[k] | 0; }',
  "a property made with a dot": "function f(k) { X.undefined = 41; return X[k] | 0; }",
  "an inherited property": "function f(k) { Object.prototype.undefined = 42; return X[k] | 0; }",
  "an inherited property of typed arrays":
    "function f(k) { Object.getPrototypeOf(Int32Array.prototype).undefined = 43; return X[k] | 0; }",
  "a store through another name": "const Z = X; function f(k) { Z[Y[9]] = 44; return X[k] | 0; }",
  "a property of what `fill` answers": "function f(k) { X.fill(1).undefined = 44; return X[k] | 0; }",
  "another name by `fill`": "function f(k) { const Z = X.fill(1); Z[Y[9]] = 44; return X[k] | 0; }",
  "a method read by its name": 'function f(k) { X["reverse"]().undefined = 44; return X[k] | 0; }',
  "a string from `fill`":
    'function g(v) { return v + v; } function f(k) { X.fill(1).undefined = "7"; return +g(X[Y[9]]); }',
  "a property of the prototype": "function f(k) { Int32Array.prototype.undefined = 42; return X[k] | 0; }",
  "a string of the prototype":
    'function g(v) { return v + v; } function f(k) { Int32Array.prototype.undefined = "7"; return +g(X[Y[9]]); }',
  "a property of the prototype by a name":
    "function f(k) { const P = Int32Array.prototype; P.undefined = 42; return X[k] | 0; }",
  "a getter of the prototype":
    'function f(k) { Object.defineProperty(Int32Array.prototype, "undefined", { configurable: true, get() { return 7; } }); return X[k] | 0; }',
  "a prototype handed to `new`":
    "class Box { constructor(C) { C.prototype.undefined = 42; } } function f(k) { new Box(Int32Array); return X[k] | 0; }",
  "a prototype by another array":
    "function f(k) { new Int32Array(1).constructor.prototype.undefined = 42; return X[k] | 0; }",
  "the key of an object": "const O = { undefined: 45, NaN: 46 }; function f(k) { return O[k] | 0; }",
  "the key of a store": "function f(k) { X[k] = 47; return (X[Y[9]] | 0) + X[5]; }",
  "a count of a property": "function f(k) { X[k]++; return X[Y[9]] === undefined ? 1 : 2; }",
  "a comparison beside the read": "function f(k) { return k === undefined ? 1 : X[k] | 0; }",
  "the other arm of the test": "function f(k) { return k > 0 ? 3 : k === undefined ? 4 : 5; }",
  "behind the test": "function f(k) { let s = 0; if (k > 0) s = 1; return k === undefined ? 4 : s; }",
  "a test of another parameter":
    "function g(j, k) { return j > 0 ? (k === undefined ? 4 : 5) : 6; } function f(k) { return g(1, k); }",
  "a test of a negation": "function f(k) { return !(k > 0) ? (k === undefined ? 4 : 5) : 6; }",
  "a test of one of two": "function f(k) { return k > 0 || T[1] === 1 ? (k === undefined ? 4 : 5) : 6; }",
};

describe.each(["wasmgc", "linear"] as const)("parameters as keys on %s", (backend) => {
  const compare = async (helper: string) => {
    const source = numberProgramSource([`${DATA}\n${helper}`, CALLS]);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };
  it.each(Object.entries(MEMORY))("%s", async (_name, helper) => {
    expect((await compare(helper)).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("like the JS engine: %s", async (_name, helper) => {
    await compare(helper);
  });
});
