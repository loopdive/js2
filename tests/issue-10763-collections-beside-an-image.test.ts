// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10763: a collection on linear memory reads the objects that the program begins with, so they count for whether it pays. */
import binaryen from "binaryen";
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import type { Exports } from "./helpers/neutral-programs.js";

/** `work` keeps one of the `n` lists it makes, so only the collector can free the others. */
const SOURCE = `const table: { i: number; text: string }[] = [];
for (let i = 0; i < 300000; i++) table.push({ i, text: "v" + (i % 1000) });
const kept: unknown[] = [];
function work(n: number): number[][] {
  const lists: number[][] = [];
  for (let i = 0; i < n; i++) lists.push([i, i + 1, i + 2]);
  kept[0] = lists[5];
  return lists.slice(0, 1000);
}
export function run(n: number): number { return work(n).length + work(n).length + work(n).length + table.length; }`;

it("collects when as much is new as it has to read", { timeout: 60_000 }, async () => {
  const options = { target: "linear", ir: true, emitWat: false, evaluateStart: true } as const;
  const built = await compile(SOURCE, options);
  expect(built.startedWhileCompiling).toBe(true);
  const module = binaryen.readBinary(built.binary);
  module.addMemoryExport("0", "memory");
  const { run, memory } = (await WebAssembly.instantiate(module.emitBinary() as BufferSource)).instance
    .exports as Exports & { memory: WebAssembly.Memory };
  module.dispose();
  const megabytes = () => memory.buffer.byteLength / 2 ** 20;
  const image = megabytes();
  expect(run!(200_000)).toBe(303_000);
  // To collect would read all objects of the image, and take room for copies. Memory ends at a multiple of 2 MB (#10797).
  expect(megabytes()).toBeLessThan(2 * image + 2);
  for (let i = 0; i < 30; i++) run!(200_000);
  expect(megabytes()).toBeLessThan(5 * image);
});
