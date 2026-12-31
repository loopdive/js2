// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7010: the shapes of generators that once needed a buffer of the host answer as in Node.
import { expect, it } from "vitest";
import { jsOracle, runNativeFirst } from "./helpers/native-generator-contract.js";

/** What an async iterator hands over, as text. */
const COLLECT = `
async function collect(values: AsyncIterable<any>): Promise<string> {
  let text = "";
  for await (const value of values) text += value + ";";
  return text;
}`;

const rows: [title: string, source: string][] = [
  [
    "a static async method taken off its class",
    `class C { static async *gen() { yield 1; yield 2; yield 3; } }
     export async function test() { const f = C.gen; return collect(f()); }`,
  ],
  [
    "yield* of an awaited value",
    `const g = async function* (value: any) { yield* await value; };
     export async function test() { return collect(g(Promise.resolve([1, 2]))); }`,
  ],
  [
    "yield* of an awaited value in a private static method",
    `class C { static async *#g(value: any) { yield* await value; } static get g() { return this.#g; } }
     export async function test() { return collect(C.g([1, 2])); }`,
  ],
  [
    "yield inside for-await",
    `async function* lines() { yield 1; yield 2; }
     class C { static async *gen() { for await (const line of lines()) { yield line * 10; } } }
     export async function test() { return collect(C.gen()); }`,
  ],
  [
    "a static async method that reads this",
    `class C { static v = 3; static async *m() { yield this.v; } }
     export async function test() { return collect(C.m()); }`,
  ],
  [
    "nested yields among spread properties",
    `class C { *m(): any { yield { ...yield 1, y: 1, ...yield yield 2 }; } }
     export async function test() {
       const it = new C().m();
       const steps = [it.next(), it.next({ a: 5 }), it.next("next"), it.next({ b: 6 })].map((step) => step.value);
       return JSON.stringify(steps);
     }`,
  ],
  [
    "yield in a try with finally",
    `let log = "";
     const g = async function* () { try { yield 1; yield 2; } finally { log += "closed"; } };
     export async function test() { for await (const value of g()) { log += value; break; } return log; }`,
  ],
];

it.each(rows)("%s", async (_title, program) => {
  const source = COLLECT + program;
  expect(await runNativeFirst(source)).toBe(await jsOracle(source));
});
