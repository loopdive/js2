// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10927: the compactor asks for an object's memory ahead of its turn. */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { moduleToLlvm } from "../src/native/module-to-llvm.js";
import { assemble } from "./native-helpers.js";
import type { Exports } from "./helpers/neutral-programs.js";

/**
 * Each node refers to two at random and to one list shared with its neighbour. Answers -1 where one changed. The garbage
 * between the nodes makes each of them move.
 */
const SOURCE = `type Node = { id: number; left: Node | null; right: Node | null; list: Node[] };
const next = (state: number) => (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
export function run(n: number): number {
  const nodes: Node[] = [];
  let junk: number[][] = [];
  for (let id = 0; id < n; id++) {
    nodes.push({ id, left: null, right: null, list: (id & 1) ? nodes[id - 1].list : [] });
    junk.push([id, id, id, id, id, id]);
    if (junk.length > 1000) junk = [];
  }
  const link = (check: boolean): number => {
    let state = 1;
    for (let id = 0; id < n; id++) {
      const node = nodes[id];
      const left = nodes[(state = next(state)) % n], right = nodes[(state = next(state)) % n];
      if (!check) { node.left = left; node.right = right; node.list.push(left); }
      else if (node.id !== id || node.left !== left || node.right !== right || node.list[id & 1] !== left) return -1;
    }
    return 1;
  };
  link(false);
  for (let i = 0; i < 6 * n; i++) { junk.push([i, i, i, i, i, i]); if (junk.length > 1000) junk = []; }
  return link(true);
}`;

it("keeps objects that refer to each other at random", { timeout: 120_000 }, async () => {
  const { binary } = await compile(SOURCE, { target: "linear", ir: true, emitWat: false });
  const { run } = (await WebAssembly.instantiate(binary as BufferSource)).instance.exports as Exports;
  // More than 256 MB in use, from where on the heap is compacted in place.
  expect(run!(2_500_000)).toBe(1);
});

it("is told to the processor in native programs, for a load whose value nobody uses", async () => {
  const binary = await assemble(`(module (memory (export "memory") 1)
    (func (export "_start") (drop (i32.load offset=64 (i32.const 8)))))`);
  expect(moduleToLlvm(binary)).toContain("call void @llvm.prefetch.p0(ptr ");
});
