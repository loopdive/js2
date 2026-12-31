// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9050, ADR-0023 decision B) A loop in two copies behind one test of the values that come in:
 *
 *     if (x and y hold Numbers) { copy of the loop, x and y as f64; x, y = their boxes } else { the loop as it was }
 *
 * `analysis/number-loops.ts` proves that the first copy never meets anything but Numbers in them. The test runs once,
 * before anything of the loop does, so a value of another kind takes the general copy from the start. A loop that is
 * known to begin with Numbers has the first copy alone.
 *
 * (#9074) A loop that only reads takes the elements of its arrays as Numbers too. It has one more copy in front, which
 * is left at the first element that is none, and the loop begins again as if that copy had never run. (#10125) The copy
 * writes to variables of its own, so its counter may be an i32 where the general loop's may not:
 *
 *     if (a is dense or typed) { copy, `a[i]` as f64; done = 1 }  if (done) { other variables = the copy's } else { the loop }
 *
 * (#9680) A loop that writes elements too cannot begin again. Its one copy runs where every array is a typed array.
 */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import { instructionsOf } from "../analysis/loop-constants.js";
import { CopyBudget, OwnSlots, sizeOf } from "../analysis/loop-copies.js";
import { outlives } from "../analysis/loop-slots.js";
import { numberLoopOf, writesElements, type NumberLoop, type NumberLoopFacts } from "../analysis/number-loops.js";
import { isIrLoop, slotSsaOf, type IrLoop } from "../analysis/slot-ssa.js";
import type { SteadySource } from "../analysis/steady-array-reads.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { forEachInstr, irValueTypes } from "../analysis/value-types.js";
import {
  flatMapArray,
  forEachInstrDeep,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { readSlot, statementIf, writeSlot } from "../core/statements.js";
import { irDynamic, type IrType } from "../core/types.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { i32Const } from "./dynamic-value-chains.js";
import { booleanOf, I32 } from "./dynamic-value-types.js";
import { EntryTests } from "./entry-tests.js";
import { CopyContext, NumberCopy, type HeldArray } from "./number-loop-copy.js";

export function guardNumberLoops(
  fn: IrFunction,
  allocations: AllocSiteRegistry,
  program: Pick<NumberLoopFacts, "holdsTypedArrays" | "isNumberFunction">,
): IrFunction {
  const ssa = holdsDynamicLoop(fn) ? slotSsaOf(fn) : undefined;
  if (!ssa) return fn;
  const slotReads = new Map<number, number>();
  forEachInstr(fn, (instr) => {
    if (instr.kind === "slot.read") slotReads.set(instr.slotIndex, (slotReads.get(instr.slotIndex) ?? 0) + 1);
  });
  const facts: NumberLoopFacts = {
    defs: definitionsOf(fn),
    types: irValueTypes(fn),
    ssa,
    slotReads,
    ...program,
  };
  const budget = new CopyBudget();
  const planner = (takesElements: boolean): PlanOf => {
    const plans = new Map<IrLoop, NumberLoop | undefined>();
    return (loop) => {
      if (!plans.has(loop))
        plans.set(loop, budget.allows(sizeOf(loop)) ? numberLoopOf(loop, facts, takesElements) : undefined);
      return plans.get(loop);
    };
  };
  const [withElements, withoutElements] = [planner(true), planner(false)];
  const copies = new LoopCopies(fn, facts, allocations);

  /** The loops of `buffer`, the outer one first, unless a loop in it has more to gain. */
  const rewrite = (buffer: readonly IrInstr[], planOf: PlanOf): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      // A handler would read the variables that the copy keeps to itself.
      if (instr.kind === "try") return instr;
      const plan = isIrLoop(instr) ? planOf(instr) : undefined;
      if (
        !plan ||
        loopsIn(instr).some((inner) => gainOf(planOf(inner)) > gainOf(plan)) ||
        !budget.take(sizeOf(plan.loop))
      )
        return mapNestedBuffers(instr, (nested) => rewrite(nested, planOf));
      if (!plan.arrays) return copies.guarded(plan, () => [plan.loop]);
      // Where an element is no Number, the variables may still be.
      const general = () => rewrite([plan.loop], withoutElements);
      return writesElements(plan) ? copies.guarded(plan, general) : copies.startingOver(plan, general);
    });
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs, withElements);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, valueCount: copies.valueCount, slots: copies.slots, blocks };
}

type PlanOf = (loop: IrLoop) => NumberLoop | undefined;
const gainOf = (plan: NumberLoop | undefined): number =>
  plan ? plan.slots.size + plan.values.size + (plan.arrays?.sources.size ?? 0) : 0;

function loopsIn(root: IrInstr): readonly IrLoop[] {
  const loops: IrLoop[] = [];
  forEachInstrDeep(root, (instr) => instr !== root && isIrLoop(instr) && loops.push(instr));
  return loops;
}

/** Whether a loop of `fn` may read a dynamic variable, or read or write a property. */
function holdsDynamicLoop(fn: IrFunction): boolean {
  let [loops, accesses] = [false, false];
  forEachInstr(fn, (instr) => {
    loops ||= isIrLoop(instr);
    accesses ||=
      instr.kind === "dyn.member_set" ||
      ((instr.kind === "slot.read" || instr.kind === "dyn.member_get") && instr.resultType?.kind === "dynamic");
  });
  return loops && accesses;
}

/** Puts copies of a function's loops behind their tests. */
class LoopCopies extends CopyContext {
  /** `plan`'s loop, on Numbers where its test holds, else `general`. */
  guarded(plan: NumberLoop, general: () => readonly IrInstr[]): readonly IrInstr[] {
    const tests = new NumberLoopTests(this, plan);
    const own = this.ownVariables(plan);
    const copy = new NumberCopy(this, plan, tests.arrays(), own).instrs();
    const onNumbers = [...own.taken(), ...copy, ...own.handedBack()];
    if (tests.isEmpty) {
      forEachInstrDeep(plan.loop, ({ alloc }) => alloc !== undefined && this.allocations.retire(alloc));
      return onNumbers;
    }
    const all = tests.all();
    return [...tests.instrs, statementIf(all, onNumbers, [...general()])];
  }

  /** `plan`'s loop on the elements of its arrays as Numbers, and where that is left on the way, `general` from the start. */
  startingOver(plan: NumberLoop, general: () => readonly IrInstr[]): IrInstr[] {
    const done = this.newSlot("loop#done", { kind: "i32" });
    const [no, yes, isDone] = [this.fresh(), this.fresh(), this.fresh()];
    const tests = new NumberLoopTests(this, plan);
    const held = tests.arrays();
    const all = tests.all();
    const own = this.ownVariables(plan);
    const attempt = new NumberCopy(this, plan, held, own).leavable([i32Const(1, yes), writeSlot(done, yes)]);
    return [
      i32Const(0, no),
      writeSlot(done, no),
      ...tests.instrs,
      ...own.taken(),
      statementIf(all, [attempt]),
      readSlot(done, isDone, I32),
      statementIf(isDone, own.handedBack(), general()),
    ];
  }

  /**
   * Variables for what the copy of `plan` writes beside its Numbers. The ones of the function keep what they hold for
   * the loop that starts over, and what that loop does to them says nothing about the copy. One that nothing reads behind
   * the loop, such as the counter of a loop in it, is not handed back: that would be one more use of it as an f64.
   */
  private ownVariables({ loop, slots }: NumberLoop): OwnSlots {
    const written = new Map<number, IrType>();
    forEachInstrDeep(loop, (instr) => {
      if (instr.kind === "slot.write" && !slots.has(instr.slotIndex))
        written.set(instr.slotIndex, this.facts.types.get(instr.value)!);
    });
    const inside = instructionsOf(loop);
    const own = new OwnSlots(this.slots, "copy", () => this.fresh(), loop);
    for (const [slot, type] of written) own.add(slot, type, outlives(slot, loop, inside, this.fn, this.facts.ssa));
    return own;
  }
}

/** The tests in front of a loop on Numbers. */
class NumberLoopTests extends EntryTests {
  /** Tests that whatever `plan` takes for a Number is one. */
  constructor(
    private readonly copies: LoopCopies,
    private readonly plan: NumberLoop,
  ) {
    super(() => copies.fresh());
    for (const [value, incoming] of plan.values) if (incoming === "unknown") this.number(value);
    for (const [slot, incoming] of plan.slots) {
      if (incoming !== "unknown") continue;
      const value = this.fresh();
      this.instrs.push(readSlot(slot, value, irDynamic()));
      this.number(value);
    }
  }

  /** Tests that the loop can hold each of its arrays. */
  arrays(): ReadonlyMap<IrValueId, HeldArray> {
    return new Map([...(this.plan.arrays?.sources ?? [])].map(([array, source]) => [array, this.array(source)]));
  }

  private array(source: SteadySource): HeldArray {
    const [value, length, none] = [typeof source === "number" ? source : this.fresh(), this.fresh(), this.fresh()];
    if (typeof source !== "number") this.instrs.push({ ...source, result: value });
    this.instrs.push(realmCall(this.copies.contractsOf(this.plan).length, [value], length), i32Const(0, none));
    this.instrs.push(booleanOf("i32.ge_s", length, none, this.answer()));
    return { value, length };
  }
}
