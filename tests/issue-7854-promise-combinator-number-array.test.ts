// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #7854: the Promise combinators take an array of plain numbers, whatever receiver they are called on.
import { expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SOURCE = `
class P<T> extends Promise<T> {}
const text = (promise: Promise<unknown>) => promise.then((value) => JSON.stringify(value));
export function all(values: number[]) { return text(Promise.all(values)); }
export function race(values: number[]) { return text(Promise.race(values)); }
export function allSettled(values: number[]) { return text(Promise.allSettled(values)); }
export function any(values: number[]) { return text(Promise.any(values)); }
export function called(values: number[]) { return text(Promise.all.call(Promise, values)); }
export function subclass(values: number[]) { return text(P.all(values)); }
export async function promises(values: number[]) {
  const results = await Promise.all(values.map((value) => Promise.resolve(value)));
  return results.join();
}
export function resolved(values: number[]) {
  const original = Promise.resolve;
  (Promise as any).resolve = original;
  return text(Promise.all(values));
}
`;

it("#7854 combinators over numbers settle as in Node", async () => {
  const js2 = await js2Exports(SOURCE);
  const node = nodeExports(SOURCE);
  for (const name of Object.keys(node))
    expect([name, await js2[name]!([3, 4.5])]).toEqual([name, await node[name]!([3, 4.5])]);
});
