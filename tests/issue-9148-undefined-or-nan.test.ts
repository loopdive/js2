// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9148) Values out of memory of numbers that may be a missing element and may be NaN. One number cannot say which, so
 * such a value is the dynamic value where its user tells the two apart. Each program runs compiled and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";

const DATA = "const X = new Int32Array(8); const Y = new Int32Array(8); const F = new Float64Array(8);\n";
const FILL = "for (let i = 0; i < 8; i++) { X[i] = i * 3; Y[i] = 7 - i; F[i] = i / 2; } let s = 0;\n";
/** `k` is missing, NaN or an element, as `i` says. */
const KEY = "function key(i) { let k = Y[i]; if (i === 3) k = Y[9] + 1; return k; }\n";
const EACH = "for (let i = 8; i > 1; i = i === 8 ? 3 : i - 1)";

/** The arrays stay memory of numbers. */
const MEMORY: Readonly<Record<string, NumberProgram>> = {
  "a store under either": [
    DATA,
    `${FILL} for (let i = 2; i < 10; i++) { let k = Y[i]; if (i === 3) k = Y[9] + 1; X[k] = i; s = s * 3 + (X[k] | 0); } return s;`,
  ],
  "a key that a store under NaN leaves alone": [
    DATA,
    `${FILL} let k = Y[8]; X[k] = 5; if (X[1] > 2) k = F[0] / F[0]; X[k] = 7; return X[Y[8]] * 10 + (X[k] > 0 ? 1 : 2);`,
  ],
  "a property that may be NaN, as a key": [
    DATA,
    `${FILL} const k = Y[8]; X[k] = 1; X[k] = Y[X[k] + 9] + 1; Y[X[k]] = 3; Y[Y[9]] = 5; return Y[X[k]] > 0 ? 1 : 2;`,
  ],
  "an equality with a sum of missing ones": [
    DATA,
    `${FILL} const a = Y[8], b = Y[2]; X[a] = X[a] + X[b]; X[b] = X[b] + 1; return (X[a] === X[b] ? 1 : 2) + (X[a] === X[a] ? 10 : 20) + (X[Y[1]] !== X[a] ? 100 : 200);`,
  ],
  "NaN stored and then found": [
    DATA,
    `${FILL} const k = Y[8]; X[k] = F[0] / F[0]; Y[X[k]] = 6; Y[Y[9]] = 2; return Y[k] * 10 + (Y[X[k]] > 0 ? 1 : 2);`,
  ],
  "an update makes a number of the property": [
    DATA,
    `${FILL} const k = Y[8]; X[k]++; Y[k] = 4; return (X[k] === X[k] ? 1 : 2) + (Y[X[k]] | 0) * 10;`,
  ],
  "the value under either": [
    DATA,
    `${FILL} X[Y[8]] = 6; ${EACH} { let k = Y[i]; if (i === 3) k = Y[9] + 1; const v = X[k]; s = s * 4 + (v === undefined ? 1 : v === 6 ? 2 : 3); } return s;`,
  ],
  "a read that shows the property is missing": [
    DATA,
    `${FILL} const k = Y[8]; if (s > 0) X[k] = 1; return X[k] === undefined ? 1 : 2;`,
  ],
  "a read that shows the property is NaN": [
    DATA,
    `${FILL} const k = Y[8]; X[k] = F[0] / F[0]; return (X[k] === undefined ? 1 : 2) + (typeof X[k] === "number" ? 10 : 20);`,
  ],
  "a fractional and a negative key": [
    DATA,
    `${FILL} X[Y[8]] = 5; for (let i = 1; i < 9; i = i === 3 ? 8 : i + 2) { let k = F[i]; if (i === 1) k = Y[7] - 1; s = s * 3 + (X[k] > 0 ? 1 : 2); X[k] = 2; } return s * 100 + X[1];`,
  ],
  "the elements of floats": [
    DATA,
    `${FILL} F[1] = F[0] / F[0]; F[Y[8]] = 3; ${EACH} { const k = i === 3 ? F[1] : F[i * 2]; s = s * 5 + (F[k] | 0) + (F[k] === F[9] ? 1 : 0); } return s;`,
  ],
};

