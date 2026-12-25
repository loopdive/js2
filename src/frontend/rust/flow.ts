// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Blocks and jumps as nested loops, conditions and labeled blocks, after Norman Ramsey, "Beyond Relooper" (ICFP 2022):
 * a block that several ways lead to stands behind a labeled block, which those ways leave.
 */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { IrLabelId } from "../../ir/core/nodes.js";
import { irTypeOf } from "../addressed-module.js";

/** What `writeFlow` has to know of a function. */
export interface Flow {
  /** Where control goes from `block`; none: it ends there. */
  successors(block: number): readonly number[];
  /** Write the code of `block` with its end. `go(target)` writes the way to a successor. */
  write(block: number, go: (target: number) => void): void;
}

export class IrreducibleFlowError extends Error {}

/** Write all blocks that control gets to from block 0. */
export function writeFlow(builder: IrFunctionBuilder, flow: Flow): void {
  const order = reversePostorder(flow);
  const position = new Map(order.map((block, index) => [block, index]));
  const at = (block: number): number => position.get(block)!;
  const { heads, joins } = meetings(flow, order, at);
  const dominator = immediateDominators(flow, order, at);
  checkReducible(flow, order, at, dominator);
  /** The joins right below each block in the dominator tree, the last one in the order first. */
  const joinsBelow = new Map<number, number[]>();
  for (const block of [...order].reverse())
    if (block !== 0 && joins.has(block)) {
      const above = dominator.get(block)!;
      joinsBelow.set(above, [...(joinsBelow.get(above) ?? []), block]);
    }

  const exits = new Map<number, IrLabelId>();
  const loops = new Map<number, IrLabelId>();

  const writeTree = (block: number): void => {
    const inside = () => writeBehind(block, joinsBelow.get(block) ?? []);
    if (!heads.has(block)) {
      inside();
      return;
    }
    const loopLabel = builder.freshLoopLabel();
    loops.set(block, loopLabel);
    let condValue!: ReturnType<IrFunctionBuilder["emitConst"]>;
    const cond = builder.collectBodyInstrs(() => {
      condValue = builder.emitConst({ kind: "i32", value: 1 }, irTypeOf("i32"));
    });
    builder.emitWhileLoop({ cond, condValue, body: builder.collectBodyInstrs(inside), loopLabel });
    loops.delete(block);
  };

  /** `block`, with the joins it leads to behind it. */
  const writeBehind = (block: number, behind: readonly number[]): void => {
    const [last, ...others] = behind;
    if (last === undefined) {
      flow.write(block, (target) => go(block, target));
      return;
    }
    const label = builder.freshLoopLabel();
    exits.set(last, label);
    builder.emitLabeledBlock({ label, body: builder.collectBodyInstrs(() => writeBehind(block, others)) });
    exits.delete(last);
    writeTree(last);
  };

  const go = (from: number, target: number): void => {
    if (at(target) <= at(from)) builder.emitBrLabel(loops.get(target)!, "continue");
    else if (joins.has(target)) builder.emitBrLabel(exits.get(target)!, "break");
    else writeTree(target);
  };

  writeTree(0);
}

function reversePostorder(flow: Flow): number[] {
  const seen = new Set([0]);
  const order: number[] = [];
  const open: { block: number; next: number[] }[] = [{ block: 0, next: [...flow.successors(0)] }];
  while (open.length) {
    const { block, next } = open.at(-1)!;
    const target = next.pop();
    if (target === undefined) {
      order.push(block);
      open.pop();
    } else if (!seen.has(target)) {
      seen.add(target);
      open.push({ block: target, next: [...flow.successors(target)] });
    }
  }
  return order.reverse();
}

/** `heads`: a jump back leads there. `joins`: more than one way forward leads there. */
function meetings(flow: Flow, order: readonly number[], at: (block: number) => number) {
  const heads = new Set<number>();
  const joins = new Set<number>();
  const reached = new Set<number>();
  for (const block of order)
    for (const target of flow.successors(block))
      if (at(target) <= at(block)) heads.add(target);
      else if (reached.has(target)) joins.add(target);
      else reached.add(target);
  return { heads, joins };
}

/** After Cooper, Harvey and Kennedy, "A Simple, Fast Dominance Algorithm". */
function immediateDominators(flow: Flow, order: readonly number[], at: (block: number) => number): Map<number, number> {
  const dominator = new Map([[0, 0]]);
  const meet = (a: number, b: number): number => {
    let [left, right] = [a, b];
    while (left !== right)
      if (at(left) > at(right)) left = dominator.get(left)!;
      else right = dominator.get(right)!;
    return left;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const block of order)
      for (const target of flow.successors(block)) {
        if (target === 0) continue;
        const old = dominator.get(target);
        const found = old === undefined ? block : meet(old, block);
        if (found === old) continue;
        dominator.set(target, found);
        changed = true;
      }
  }
  return dominator;
}

/** Every jump back has to lead to a block that all ways to the jump pass. */
function checkReducible(
  flow: Flow,
  order: readonly number[],
  at: (block: number) => number,
  dominator: ReadonlyMap<number, number>,
): void {
  for (const block of order)
    for (const target of flow.successors(block)) {
      if (at(target) > at(block)) continue;
      let above = block;
      while (at(above) > at(target)) above = dominator.get(above)!;
      if (above !== target) throw new IrreducibleFlowError(`a loop with two entrances, blocks ${target} and ${block}`);
    }
}
