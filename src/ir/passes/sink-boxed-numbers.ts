// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { isNumberBox } from "../analysis/number-homes.js";
import {
  collectTerminatorUses,
  directUses,
  entryUses,
  flatMapArray,
  forEachNestedBuffer,
  mapNestedBuffers,
  regionResults,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { forEachBodyInstruction } from "../core/node-questions.js";

type Code = readonly IrInstr[];
/** The instructions that run each of their lists at most once: the arms of an `if`, the clauses of a `switch`, a block. */
const RUNS_ARMS: ReadonlySet<IrInstr["kind"]> = new Set(["if", "if.stmt", "switch", "labeled.block"]);
/** An instruction list, by where it is. */
interface Place {
  readonly parent?: Place;
  readonly depth: number;
  /** The place of the list among those of an instruction that runs each at most once per run of the parent. */
  readonly arm?: { readonly of: IrInstr; readonly index: number; readonly others: readonly Code[] };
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
    if (isNumberBox(instr)) boxes.set(instr.result!, { instr, usesLeft: 0 });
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

/** Whether a run can enter none of the lists: no clause of the `switch` matches. */
const canPassBy = (instr: IrInstr): boolean => instr.kind === "switch" && !instr.tests.includes(null);

/** Finds the home and the target of each box in `ops`, the list at `place`. */
function locate(ops: Code, place: Place, boxes: ReadonlyMap<IrValueId, Box>): void {
  const use = (value: IrValueId, at: Place) => {
    const box = boxes.get(value);
    if (box) recordUse(box, at);
  };
  const below = { parent: place, depth: place.depth + 1 };
  for (const instr of ops) {
    for (const value of entryUses(instr)) use(value, place);
    const results = regionResults(instr);
    if (RUNS_ARMS.has(instr.kind)) {
      const lists: Code[] = [];
      forEachNestedBuffer(instr, (list) => lists.push(list));
      const paths = canPassBy(instr) ? [...lists, []] : lists;
      lists.forEach((list, index) => {
        const others = paths.filter((_, other) => other !== index);
        const arm = { ...below, arm: { of: instr, index, others }, region: regionOf(place) };
        locate(list, arm, boxes);
        // What an arm answers is used at its end.
        if (index in results) use(results[index]!, arm);
      });
    } else {
      forEachNestedBuffer(instr, (list) => locate(list, below, boxes));
      for (const value of results) use(value, below);
    }
    const box = instr.result === null ? undefined : boxes.get(instr.result);
    if (box) box.home = place;
  }
}

/** `target`, or the first place above it, up to `home`, that some run of `home` passes by without a throw. */
function sparing(target: Place | undefined, home: Place | undefined): Place | undefined {
  while (target !== home && target?.arm?.others.every((other) => other.some(({ kind }) => kind === "throw")))
    target = target.parent;
  return target;
}

/**
 * (#9044) Moves the box of a number into the arm of an `if`, or the clause of a `switch`, that has all its uses. An
 * access `a[i]` takes `i` as a number where `a` is an object with elements, and as a value only on its general path: the
 * frequent path then makes no box. A box reads nothing but its operand, so it can move, and no path makes more of them
 * than before: one that both arms use stays in front of them, and none enters a loop. An arm whose other sides throw gets
 * none: that saves nothing.
 */
export function sinkBoxedNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const boxes = numberBoxes(fn);
  if (boxes.size === 0) return fn;
  for (const { instrs } of fn.blocks) locate(instrs, { depth: 0 }, boxes);
  const leaving = new Set<IrInstr>();
  const arriving = new Map<IrInstr, IrInstr[][]>();
  for (const { instr, home, target: deepest, usesLeft } of boxes.values()) {
    const target = sparing(deepest, home);
    if (usesLeft > 0 || !target?.arm || target === home) continue;
    const { of, index } = target.arm;
    if (!arriving.has(of)) arriving.set(of, []);
    (arriving.get(of)![index] ??= []).push(instr);
    leaving.add(instr);
  }
  if (leaving.size === 0) return fn;
  const moveInside = (instr: IrInstr): IrInstr => {
    const boxed = arriving.get(instr);
    let index = 0;
    return mapNestedBuffers(instr, (list) => {
      const first = boxed?.[index++];
      return first ? [...first, ...move(list)] : move(list);
    });
  };
  const move = (ops: Code): Code => flatMapArray(ops, (instr) => (leaving.has(instr) ? [] : moveInside(instr)));
  return { ...fn, blocks: fn.blocks.map((block) => ({ ...block, instrs: move(block.instrs) })) };
}
