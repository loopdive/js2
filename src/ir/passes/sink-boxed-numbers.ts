// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  collectTerminatorUses,
  directUses,
  flatMapArray,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { forEachBodyInstruction } from "../core/node-questions.js";

type If = Extract<IrInstr, { kind: "if" | "if.stmt" }>;
type Side = "then" | "else";
/** An instruction list, by where it is. */
interface Place {
  readonly parent?: Place;
  readonly depth: number;
  /** The `if` that the list is an arm of, which runs at most once per run of the parent. */
  readonly arm?: { readonly of: If; readonly side: Side };
  /** The outermost place that arms alone lead up to. */
  readonly region?: Place;
}
interface Box {
  readonly instr: IrInstr;
  /** The uses that the walk has not found under `home`. */
  usesLeft: number;
  home?: Place;
  target?: Place;
}

const regionOf = (place: Place): Place => place.region ?? place;

/** The boxes of `fn` by their values, with the number of their uses. */
function numberBoxes(fn: IrFunction): Map<IrValueId, Box> {
  const boxes = new Map<IrValueId, Box>();
  forEachBodyInstruction(fn, (instr) => {
    if (instr.kind === "intrinsic" && instr.id === "js.number.box" && !instr.provider && instr.result !== null)
      boxes.set(instr.result, { instr, usesLeft: 0 });
  });
  if (boxes.size === 0) return boxes;
  const count = (value: IrValueId) => {
    const box = boxes.get(value);
    if (box) box.usesLeft++;
  };
  forEachBodyInstruction(fn, (instr) => directUses(instr).forEach(count));
  for (const block of fn.blocks) collectTerminatorUses(block).forEach(count);
  return boxes;
}

/** The deepest place that holds both, where one does. */
function common(a: Place | undefined, b: Place | undefined): Place | undefined {
  while (a !== b) {
    if (a && (!b || a.depth >= b.depth)) a = a.parent;
    else b = b!.parent;
  }
  return a;
}

/** Records the use of `box` at `place`: its target becomes the deepest place that holds all uses so far. */
function recordUse(box: Box, place: Place): void {
  const { home, target } = box;
  // A use in another block, or in one that stands before the box's, stays counted.
  if (!home || common(home, place) !== home) return;
  box.usesLeft--;
  let reached = place;
  while (regionOf(reached) !== regionOf(home)) reached = regionOf(reached).parent!;
  box.target = target ? common(target, reached) : reached;
}

/** Finds the home and the target of each box in `ops`, the list at `place`. */
function locate(ops: readonly IrInstr[], place: Place, boxes: ReadonlyMap<IrValueId, Box>): void {
  const use = (value: IrValueId, at: Place) => {
    const box = boxes.get(value);
    if (box) recordUse(box, at);
  };
  const below = { parent: place, depth: place.depth + 1 };
  for (const instr of ops) {
    if (instr.kind === "if" || instr.kind === "if.stmt") {
      use(instr.cond, place);
      for (const side of ["then", "else"] as const) {
        const arm = { ...below, arm: { of: instr, side }, region: regionOf(place) };
        locate(instr[side], arm, boxes);
        if (instr.kind === "if") use(instr[`${side}Value`], arm);
      }
      continue;
    }
    for (const value of directUses(instr)) use(value, place);
    forEachNestedBuffer(instr, (nested) => locate(nested, below, boxes));
    const box = instr.result === null ? undefined : boxes.get(instr.result);
    if (box) box.home = place;
  }
}

/** `target`, or the first place above it, up to `home`, that some run of `home` passes by without a throw. */
function sparing(target: Place | undefined, home: Place | undefined): Place | undefined {
  while (target !== home && target?.arm) {
    const { of, side } = target.arm;
    if (!of[side === "then" ? "else" : "then"].some(({ kind }) => kind === "throw")) break;
    target = target.parent;
  }
  return target;
}

/**
 * (#9044) Moves the box of a number into the arm of an `if` that has all its uses. An access `a[i]` takes `i` as a number
 * where `a` is an object with elements, and as a value only on its general path: the frequent path then makes no box.
 * A box reads nothing but its operand, so it can move, and no path makes more of them than before: one that both arms
 * use stays in front of them, and none enters a loop. An arm whose other side throws gets none: that saves nothing.
 */
export function sinkBoxedNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const boxes = numberBoxes(fn);
  if (boxes.size === 0) return fn;
  for (const { instrs } of fn.blocks) locate(instrs, { depth: 0 }, boxes);
  const leaving = new Set<IrInstr>();
  const arriving = new Map<If, Record<Side, IrInstr[]>>();
  for (const { instr, home, target: deepest, usesLeft } of boxes.values()) {
    const target = sparing(deepest, home);
    if (usesLeft > 0 || !target?.arm || target === home) continue;
    const { of, side } = target.arm;
    if (!arriving.has(of)) arriving.set(of, { then: [], else: [] });
    arriving.get(of)![side].push(instr);
    leaving.add(instr);
  }
  if (leaving.size === 0) return fn;
  const moveInside = (instr: IrInstr): IrInstr => {
    const inner = mapNestedBuffers(instr, move);
    const boxed = arriving.get(instr as If);
    if (!boxed) return inner;
    const { then, else: otherwise } = inner as If;
    return { ...(inner as If), then: [...boxed.then, ...then], else: [...boxed.else, ...otherwise] };
  };
  const move = (ops: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(ops, (instr) => (leaving.has(instr) ? [] : moveInside(instr)));
  return { ...fn, blocks: fn.blocks.map((block) => ({ ...block, instrs: move(block.instrs) })) };
}
