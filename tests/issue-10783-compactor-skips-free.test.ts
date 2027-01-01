// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10783: the compactor finds the objects in use by their bits, past many small ones that are not. */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import type { Exports } from "./helpers/neutral-programs.js";

/** Two of five nodes stay, between arrays of up to 90 numbers that do not. Answers -1 where a number of a node changed. */
const SOURCE = `type Node = { id: number; pad: number[]; next: Node | null };
export function run(n: number): number {
  let state = 1, list: Node | null = null, expected = 0;
  for (let id = 0; id < n; id++) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const size = (state >> 8) % 90;
    const pad: number[] = [];
    for (let i = 0; i < size; i++) pad.push(id + i);
    if ((state >> 16) % 5 < 2) { list = { id, pad, next: list }; expected += id + size; }
  }
  let sum = 0;
  for (let node: Node | null = list; node; node = node.next) {
    for (let i = 0; i < node.pad.length; i++) if (node.pad[i] !== node.id + i) return -1;
    sum += node.id + node.pad.length;
  }
  return sum === expected ? 1 : -2;
}`;

it("moves what is in use together", { timeout: 60_000 }, async () => {
  const { binary } = await compile(SOURCE, { target: "linear", ir: true, emitWat: false });
  const { run } = (await WebAssembly.instantiate(binary as BufferSource)).instance.exports as Exports;
  // The heap has grown past 256 MB, from where on it is compacted in place.
  expect(run!(2_000_000)).toBe(1);
});
