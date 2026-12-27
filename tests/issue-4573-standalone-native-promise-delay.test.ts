// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #4573: a promise that a timer settles. Three other tests read the text of `EXACT_DELAY` out of this file.
import { expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const EXACT_DELAY = `
export function delay(ms: number, value: number): Promise<number> {
  return new Promise<number>((resolve) => {
    setTimeout(() => resolve(value), ms);
  });
}
`;

type Delay = (ms: number, value: number) => Promise<number>;

/** The values in the order in which their promises settle. */
async function order(delay: Delay): Promise<number[]> {
  const settled: number[] = [];
  const waits = [delay(60, 111), delay(1, 222)].map(async (wait) => void settled.push(await wait));
  await Promise.all(waits);
  return settled;
}

it("a fast and a slow delay settle in the order of their times", async () => {
  const [node, js2] = [await nodeExports(EXACT_DELAY), await js2Exports(EXACT_DELAY, {})];
  expect(await order(js2.delay as Delay)).toEqual([222, 111]);
  expect(await order(node.delay as Delay)).toEqual([222, 111]);
});

it("a delay that starts with the program runs its reaction", async () => {
  const program = `
let observed = 0;
${EXACT_DELAY}
delay(1, 73).then((value: number) => { observed = value; });
export function readObserved(): number { return observed; }
`;
  const { readObserved } = (await js2Exports(program, {})) as { readObserved: () => number };
  expect(readObserved()).toBe(0);
  await expect.poll(readObserved, { timeout: 10_000 }).toBe(73);
});
