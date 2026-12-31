// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9121) A function that answers an element which may be missing answers NaN for it where no call can tell. Each program
 * runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { buildNumberProgram, expectedNumber, numberProgramSource } from "./helpers/number-programs.js";

/** `Y[o]` is missing. */
const DATA = `const X = new Int32Array(8); const Y = new Int32Array(8); const F = new Float64Array(8); let o = 8;
  function start() { for (let i = 0; i < 8; i++) { X[i] = i * 3 + 1; Y[i] = 7 - i; F[i] = i / 2; } }`;
const GET = "function get(k) { return Y[k & 15]; }";
/** Answers a missing element or a number, and as far as the compiler knows NaN. */
const EITHER_WAY = "function get(k) { let v = Y[k & 15]; if (k === 3) v = F[0] / F[0]; return v; }";

type Program = readonly [helpers: string, body: string];

/** The arrays stay memory of numbers. */
const MEMORY: Readonly<Record<string, Program>> = {
  arithmetic: [GET, "return (get(2) + 1) * 100 + (get(o) | 0);"],
  "a comparison": [GET, "return (get(2) > 3 ? 1 : 2) * 100 + (get(o) > 3 ? 1 : 2) * 10 + (get(o) === 0 ? 1 : 2);"],
  "a truth": [GET, "return (get(2) ? 1 : 2) * 10 + (get(o) ? 1 : 2);"],
  "a local": [GET, "let s = 0; for (let i = 0; i < 12; i++) { const v = get(i); if (v < 4) s += v; } return s;"],
  "a local that is answered": [
    "function get(k) { const a = Y[k & 15]; if (a === 0) return 0; return k > 4 ? a : -a; }",
    "return (get(2) | 0) * 100 + (get(6) | 0) * 10 + (get(o) | 0);",
  ],
  "a function that answers another's": [
    `${GET} function twice(k) { return get(k); }`,
    "return (twice(2) | 0) * 10 + (twice(o) | 0);",
  ],
  "a function that calls itself": [
    "function get(k) { if (k > 5) return get(k - 2); return Y[k & 15]; }",
    "return (get(7) | 0) * 10 + (get(1) | 0);",
  ],
  "functions that call each other": [
    "function get(k) { return k > 5 ? other(k) : Y[k & 15]; } function other(k) { return get(k - 2); }",
    "return (get(7) | 0) * 10 + (get(1) | 0);",
  ],
  "an answer nobody takes": [GET, "get(o); return get(2) | 0;"],
  "the key of a read": [GET, "return (X[get(2)] | 0) * 10 + (X[get(o)] | 0);"],
  "the key of a store": [GET, "X[get(o)] = 50; X[get(2)] = 60; return X[get(o)] * 100 + X[5];"],
  "a counter of the module as a key": [
    "let count = 0; function next() { return count++; }",
    "const k = Y[o]; X[k] = next(); X[k] = next(); return X[k] * 10 + X[0];",
  ],
};

