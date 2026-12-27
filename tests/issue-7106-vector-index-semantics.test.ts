// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 — an array takes every kind of key as in Node: indices behind its end, negative and broken numbers, NaN,
// numbers too large for an index, booleans.
import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { TsCheckerOracle } from "../src/checker/oracle.js";
import { constBindingNumber } from "../src/shared/array-index-key.js";
import { ts } from "../src/ts-api.js";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";
import { scriptLines } from "./helpers/script-lines.js";

/** Asks both programs every question: an export's name and the arguments it gets. */
async function expectAsInNode(source: string, questions: readonly (readonly [string, ...unknown[]])[]): Promise<void> {
  const [js2, node] = [await js2Exports(source, { skipSemanticDiagnostics: true }), nodeExports(source)];
  for (const [name, ...args] of questions) {
    expect(js2[name]!(...args), `${name}(${args.map(String)})`).toBe(node[name]!(...args));
  }
}

/** One question without arguments for each export. */
const everyExport = (source: string) =>
  [...source.matchAll(/export function (\w+)/g)].map(([, name]) => [name!] as const);

describe("#7106 the keys of an array", () => {
  it("in a script", async () => {
    await scriptLines(`
      var a = [1], b = true;
      LOG([a[5], a[0.5], a[-1], a[a.length]].map(String).join());
      var c = [0, 1, 2]; c[4294967295] = 5; c[-1] = 5; LOG(c.length + " " + Object.keys(c).join());
      a[b] = 7; LOG(a[b] + " " + a[1]);
      function g(o) { return o[1.5]; }
      LOG(g({ "1.5": 7 }) + " " + g({}));`);
  });

  it("known only at run time", async () => {
    const source = `
      export function store(i: number): number { const a: number[] = [1, 2]; a[i] = 7; return a[0] * 100 + a.length; }
      export function compound(i: number): number { const a: number[] = [1, 2]; a[i | 0] += 1; return a[0] * 100 + a.length; }
      export function increment(i: number): number { const a: number[] = [1, 2]; a[i | 0]++; return a[0] * 100 + a.length; }
      export function read(i: number): number { const a: number[] = [1, 2]; return a[i] + 1; }
      export function far(n: number): number { const a: number[] = [1]; a[n] = 3; return a.length; }
      export function flag(b: boolean): number { const a: number[] = [10, 20]; a[b as any] = 5; return a[0] * 100 + a[1]; }
      export function flagBack(b: boolean): number { const a: number[] = [10, 20]; a[b as any] = 5; return a[b as any] + a[0]; }`;
    const noIndices = [0.5, -1, -2147483649, NaN, Infinity, -Infinity, 4294967295, 2 ** 53];
    await expectAsInNode(source, [
      ...["store", "compound", "increment", "read"].flatMap((name) =>
        [0, 1, 2, 5, -1].map((key) => [name, key] as const),
      ),
      ...["store", "read"].flatMap((name) => noIndices.map((key) => [name, key] as const)),
      ...["flag", "flagBack"].flatMap((name) => [true, false].map((key) => [name, key] as const)),
      ["far", 16777217],
    ]);
  });

  it("written in the program", async () => {
    const source = `
      const FOUR = 4;
      export function constant(): number { const a: number[] = [10, 20, 30]; a[4] = 1; return a.length; }
      export function bound(): number { const K = FOUR; const a: number[] = [10, 20, 30]; a[K] = 1; return a.length; }
      export function half(): number { const k = 0.5; const a: number[] = [10, 20]; a[k] = 7; return a[k] + a[0] * 100; }
      export function loop(): number {
        const a: number[] = [10, 20, 30];
        for (let i = 0; i < 3; i++) a[i - 1] = i;
        return a.length * 100 + a[0] + a[1] * 10;
      }
      export function sum(): number { const a = [1, 2, 3, 4]; let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; }`;
    await expectAsInNode(source, everyExport(source));
  });

  it("far behind the end", async () => {
    const source = `
      export function store(): number { const a: number[] = [1]; a[20000000] = 3; return a.length * 10 + a[20000000]; }
      export function compound(): number { const a: number[] = [1]; a[20000000] += 3; a[20000001]++; return a.length; }
      export function cast(): number { const a: number[] = [1]; a[16777217 as any] = 7; return a.length; }
      function readFar(a: number[]): number { return a[200000000]; }
      export function callsReadFar(): number { const v = readFar([1]); return v === v ? 0 : 1; }
      function make(): number[] { const a: number[] = [1]; a[20000000] = 3; return a; }
      function read(a: number[], i: number): number { return a[i]; }
      export function filled(): number { const a = make(); return read(a, 20000000) * 10 + read(a, 0); }
      export function large(): number { const a: number[] = []; a[0] = 1; a[200000000] = 7; return (a[200000000] | 0) * 1e9 + a.length; }`;
    await expectAsInNode(source, everyExport(source));
  });

  it("larger than 32 bits with a sign can hold", async () => {
    const writes = {
      bound: `a[2147483647] = 5;`,
      bare: `a[2147483648] = 5;`,
      constChain: `const K = 2147483648; const J = K; a[J] = 5;`,
      negatedTwice: `a[-(-2147483648)] = 5;`,
      compound: `a[2147483648] += 1;`,
      high: `a[4294967294] = 5;`,
      power: `a[2 ** 31] = 5;`,
      sum: `const K = 2147483647; a[K + 1] = 5;`,
      field: `const o = new Big(); a[o.k] = 5;`,
      narrowed: `const k: number = big(); if (k === 2147483648) a[k] = 5;`,
    };
    const functions = Object.entries(writes).map(
      ([name, write]) => `export function ${name}(): number { const a: number[] = [1]; ${write} return a.length; }`,
    );
    const source = `class Big { readonly k: 2147483648 = 2147483648; }
      function big(): number { return 2147483648; }
      ${functions.join("\n")}`;
    await expectAsInNode(source, everyExport(source));
  });

  it("whose narrowed type a call made wrong", async () => {
    const narrowed = (cls: string, body: string) =>
      `{ const o = new ${cls}(); const a: number[] = [10, 20, 30]; if (o.k === 1) { o.set(); ${body} } return 0; }`;
    const store = `a[o.k] = 7; return a.length * 100 + a[0];`;
    const source = `class Negative { k: 1 | -1 = 1; set(): void { this.k = -1; } }
      class Half { k: 1 | 0.5 = 1; set(): void { this.k = 0.5; } }
      export function negative(): number ${narrowed("Negative", store)}
      export function copied(): number ${narrowed("Negative", `const k = o.k; a[k] = 7; return a.length * 100 + a[0];`)}
      export function half(): number ${narrowed("Half", store)}
      export function halfRead(): number ${narrowed("Half", `return a[o.k] + 1;`)}`;
    await expectAsInNode(source, everyExport(source));
  });

  it("an element that is not there is undefined to a function", async () => {
    const source = `
      function isUndefined(v: any): number { return v === undefined ? 1 : 0; }
      export function probe(): number {
        const a: number[] = [1, 2];
        return isUndefined(a[9]) * 100 + isUndefined(a[2]) * 10 + isUndefined(a[0]);
      }
      export function counted(): number {
        const a: number[] = [1, 2, 3];
        let n = 0;
        for (let i = 0; i < a.length; i++) n += isUndefined(a[i]);
        return n;
      }`;
    await expectAsInNode(source, everyExport(source));
  });

  it("a binding of the module named NaN or Infinity is that binding", async () => {
    const source = `const NaN = 1; const Infinity = 2;
      export function write(): number { const a: number[] = [10, 20, 30]; a[NaN] = 7; return a.length * 100 + a[0] + a[1]; }
      export function read(): number { const a: number[] = [10, 20, 30]; return a[Infinity]; }`;
    await expectAsInNode(source, everyExport(source));
  });
});

describe("#7106 — the const binding behind a static element key", () => {
  it("follows a const chain to its number, through casts, and nothing ambient or mutable", () => {
    const { sourceFile, checker } = analyzeSource(
      `export {};
      const J = 2147483648;
      const K = J as number;
      const NaN = 2;
      const N = NaN;
      declare const D = 1;
      const C = D;
      let L = 1;
      const Half = 0.5;
      K; N; D; C; L; Half;`,
      "issue-7106-const-key.ts",
    );
    const oracle = new TsCheckerOracle(checker);
    const keys = sourceFile.statements
      .filter(ts.isExpressionStatement)
      .map((statement) => statement.expression)
      .filter(ts.isIdentifier);
    expect(Object.fromEntries(keys.map((key) => [key.text, constBindingNumber(key, oracle)]))).toEqual({
      K: 2147483648,
      N: 2,
      D: undefined,
      C: undefined,
      L: undefined,
      Half: 0.5,
    });
  });
});
