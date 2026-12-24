// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #8951: a typed array of a module is memory of numbers (#8886) when it is a view of its own `ArrayBuffer`, when it is
 * filled, and when a stored value is one number or another. The second table holds programs that see more than that.
 */
import { describe, expect, it } from "vitest";
import type { Backend } from "./helpers/neutral-programs.js";
import {
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
  numberProgramSource,
} from "./helpers/number-programs.js";

const VIEW = `const X = new Int32Array(new ArrayBuffer(4 * 6), 0, 6);`;

const BUFFERS: Record<string, NumberProgram> = {
  "a view of all of its memory": [
    VIEW,
    `let s = 0; for (let i = 0; i < 6; i++) X[i] = i * i; for (let i = 0; i < 7; i++) s = (s + X[i]) | 0; return s * 10 + X.length;`,
  ],
  "a view without a length": [
    `const X = new Uint16Array(new ArrayBuffer(8));`,
    `X[3] = 65537; X[4] = 9; return X[3] * 10 + X.length;`,
  ],
  "a view of the end of its memory": [
    `const X = new Float64Array(new ArrayBuffer(32), 8); const Y = new Uint8Array(new ArrayBuffer(32), 5, 3);`,
    `X[2] = 1.5; X[3] = 7; Y[2] = 257; Y[3] = 4; let i = 3; return X[2] + X.length * 10 + Y[2] * 100 + (Y[i] === undefined ? 1000 : 0);`,
  ],
  "a fill": [
    `${VIEW} const Y = new Uint8Array(3); const Z = new Float32Array(2);`,
    `X[1] = 5; X.fill(-1); Y.fill(300); Z.fill(0.1); return X[0] + X[5] * 10 + Y[2] * 100 + Z[1] * 1e9;`,
  ],
  "a fill with what is not known to be a number": [
    `${VIEW} const o = { k: 9 }; const Y = new Int32Array([4]);`,
    `X.fill(o.k); const a = X[5]; X.fill("az".charCodeAt(1)); let i = 1; const b = X[0]; X.fill(Y[i]); return a * 1000 + b + X[3];`,
  ],
  "a fill reads its value once, before it stores": [
    `${VIEW} let n = 0; function next() { X[0] = 40; return ++n; }`,
    `X.fill(next() + X[0]); return X[0] + X[5] * 100 + n;`,
  ],
  "a fill in a loop and in a closure": [
    `${VIEW} const clear = () => { X.fill(2); };`,
    `let s = 0; for (let i = 0; i < 3; i++) { X.fill(i); s += X[i]; X[i] = 9; } clear(); return s * 10 + X[2];`,
  ],
  "a fill before the declaration": [
    `let r = 0; function early() { try { X.fill(1); return 1; } catch (e) { return e instanceof ReferenceError ? 7 : 8; } } r = early(); ${VIEW}`,
    `return r * 10 + early() + X[3];`,
  ],
  "one number or another": [
    VIEW,
    `for (let i = 0; i < 6; i++) X[i] = i % 2 === 0 ? 43 : i > 2 ? 45 : -1; return X[0] + X[1] * 100 + X[3] * 10000;`,
  ],
};

const REALM: Record<string, NumberProgram> = {
  "memory with a name": [
    `const M = new ArrayBuffer(8); const X = new Int32Array(M, 0, 2); const Y = new Uint8Array(M);`,
    `X[0] = 258; return Y[0] * 10 + Y[1];`,
  ],
  "memory that is read off the array": [VIEW, `X[0] = 258; return new Uint8Array(X.buffer)[0];`],
  "memory that can grow": [
    `const X = new Int32Array(new ArrayBuffer(8, { maxByteLength: 16 }));`,
    `X[0] = 3; return X.length * 10 + X[0];`,
  ],
  "memory whose size is no number": [
    `const X = new Int32Array(new ArrayBuffer([16])); const Y = new Uint8Array(new ArrayBuffer([8]), 2, 3);`,
    `X[1] = 3; return X.length * 100 + X[0] * 10 + X[1] + Y.length * 1000;`,
  ],
  "a constructor of the same name": [
    `class ArrayBuffer { constructor() { this.length = 2; this[0] = 7; } } const X = new Int32Array(new ArrayBuffer(8));`,
    `return X[0] * 10 + X.length;`,
  ],
  "a fill of a part": [VIEW, `X.fill(3, 1, -1); return X[0] + X[1] * 10 + X[4] * 100 + X[5] * 1000;`],
  "a fill whose answer is used": [VIEW, `const Y = X.fill(3); return Y[1] * 1;`],
  "a fill of a table": [`const T = [1, 2, 3];`, `T.fill(4); return T[1] * 1;`],
  "another fill": [
    `${VIEW} Object.getPrototypeOf(Int32Array.prototype).fill = function () { this[0] = 77; };`,
    `X.fill(3); return X[0] * 10 + X[1];`,
  ],
  "another fill by way of another array": [
    `${VIEW} Object.getPrototypeOf(Uint8Array.prototype).fill = function () { this[0] = 77; };`,
    `X.fill(3); return X[0] * 10 + X[1];`,
  ],
};

/** `new` throws a RangeError for these, so the module does not start. */
const MISFITS = [
  "new ArrayBuffer(8), 0, 3",
  "new ArrayBuffer(8), 2",
  "new ArrayBuffer(6)",
  "new ArrayBuffer(8), 12",
  "new ArrayBuffer(2 ** 40), 0, 4",
];

describe.each<Backend>(["wasmgc", "linear"])("#8951 on %s", (backend) => {
  it.each(Object.entries(BUFFERS))("memory of numbers: %s", async (_, program) => {
    const source = numberProgramSource(program);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });
  it.each(Object.entries(REALM))("a realm array: %s", async (_, program) => {
    const source = numberProgramSource(program);
    expect(await buildNumberProgram(source, backend)).toMatchObject({ value: expectedNumber(source), realm: true });
  });
  it.each(MISFITS)("a view that does not fit: %s", async (view) => {
    const source = numberProgramSource([`const X = new Int32Array(${view});`, `return X.length;`]);
    expect(() => expectedNumber(source)).toThrow(expect.objectContaining({ name: "RangeError" }));
    await expect(buildNumberProgram(source, backend)).rejects.toBeInstanceOf(WebAssembly.Exception);
  });
  it.each(["a view of all of its memory", "a fill", "one number or another"])("no array is left: %s", async (name) => {
    expect((await buildNumberProgram(numberProgramSource(BUFFERS[name]!), backend)).realm).toBe(false);
  });
});
