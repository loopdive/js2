// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9592: a `var` or `let` that nothing writes again counts as a constant where the length of a typed array or the range
 * of an index is proven. Each program runs on both backends against the same source in the JS engine.
 */
import { describe, expect, it } from "vitest";
import type { Backend } from "./helpers/neutral-programs.js";
import {
  buildNumberProgram as build,
  expectedNumber as expected,
  type NumberProgram as Program,
  numberProgramSource as sourceOf,
} from "./helpers/number-programs.js";

const FILL = `for (let i = 0; i < X.length; i++) X[i] = i * 3; let s = 0; for (let i = 0; i < X.length; i++) s += X[i];`;

const CONSTANT: Record<string, Program> = {
  "a length in a `var`": [`var N = 6; var X = new Float64Array(N);`, `${FILL} return s + N;`],
  "a length in a `let`": [`let N = 6; const X = new Int32Array(N * N + 1);`, `${FILL} return s;`],
  "a length computed from another one": [
    `var N = 4; var M = N * 2; var X = new Uint8Array(M - 1);`,
    `${FILL} return s * 10 + X.length;`,
  ],
  "a view": [
    `var BYTES = 32; var AT = 8; var X = new Int32Array(new ArrayBuffer(BYTES), AT, 4);`,
    `${FILL} return s * 10 + X.length;`,
  ],
  "a bound of a loop": [
    `var N = 5; var X = new Uint8Array(N + 1); function count() { let c = 0; for (var i = 0; i <= N; i++) if (X[i] === 1) c++; return c; }`,
    `X[N] = 1; X[0] = 1; return count();`,
  ],
  "a length in a function's `var`": [``, `var n = 5; const X = new Float64Array(n); ${FILL} return s;`],
};

const REWRITTEN: Record<string, Program> = {
  "an assignment": [`var N = 3; N = 5; var X = new Int32Array(N);`, `${FILL} return s;`],
  "an assignment in a function that runs before": [
    `var N = 3; function grow() { N = 6; } grow(); var X = new Int32Array(N);`,
    `${FILL} return s;`,
  ],
  "an update": [`let N = 3; N++; var X = new Int32Array(N);`, `${FILL} return s;`],
  "a pattern": [`var N = 3; [N] = [4]; var X = new Int32Array(N);`, `${FILL} return s;`],
  "a head of a loop": [`var N = 3; for (N of [7]); var X = new Int32Array(N);`, `${FILL} return s;`],
  "a second declaration": [`var N = 3; var N = 5; var X = new Int32Array(N);`, `${FILL} return s;`],
};

const EARLY: Record<string, Program> = {
  "a function called before the declaration": [
    `function make() { return new Int32Array(N).length; } let early = make(); var N = 4; var X = new Int32Array(N);`,
    `${FILL} return s * 100 + early * 10 + make();`,
  ],
  ...Object.fromEntries(
    ["let", "const"].map((kind) => [
      `a \`${kind}\` that a function reads too early`,
      [
        `let r = 0; try { r = size(); } catch (e) { r = e instanceof ReferenceError ? 1 : 2; } ${kind} N = 5; function size() { const X = new Float64Array(N); X[0] = 7; return X[0]; }`,
        `return r * 10 + size();`,
      ] as const,
    ]),
  ),
  "a function's `let` read too early": [
    ``,
    `let r = 0; try { r = size(); } catch (e) { r = 1; } let n = 5; function size() { const X = new Float64Array(n); X[0] = 7; return X[0]; } return r * 10 + size();`,
  ],
  "a `var` in the arm of an `if` that did not run": [
    `function size(c) { if (c === 0) var n = 5; else if (c === 1) return new Float64Array(n).length; return n; }`,
    `return size(1) * 10 + size(0);`,
  ],
  "a `var` in a case that did not run": [
    `function size(c) { switch (c) { case 0: var n = 5; case 1: return new Float64Array(n).length; case 2: return n === undefined ? 1 : 2; } }`,
    `return size(0) * 100 + size(1) * 10 + size(2);`,
  ],
  "a declaration behind the array": [`var X = new Int32Array(N); var N = 4;`, `${FILL} return s * 10 + X.length;`],
  "a function's `var` read in the first round of a loop": [
    ``,
    `let r = 0; for (let i = 0; i < 2; i++) { const X = new Int32Array(n); r = r * 10 + X.length; var n = 3; } return r;`,
  ],
};

async function runs(program: Program, backend: Backend) {
  const source = sourceOf(program);
  const { value, realm } = await build(source, backend);
  expect(value).toBe(expected(source));
  return realm;
}

describe.each<Backend>(["wasmgc", "linear"])("#9592 variables that stay as they are (%s)", (backend) => {
  it.each(Object.entries(CONSTANT))("is a constant: %s", async (_, program) => {
    expect(await runs(program, backend)).toBe(false);
  });
  it.each(Object.entries(REWRITTEN))("is none after %s", async (_, program) => {
    await runs(program, backend);
  });
  it.each(Object.entries(EARLY))("is none for %s", async (_, program) => {
    await runs(program, backend);
  });
});
