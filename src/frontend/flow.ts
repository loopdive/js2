// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Blocks and jumps as nested loops, conditions and labeled blocks, after Norman Ramsey, "Beyond Relooper" (ICFP 2022):
 * a block that several ways lead to stands behind a labeled block, which those ways leave.
 */
import type { IrFunctionBuilder } from "../ir/builder.js";
import type { IrLabelId, IrValueId } from "../ir/core/nodes.js";
import { I32 } from "./machine-code.js";

/** What `writeFlow` has to know of a function. */
export interface Flow {
  /** Where control goes from `block`; none: it ends there. */
  successors(block: number): readonly number[];
  /** Write the code of `block` with its end. `go(target)` writes the way to a successor. */
  write(block: number, go: (target: number) => void): void;
}

interface Shape {
  /** The place of each block among those that control gets to; every way but a jump back leads to a later one. */
  readonly position: ReadonlyMap<number, number>;
  /** A jump back leads there. */
  readonly heads: ReadonlySet<number>;
  /** More than one way forward leads there. */
  readonly joins: ReadonlySet<number>;
  /** The joins right below each block in the dominator tree, the last one in the order first. */
  readonly joinsBelow: ReadonlyMap<number, readonly number[]>;
}

/** Write all blocks that control gets to from block 0. */
export function writeFlow(builder: IrFunctionBuilder, flow: Flow): void {
  const shape = shapeOf(flow);
  if (shape) writeNested(builder, flow, shape);
  else writeDispatched(builder, flow);
}

/** One loop that goes to the next block by its number, for a function with a loop that has several entrances. */
function writeDispatched(builder: IrFunctionBuilder, flow: Flow): void {
  const blocks = reversePostorder(flow);
  const next = builder.declareSlot("next block", { kind: "i32" });
  const goTo = (block: number): void =>
    builder.emitSlotWrite(next, builder.emitConst({ kind: "i32", value: block }, I32));
  goTo(0);
  writeEndlessLoop(builder, (loop) => {
    const bodies = blocks.map((block) =>
      builder.collectBodyInstrs(() =>
        flow.write(block, (target) => {
          goTo(target);
          builder.emitBrLabel(loop, "continue");
        }),
      ),
    );
    builder.emitSwitch({
      disc: builder.emitSlotRead(next),
      discSlot: builder.declareSlot("switch", { kind: "i32" }),
      tests: blocks,
      bodies,
      breakLabel: builder.freshLoopLabel(),
    });
  });
}

function writeEndlessLoop(builder: IrFunctionBuilder, write: (loop: IrLabelId) => void): void {
  const loopLabel = builder.freshLoopLabel();
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    condValue = builder.emitConst({ kind: "i32", value: 1 }, I32);
  });
  builder.emitWhileLoop({ cond, condValue, body: builder.collectBodyInstrs(() => write(loopLabel)), loopLabel });
}

function writeNested(builder: IrFunctionBuilder, flow: Flow, { position, heads, joins, joinsBelow }: Shape): void {
  const at = (block: number): number => position.get(block)!;
  const exits = new Map<number, IrLabelId>();
  const loops = new Map<number, IrLabelId>();

  /** The block with what it dominates. This goes on from join to join, so that a long function is no deep one. */
  const writeTree = (first: number | undefined): void => {
    for (let next = first; next !== undefined; ) next = heads.has(next) ? writeLoop(next) : writeUpToJoin(next);
  };

  const writeLoop = (head: number): undefined => {
    writeEndlessLoop(builder, (loop) => {
      loops.set(head, loop);
      writeTree(writeUpToJoin(head));
    });
    loops.delete(head);
  };

  /** Answers the last of the joins that `block` leads to, which comes next. */
  const writeUpToJoin = (block: number, behind = joinsBelow.get(block) ?? []): number | undefined => {
    const [last, ...others] = behind;
    if (last === undefined) {
      flow.write(block, (target) => go(block, target));
      return undefined;
    }
    const label = builder.freshLoopLabel();
    exits.set(last, label);
    const body = builder.collectBodyInstrs(() => writeTree(writeUpToJoin(block, others)));
    builder.emitLabeledBlock({ label, body });
    exits.delete(last);
    return last;
  };

  const go = (from: number, target: number): void => {
    if (at(target) <= at(from)) builder.emitBrLabel(loops.get(target)!, "continue");
    else if (joins.has(target)) builder.emitBrLabel(exits.get(target)!, "break");
    else writeTree(target);
  };

  writeTree(0);
}

/** Undefined for a function with a loop that has several entrances. */
function shapeOf(flow: Flow): Shape | undefined {
  const order = reversePostorder(flow);
  const position = new Map(order.map((block, index) => [block, index]));
  const at = (block: number): number => position.get(block)!;
  const { heads, joins } = meetings(flow, order, at);
  const dominator = immediateDominators(flow, order, at);
  if (!isReducible(flow, order, at, dominator)) return undefined;
  const joinsBelow = new Map<number, number[]>();
  for (const block of [...order].reverse())
    if (block !== 0 && joins.has(block)) {
      const above = dominator.get(block)!;
      const known = joinsBelow.get(above);
      if (known) known.push(block);
      else joinsBelow.set(above, [block]);
    }
  return { position, heads, joins, joinsBelow };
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
function isReducible(
  flow: Flow,
  order: readonly number[],
  at: (block: number) => number,
  dominator: ReadonlyMap<number, number>,
): boolean {
  for (const block of order)
    for (const target of flow.successors(block)) {
      if (at(target) > at(block)) continue;
      let above = block;
      while (at(above) > at(target)) above = dominator.get(above)!;
      if (above !== target) return false;
    }
  return true;
}
