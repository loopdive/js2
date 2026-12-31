// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7108 — `Array.prototype.indexOf` / `includes` / `join` on a number or
// string array. Every program answers as in Node.

import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

/** Every exported function without parameters answers as in Node. */
async function expectMatchesNode(source: string): Promise<void> {
  const answers = await js2Exports(source, { skipSemanticDiagnostics: true });
  for (const [name, inNode] of Object.entries(await nodeExports(source))) {
    expect((answers[name] as () => unknown)(), name).toBe((inNode as () => unknown)());
  }
}

const NUMBER_SEARCH = `
function idx(xs: number[], v: number): number { return xs.indexOf(v); }
function has(xs: number[], v: number): boolean { return xs.includes(v); }
export function searchNumbers(): number {
  const xs = [3, 1.5, -0, NaN, 7, 1.5];
  let r = 0;
  if (idx(xs, 1.5) === 1) r += 1;    // first match wins
  if (idx(xs, 0) === 2) r += 2;      // -0 === +0
  if (idx(xs, NaN) === -1) r += 4;   // IsStrictlyEqual: NaN never found
  if (idx(xs, 9) === -1) r += 8;
  if (has(xs, NaN)) r += 16;         // SameValueZero: NaN found
  if (has(xs, 0)) r += 32;
  if (!has(xs, 2)) r += 64;
  if (idx([], 1) === -1) r += 128;
  return r;
}
`;

const STRING_SEARCH_JOIN = `
export function strings(): number {
  const xs = ["a", "bc", "", "bc"];
  let r = 0;
  if (xs.indexOf("bc") === 1) r += 1;
  if (xs.indexOf("") === 2) r += 2;
  if (xs.indexOf("z") === -1) r += 4;
  if (xs.includes("a")) r += 8;
  if (!xs.includes("A")) r += 16;
  if (xs.join() === "a,bc,,bc") r += 32;
  if (["p", "q"].join("") === "pq") r += 64;
  if (["only"].join(", ") === "only") r += 128;
  return r;
}
`;

const NUMBER_JOIN = `
function jn(xs: number[], sep: string): string { return xs.join(sep); }
export function joinNumbers(): number {
  let r = 0;
  if (jn([1, 2.5, -0, NaN, 1e21, -3], "-") === "1-2.5-0-NaN-1e+21--3") r += 1;
  if (jn([], ",") === "") r += 2;
  if (jn([4], "::") === "4") r += 4;
  const ys = [10, 20];
  if (ys.join() === "10,20") r += 8;
  return r;
}
`;

// The caller is legacy-owned (array-literal elisions), so the IR scan sees
// legacy's f64 \`undefined\` / absence markers.
const HOLES = `
function has(xs: number[], v: number): boolean { return xs.includes(v); }
function idx(xs: number[], v: number): number { return xs.indexOf(v); }
function jn(xs: number[]): string { return xs.join("-"); }
export function holes(): number {
  const h = [1, , NaN, 3] as number[];
  let r = 0;
  if (has(h, NaN)) r += 1;
  if (idx(h, 3) === 3) r += 2;
  if (jn(h) === "1--NaN-3") r += 4;
  const u = [1, undefined, 2] as number[];
  if (jn(u) === "1--2") r += 8;
  if (!has([undefined as unknown as number], NaN)) r += 16;
  return r;
}
`;

const INFERRED_EMPTY = `
export function counted() {
  const xs = [];
  for (let i = 0; i < 5; i++) xs.push(i * 2);
  let r = 0;
  if (xs.indexOf(6) === 3) r += 1;
  if (xs.join("") === "02468") r += 2;
  if (xs.includes(8)) r += 4;
  return r;
}
`;

// Whole numbers (#3734): a fractional or out-of-range
// needle never matches a truncated element.
const NARROWED = `
export function narrowed(): number {
  const values: number[] = [];
  for (let i = 0; i < 10; i++) values.push(i & 7);
  let r = 0;
  if (values.indexOf(1.5) === -1) r += 1;
  if (values.indexOf(2147483648) === -1) r += 2;
  if (values.indexOf(7) === 7) r += 4;
  if (!values.includes(NaN)) r += 8;
  if (values.join("") === "0123456701") r += 16;
  return r;
}
`;

describe("#7108 — indexOf / includes / join on number and string arrays", () => {
  it(`an array of small whole numbers finds no fraction`, async () => {
    await expectMatchesNode(NARROWED);
  });

  it(`number indexOf / includes match node`, async () => {
    await expectMatchesNode(NUMBER_SEARCH);
  });

  it(`string-literal search and join match node`, async () => {
    await expectMatchesNode(STRING_SEARCH_JOIN);
  });

  it(`number join renders -0, NaN, exponents and empty arrays like node`, async () => {
    await expectMatchesNode(NUMBER_JOIN);
  });

  it(`holes and undefined elements answer like node`, async () => {
    await expectMatchesNode(HOLES);
  });

  it(`an inferred empty number array answers like node`, async () => {
    await expectMatchesNode(INFERRED_EMPTY);
  });
});
