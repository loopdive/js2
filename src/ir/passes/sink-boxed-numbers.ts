// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  collectTerminatorUses,
  directUses,
  forEachInstrDeep,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";

type Ops = readonly IrInstr[];
/** An instruction list and the one that holds it. */
interface Place {
  readonly ops: Ops;
  readonly parent?: Place;
  /** An arm of an `if`, which runs at most once per run of the parent. */
  readonly isArm: boolean;
}
interface Box {
  readonly instr: IrInstr;
  /** The uses that the walk has not found under `home`. */
  usesLeft: number;
  home?: Place;
  target?: Place;
}

/** The boxes of `fn` by their values, with the number of their uses. */
function numberBoxes(fn: IrFunction): Map<IrValueId, Box> {
  const boxes = new Map<IrValueId, Box>();
  const visitAll = (visit: (instr: IrInstr) => void) => {
    for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, visit);
  };
  visitAll((instr) => {
    if (instr.kind === "intrinsic" && instr.id === "js.number.box" && !instr.provider && instr.result !== null)
      boxes.set(instr.result, { instr, usesLeft: 0 });
  });
  if (boxes.size === 0) return boxes;
  const count = (value: IrValueId) => {
    const box = boxes.get(value);
    if (box) box.usesLeft++;
  };
  visitAll((instr) => directUses(instr).forEach(count));
  for (const block of fn.blocks) collectTerminatorUses(block).forEach(count);
  return boxes;
}

/** The places from `place` up to `home`, without those in and below what is no arm; undefined outside `home`. */
function armsUpTo(home: Place, place: Place): Place[] | undefined {
  let way: Place[] = [];
  for (let at: Place | undefined = place; at; at = at.parent) {
    if (at === home) return [...way, home];
    way = at.isArm ? [...way, at] : [];
  }
  return undefined;
}

/** Records the use of `box` at `place`: its target becomes the deepest place that holds all uses so far. */
function recordUse(box: Box, place: Place): void {
  // A use in another block, or in one that stands before the box's, stays counted.
  const way = box.home && armsUpTo(box.home, place);
  if (!way) return;
  box.usesLeft--;
  const known = box.target && new Set(armsUpTo(box.home!, box.target));
  box.target = known ? way.find((at) => known.has(at)) : way[0];
}

/** Finds the home and the target of each box. */
function locate(place: Place, boxes: ReadonlyMap<IrValueId, Box>): void {
  const use = (value: IrValueId, at: Place) => {
    const box = boxes.get(value);
    if (box) recordUse(box, at);
  };
  const visitNested = (ops: Ops, isArm: boolean, value?: IrValueId) => {
    const nested = { ops, parent: place, isArm };
    locate(nested, boxes);
    if (value !== undefined) use(value, nested);
  };
  for (const instr of place.ops) {
    if (instr.kind === "if" || instr.kind === "if.stmt") {
      use(instr.cond, place);
      visitNested(instr.then, true, instr.kind === "if" ? instr.thenValue : undefined);
      visitNested(instr.else, true, instr.kind === "if" ? instr.elseValue : undefined);
      continue;
    }
    for (const value of directUses(instr)) use(value, place);
    forEachNestedBuffer(instr, (ops) => visitNested(ops, false));
    const box = instr.result === null ? undefined : boxes.get(instr.result);
    if (box) box.home = place;
  }
}

/**
 * (#9044) Moves the box of a number into the arm of an `if` that has all its uses. An access `a[i]` takes `i` as a number
 * where `a` is an object with elements, and as a value only on its general path: the frequent path then makes no box.
 * A box reads nothing but its operand, so it can move, and no path makes more of them than before: one that both arms
 * use stays in front of them, and none enters a loop.
 */
export function sinkBoxedNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const boxes = numberBoxes(fn);
  if (boxes.size === 0) return fn;
  for (const { instrs } of fn.blocks) locate({ ops: instrs, isArm: false }, boxes);
  const leaving = new Set<IrInstr>();
  const arriving = new Map<Ops, IrInstr[]>();
  for (const { instr, home, target, usesLeft } of boxes.values()) {
    // An empty list has no identity of its own.
    if (usesLeft > 0 || !target?.ops.length || target === home) continue;
    leaving.add(instr);
    arriving.set(target.ops, [...(arriving.get(target.ops) ?? []), instr]);
  }
  if (leaving.size === 0) return fn;
  const move = (ops: Ops): Ops => {
    const kept = ops.flatMap((instr) => (leaving.has(instr) ? [] : [mapNestedBuffers(instr, move)]));
    return [...(arriving.get(ops) ?? []), ...kept];
  };
  return { ...fn, blocks: fn.blocks.map((block) => ({ ...block, instrs: move(block.instrs) })) };
}
