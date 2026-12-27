// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5164 — the comma operator as a value and in a `for` head, and `in` on a receiver of unknown type. The programs write
// what they do into `seen`, so that a reordered or dropped operand shows although the answer matches.
import { expect, it } from "vitest";
import { allAnswers } from "./helpers/both-answers.js";

const agrees = (title: string, source: string) =>
  it(title, async () => {
    const { js2, node } = await allAnswers(source);
    expect(js2).toEqual(node);
  });

agrees(
  "a comma answers its last operand and runs the others left to right",
  `
  let seen = "";
  const note = (n: number): number => { seen += n; return n; };
  const pure = (a: number, b: number, c: number): number => { const r = (a, b, c); return r * 10 + (a, b); };
  export const values = (): number => pure(2, 3, 4);
  export function writes(): number { let a = 0; const c = ((a = 1), 5); return c * 10 + a; }
  export function order(): string { seen = ""; note(1); const r = (note(2), 3); note(4); return seen + "=" + r; }
  export function inTry(): string { seen = ""; let r = 0; try { r = (note(7), 8); } catch { r = -1; } return seen + "=" + r; }
  function count(n: number): string {
    let j = 100, k = 0, log = "";
    for (let i = 0; i < n; i++, j--, k += 3) log += i + ":" + j + " ";
    return log + j + "," + k;
  }
  export const updatesPerPass = (): string => count(3);
  export const updatesWithoutPass = (): string => count(0);
`,
);

agrees(
  "in finds own and inherited keys, asks a proxy, and evaluates the key first",
  `
  const has = (o: any, k: any): boolean => k in o;
  export const own = (): boolean => has({ x: 1 }, "x");
  export const missing = (): boolean => has({ y: 1 }, "x");
  export const undefinedValue = (): boolean => has({ x: undefined }, "x");
  export const inherited = (): boolean => has(Object.create({ x: 9 }), "x");
  export const length = (): boolean => has([1, 2, 3], "length");
  export const index = (): boolean => has([1, 2, 3], 1);
  export const noIndex = (): boolean => has([1, 2, 3], 7);
  export const numericKey = (): boolean => has({ 0: "a" }, 0);
  export const typedObject = (): boolean => { const o = { a: 1 }; return "a" in o; };
  export const primitive = (): boolean => has(5, "x");
  export const proxy = (): boolean => "zzz" in new Proxy({ a: 1 }, { has: () => true });
  export function order(): string {
    let seen = "";
    const note = (n: number): void => { seen += n; };
    const found = (note(1), "x") in (note(2), { x: 1 } as any);
    return seen + found;
  }
`,
);
