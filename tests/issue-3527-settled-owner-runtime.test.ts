// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #3527: async functions that await values which are no promises.
import { expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const PROGRAM = `
let phase = 0;
export function readPhase(): number { return phase; }
function numericHelper(seed: number): number { return seed + 42; }
export async function one(seed: number): Promise<number> { const value = await 42; return value + 1; }
export async function withHelper(seed: number): Promise<number> { const value = await numericHelper(seed); return value + 1; }
export async function many(seed: number): Promise<number> {
  let live = seed + 1;
  phase = 1;
  const first = await 42;
  phase = 2;
  live = live + first;
  const second = await (live + 1);
  phase = 3;
  const unused = await 99;
  phase = 4;
  return second + live + unused;
}
export async function returnAwait(seed: number): Promise<number> { return await (seed + 2); }
export async function voidTail(seed: number): Promise<void> { await 42; phase = 5; }
export async function resolved(seed: number): Promise<number> { const value = await Promise.resolve(seed + 1); return value + 1; }
export async function caller(seed: number): Promise<number> { return await one(seed); }
export async function foreign(seed: number): Promise<number> { return await ((one: () => Promise<number>) => one())(async () => 7); }
`;

type Exports = Record<string, (seed?: number) => any>;

/** What each function answers, one after the other, and the phase at its end. */
async function trace(exports: Exports): Promise<string[]> {
  const lines: string[] = [];
  for (const name of ["one", "withHelper", "many", "returnAwait", "voidTail", "resolved", "caller", "foreign"]) {
    const promise = exports[name]!(3);
    lines.push(`${name} ${promise instanceof Promise} ${await promise} ${exports.readPhase!()}`);
  }
  return lines;
}

it("answers promises with the values of Node", async () => {
  const node = await trace((await nodeExports(PROGRAM)) as Exports);
  expect(node[2]).toBe("many true 192 4");
  expect(await trace((await js2Exports(PROGRAM)) as Exports)).toEqual(node);
});
