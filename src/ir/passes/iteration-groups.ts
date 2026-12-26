// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8394, #8495) A loop that runs several iterations of a counted loop at once, in front of the old loop, which is left
 * for the rest. What the iterations share, one after the other or side by side, is the caller's business.
 */
import type { SlotFacts } from "../analysis/affine-index.js";
import type { CountedLoop } from "../analysis/counted-loop.js";
import { loopPassesFactsOf } from "../analysis/loop-passes.js";
import { slotSsaOf } from "../analysis/slot-ssa.js";
import { forEachInstr } from "../analysis/value-types.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import {
  asValueId,
  flatMapArray,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { renameDirectOperands } from "./inline-small.js";

const I32: IrType = { kind: "val", val: { kind: "i32" } };

/** Puts the loop that `groupOf` answers, if any, in front of each `for.loop`, outer loops first. */
export function groupIterations(
  fn: IrFunction,
  groupOf: (loop: IrInstrForLoop, facts: SlotFacts, fresh: () => IrValueId) => IrInstrForLoop | undefined,
): IrFunction {
  let hasLoop = false;
  forEachInstr(fn, ({ kind }) => {
    hasLoop ||= kind === "for.loop";
  });
  const ssa = hasLoop ? slotSsaOf(fn) : undefined;
  if (!ssa) return fn;
  const facts: SlotFacts = { defs: definitionsOf(fn), ssa, passes: loopPassesFactsOf(fn) };
  let valueCount = fn.valueCount;
  const fresh = (): IrValueId => asValueId(valueCount++);

  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const group = instr.kind === "for.loop" ? groupOf(instr, facts, fresh) : undefined;
      return group ? [group, instr] : mapNestedBuffers(instr, rewrite);
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, valueCount, blocks };
}

/** Copies instructions, whose results get new names. */
export class RenamedCopy {
  /** What each value of the old instructions is in the copy. What has one before it is copied needs no copy. */
  readonly values = new Map<IrValueId, IrValueId>();

  constructor(
    protected readonly fresh: () => IrValueId,
    private readonly ownSlot: ReadonlyMap<number, number> = new Map(),
  ) {}

  of(instr: IrInstr): IrInstr[] {
    if (instr.result !== null && this.values.has(instr.result)) return [];
    const nested = mapNestedBuffers(instr, (buffer) => buffer.flatMap((part) => this.of(part)));
    let next = renameDirectOperands(nested, this.values);
    if (next.kind === "slot.read" || next.kind === "slot.write")
      next = { ...next, slotIndex: this.ownSlot.get(next.slotIndex) ?? next.slotIndex };
    if (instr.result === null) return [next];
    const result = this.fresh();
    this.values.set(instr.result, result);
    return this.defined({ ...next, result }, result);
  }

  /** What computes `result` in the copy. */
  protected defined(instr: IrInstr, _result: IrValueId): IrInstr[] {
    return [instr];
  }
}

/** One iteration of a group, whose first one reads the counter as it is. */
export class IterationCopy extends RenamedCopy {
  readonly #offset: number;

  constructor(
    private readonly counter: CountedLoop,
    iteration: number,
    fresh: () => IrValueId,
    ownSlot?: ReadonlyMap<number, number>,
  ) {
    super(fresh, ownSlot);
    this.#offset = iteration * counter.step;
  }

  protected override defined(instr: IrInstr, result: IrValueId): IrInstr[] {
    if (instr.kind !== "slot.read" || instr.slotIndex !== this.counter.slot || this.#offset === 0) return [instr];
    const lhs = this.fresh();
    const rhs = this.fresh();
    const { site } = instr;
    return [
      { ...instr, result: lhs },
      { kind: "const", value: { kind: "i32", value: this.#offset }, result: rhs, resultType: I32, site },
      { kind: "binary", op: "i32.add", lhs, rhs, result, resultType: I32, site },
    ];
  }
}

/** The group goes on while its last iteration would, and steps the counter as that one does. */
export function groupLoop(
  loop: IrInstrForLoop,
  last: IterationCopy,
  body: () => IrInstr[],
  test: (instr: IrInstr) => IrInstr[] = (instr) => last.of(instr),
): IrInstrForLoop {
  const cond = loop.cond.flatMap(test);
  const condValue = last.values.get(loop.condValue)!;
  return {
    ...loop,
    loopLabel: undefined,
    cond,
    condValue,
    body: body(),
    update: loop.update.flatMap((instr) => last.of(instr)),
  };
}