/** Whatever the arrays are, the answer is that of the JS engine. */
const EITHER: Readonly<Record<string, Program>> = {
  "a comparison with undefined": [GET, "return (get(o) === undefined ? 1 : 2) * 10 + (get(2) === undefined ? 1 : 2);"],
  "a type": [GET, 'return typeof get(o) === "undefined" ? 1 : 2;'],
  "a default": [GET, "return (get(o) ?? 7) * 10 + (get(2) ?? 7);"],
  "a string": [GET, 'return ("" + get(o)).length * 10 + `${get(2)}`.length;'],
  "a local compared with undefined": [GET, "const v = get(o); return v === undefined ? 1 : 2;"],
  "one call of two that tells": [GET, "return (get(2) | 0) * 10 + (get(o) === undefined ? 1 : 2);"],
  "a call of the caller that tells": [
    `${GET} function twice(k) { return get(k); }`,
    "return (get(o) | 0) * 10 + (twice(o) === undefined ? 1 : 2);",
  ],
  "two missing ones": [GET, "return get(o) === get(o + 1) ? 1 : 2;"],
  "a missing one and NaN": [EITHER_WAY, "return (get(o) === get(o) ? 1 : 2) * 10 + (get(3) === get(3) ? 1 : 2);"],
  "a store under a missing key or NaN": [EITHER_WAY, "X[get(o)] = 50; X[get(3)] = 60; return X[get(o)] | 0;"],
  "a read under a missing key or NaN": [EITHER_WAY, "X[Y[o]] = 50; return (X[get(3)] | 0) * 100 + (X[get(o)] | 0);"],
  "an argument that is NaN": [
    "function same(k) { return k; }",
    "X[Y[o]] = 50; let k = Y[o]; if (o === 8) k = same(F[0] / F[0]); return X[k] | 0;",
  ],
  "an argument that is missing": [
    "function same(k) { return k * 1; }",
    "X[Y[o]] = 50; let k = Y[o]; if (o === 8) k = same(Y[o]); return X[k] | 0;",
  ],
  "a parameter that becomes NaN": [
    "function other(k) { k = k - F[0] / F[0]; return k; }",
    "X[Y[o]] = 50; let k = Y[o]; if (o === 8) k = other(1); return X[k] | 0;",
  ],
  "a variable of the module that becomes NaN": [
    "let held = 1; function hold() { held = F[0] / F[0]; } function read() { return held; }",
    "hold(); X[Y[o]] = 50; let k = Y[o]; if (o === 8) k = read(); return X[k] | 0;",
  ],
  "a variable of the module made NaN": [
    "let held = 0 / (o - 8); function read() { return held; }",
    "held; X[Y[o]] = 50; let k = Y[o]; if (o === 8) k = read(); return X[k] | 0;",
  ],
  "a `var` of the module": [
    "function read() { return held; } const early = read(); var held = 1;",
    "X[Y[o]] = 50; return (X[early] | 0) + (X[read()] | 0);",
  ],
  "a second `var` that is NaN": [
    "var held = 1; var held = 0 / (o - 8); function read() { return held; }",
    "X[Y[o]] = 50; let k = Y[o]; if (o === 8) k = read(); return X[k] | 0;",
  ],
  "a `var` read early, or a missing key": [
    "function probe() { start(); X[Y[o]] = 50; let k = Y[o]; if (o === 8) k = held; return X[k] | 0; } const early = probe(); var held = 1;",
    "return early * 100 + (X[held] | 0);",
  ],
  "a variable of the module that takes it": [
    `${GET} let held = 0;`,
    "held = get(o); return held === undefined ? 1 : 2;",
  ],
  "an array that takes it": [GET, "const all = [1]; all.push(get(o)); return all[1] === undefined ? 1 : 2;"],
  "an object that takes it": [GET, "const all = { v: get(o) }; return all.v === undefined ? 1 : 2;"],
  "a function that may answer nothing": [
    "function get(k) { if (k < 8) return Y[k & 15]; }",
    "return (get(2) | 0) * 10 + (get(o) === undefined ? 1 : 2);",
  ],
  "functions that call each other, and one may answer nothing": [
    "function get(k) { return k > 8 ? other(k) : Y[k & 15]; } function other(k) { if (k !== 9) return get(k - 2); }",
    "return (get(11) === undefined ? 1 : 2) * 100 + (get(10) === undefined ? 1 : 2) * 10 + (get(2) | 0);",
  ],
  "one of two functions": [
    `${GET} const other = (k) => X[k & 15];`,
    "let s = 0; for (let i = 0; i < 4; i++) { const read = i % 2 ? get : other; s = s * 10 + read(i); } return s;",
  ],
  "a function that may return without a value": [
    "function get(k) { if (k > 8) return; return k < 3 ? 4 : 0.5; }",
    "return (get(2) ?? 7) * 100 + (get(4) ?? 7) * 10 + (get(9) ?? 7);",
  ],
  "a `var` that starts with itself": [
    "function get(k) { var v = v; if (k !== 3) v = Y[k & 15]; return v; }",
    "return (get(2) | 0) * 100 + (get(3) === undefined ? 1 : 2) * 10 + (get(o) === undefined ? 1 : 2);",
  ],
  "an answer that a pattern takes apart": [
    "const pairs = [[1], [2, 3]]; function get(k) { return pairs[k]; }",
    "const [a, b = 7] = get(0); const [c, d = 7] = get(1); return a * 1000 + b * 100 + c * 10 + d;",
  ],
  "a function that is replaced": [
    `${GET} function nothing() {}`,
    "const before = get(2); get = nothing; return before * 10 + (get(2) === undefined ? 1 : 2);",
  ],
  "a number that becomes undefined": [
    "function get(k) { let v = Y[k & 7]; if (k === 3) v = undefined; return v; }",
    "return (get(2) | 0) * 10 + (get(3) === undefined ? 1 : 2);",
  ],
  "a parameter given an element and undefined": [
    `function get(k) {
      let held = Y[1]; const hold = (v) => { held = v; };
      hold(Y[k & 15]); if (k === 3) hold(undefined); return held;
    }`,
    "return (get(2) | 0) * 100 + (get(3) === undefined ? 1 : 2) * 10 + (get(o) === undefined ? 1 : 2);",
  ],
  "a function handed on": [GET, "return [8].map(get)[0] === undefined ? 1 : 2;"],
};

describe.each(["wasmgc", "linear"] as const)("functions that answer an element on %s", (backend) => {
  const compare = async ([helpers, body]: Program) => {
    const source = numberProgramSource([`${DATA}\n${helpers}`, `start(); o += 0; ${body}`]);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };
  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(false);
  });
  it.each(Object.entries(EITHER))("like the JS engine: %s", async (_name, program) => {
    await compare(program);
  });
});
