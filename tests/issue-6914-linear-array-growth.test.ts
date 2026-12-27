// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6914: an array that grows is the same array under each of its names, on linear memory too.
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SOURCE = `
export function storeBehindTheEnd(): number {
  const values = [1.5, -2.25]; const alias = values;
  alias[31] = 3.75;
  return values[31];
}
export function push(): number {
  const a = [7];
  for (let i = 1; i <= 30; i++) a.push(i);
  return a[0] + a[1] + a[30] + a.length;
}
export function pushUnderAnotherName(): number {
  const a = [1]; const b = a;
  for (let i = 0; i < 20; i++) a.push(i);
  return b.length + b[20];
}
`;

describe("#6914 an array that grows", () => {
  it.each(["standalone", "linear"] as const)("%s", async (target) => {
    const [js2, node] = [await js2Exports(SOURCE, { target }), nodeExports(SOURCE)];
    for (const name of Object.keys(node)) expect(js2[name]!(), name).toBe(node[name]!());
  });
});