/** The arrays are memory here too, but ToNumber of a dynamic value brings the realm with it. */
const CONVERTED: Readonly<Record<string, NumberProgram>> = {
  "a neighbour of a missing key": [
    DATA,
    `${FILL} for (let i = 0; i < 10; i++) { const c = Y[i]; let n = c; if (i & 1) n = c - 1; if (X[n] < 9) { X[n] = 9; s += i; } } return s;`,
  ],
  "a slot that is counted up": [
    DATA,
    `${FILL} for (let i = 0; i < 12; i++) { const t = Y[i % 10]; const slot = X[t]; F[slot] = i; X[t] = slot + 1; } return s + F[1] * 100 + (F[Y[8]] | 0) + X[2];`,
  ],
  "either stored into the property": [
    DATA,
    `${FILL} const k = Y[8]; Y[k] = 4; ${EACH} { let v = Y[i]; if (i === 3) v = Y[9] + 1; X[k] = v; s = s * 10 + (Y[X[k]] | 0); } return s;`,
  ],
};

/** The key or value is not shown to be a number or missing: the array is an object. */
const OTHERS: Readonly<Record<string, NumberProgram>> = {
  "a key a function answers": [DATA + KEY, `${FILL} X[Y[8]] = 4; ${EACH} s = s * 10 + (X[key(i)] | 0); return s;`],
  "a key that is a string at last": [
    `${DATA}const o = { a: 1 };`,
    `${FILL} o.a = "undefined"; let k = Y[8]; X[k] = 5; if (X[1] > 2) k = o.a; return X[k] > 0 ? 1 : 2;`,
  ],
  "a string stored into the property": [
    `${DATA}const o = { a: 1 };`,
    `${FILL} o.a = "5"; let k = Y[8]; if (X[1] > 9) k = Y[9] + 1; X[k] = o.a; return X[k] + 1;`,
  ],
  "an inherited property": [
    `${DATA}Object.prototype.undefined = 4;`,
    `${FILL} let k = Y[8]; if (X[1] > 9) k = Y[9] + 1; if (s > 0) X[k] = 1; return X[k] > 0 ? 1 : 2;`,
  ],
};

const STORED = "X[Y[9]] = 5; const k = Y[8];";
/** Each value is a missing element that an operator or a conditional hands on, beside what else it may answer. */
const HANDED_ON: Readonly<Record<string, string>> = {
  "`&&`": "X[1] && Y[8]",
  "`||`": "X[0] || Y[8]",
  "`??`": "Y[9] ?? Y[8]",
  "`&&` that stops": "Y[9] && 0",
  "a conditional with an arm that is dynamic": "k === undefined ? Y[9] : k",
  "a conditional in a conditional": "s > 0 ? 1 : typeof k === 'number' ? k : X[9]",
};

describe.each(["wasmgc", "linear"] as const)("values that may be undefined or NaN on %s", (backend) => {
  const compare = async (program: NumberProgram) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
    return built;
  };

  it.each(Object.entries(MEMORY))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(false);
  });
  it.each(Object.entries(HANDED_ON))("a missing element out of %s", async (_name, value) => {
    await compare([DATA, `${FILL} ${STORED} X[${value}] = 7; return X[Y[9]] * 10 + (X[${value}] | 0);`]);
    await compare([DATA, `${FILL} ${STORED} F[k] = 1; F[k] = ${value}; return F[k] === undefined ? 1 : 2;`]);
  });
  it.each(Object.entries(CONVERTED))("%s", async (_name, program) => {
    expect((await compare(program)).storesMembers).toBe(false);
  });
  it.each(Object.entries(OTHERS))("%s", async (_name, program) => {
    expect((await compare(program)).realm).toBe(true);
  });
});
