// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8394, #8495) A loop that runs several iterations of a counted loop at once, in front of the old loop, which is left
 * for the rest. What the iterations share, one after the other or side by side, is the caller's business.
 */
import type { SlotFacts } from "../analysis/affine-index.js";
import type { CountedLoop } from "../analysis/counted-loop.js";
import { loopPassesFactsOf } from "../analysis/loop-passes.js";
import { slotSsaOf } from "../analysis/slot-ssa.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import {
  asValueId,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrType,
  type IrValueId,
} from "../nodes.js";
import { insertInFront } from "../packed/edits.js";
import { operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { RenamedCopy } from "./renamed-copy.js";

const I32: IrType = { kind: "val", val: { kind: "i32" } };
const FOR_LOOP = operation("for.loop");

/**
 * Puts a loop over groups in front of each `for.loop` for which `planOf` answers a plan, and which stands in no other
 * such loop. All plans are made before `groupOf` builds the first group. `fresh` answers a value that nothing has yet.
 */
export function groupIterations<Plan>(
  fn: IrFunction,
  planOf: (loop: IrInstrForLoop, facts: SlotFacts) => Plan | undefined,
  groupOf: (loop: IrInstrForLoop, plan: Plan, fresh: () => IrValueId, packed: PackedFunction) => IrInstrForLoop,
): IrFunction {
  const plans = plansFor(fn, planOf);
  if (plans.size === 0) return fn;
  return onPacked(fn, (packed) => {
    const fresh = (): IrValueId => asValueId(packed.newValue());
    const groups = new Map<IrInstr, readonly IrInstr[]>();
    for (const [loop, plan] of plans) groups.set(loop, [groupOf(loop, plan, fresh, packed)]);
    insertInFront(packed, groups);
    return true;
  });
}

/** What `planOf` answers, by loop. Outer loops are asked first, and what is inside of a loop with a plan is not. */
function plansFor<Plan>(
  fn: IrFunction,
  planOf: (loop: IrInstrForLoop, facts: SlotFacts) => Plan | undefined,
): ReadonlyMap<IrInstrForLoop, Plan> {
  const plans = new Map<IrInstrForLoop, Plan>();
  const packed = readingOf(fn);
  if (!packed.inOrder().some((instr) => packed.operationOf(instr) === FOR_LOOP)) return plans;
  const ssa = slotSsaOf(fn);
  if (!ssa) return plans;
  const facts: SlotFacts = { defs: definitionsOf(fn), ssa, passes: loopPassesFactsOf(fn) };

  const visit = (first: number): void => {
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      const source = packed.sources[instr]!;
      const plan = source.kind === "for.loop" ? planOf(source, facts) : undefined;
      if (plan === undefined) packed.forEachBuffer(instr, visit);
      else plans.set(source as IrInstrForLoop, plan);
    }
  };
  for (let block = 0; block < packed.blockCount; block++) visit(packed.blockFirst[block]!);
  return plans;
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
