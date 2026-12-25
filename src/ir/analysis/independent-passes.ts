// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) Whether the passes of a loop may run in any order, or at the same time, in a program that addresses its memory
 * itself. The code answers a part: no pass reads a variable that another one wrote, and every address is a sum of
 * products of the counters and of values that the loop does not change. The rest depends on numbers and is a question
 * for the entry of the loop: `regions` says which bytes a pass touches.
 *
 * Nothing here names what runs the passes. Threads, a GPU and wide instructions ask the same question.
 */
import { MEMORY_ACCESSES } from "../core/memory-access.js";
import {
  directUses,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrMemoryLoad,
  type IrInstrMemoryStore,
  type IrValueId,
} from "../core/nodes.js";
import { isLoop, suspendsFunction } from "../core/node-questions.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { formsOf, type SlotFacts } from "./affine-index.js";
import { ownEffectsOf } from "./effects.js";
import { usesOf, type FunctionUses } from "./function-uses.js";
import { leastFixpoint } from "./least-fixpoint.js";
import { touchesMemory } from "./memory-kinds.js";
import {
  addScaledSum,
  constantSum,
  keyOf,
  PRODUCT_SUMS,
  type ProductSum,
  splitBy,
} from "./product-sums.js";
import { isWrittenInPass, slotSsaOf } from "./slot-ssa.js";
import { definitionsOf } from "./value-ranges.js";

/** `for (value = first; value < end; value += step)`, where only the head changes `value`. */
export interface PassCounter {
  readonly value: IrValueId;
  readonly first: ProductSum;
  readonly end: ProductSum;
  /** Positive. */
  readonly step: number;
}

/** `size` bytes from `slope · counter + start` on. The counters of inner loops are in `start`. */
interface TouchedBytes {
  readonly start: ProductSum;
  readonly size: number;
}

/** Accesses that move by the same distance from pass to pass, and are likely to be in one array. */
export interface Region {
  readonly slope: ProductSum;
  readonly touched: readonly TouchedBytes[];
  readonly isWritten: boolean;
}

/** `instructions` that run in each pass of all the counters in `within`. */
interface Work {
  readonly instructions: number;
  readonly within: readonly PassCounter[];
}

export interface IndependentPasses {
  readonly counter: PassCounter;
  /** Those of the loops inside, an outer one before the ones in it. */
  readonly inner: readonly PassCounter[];
  /** The passes are independent where no region that is written overlaps itself in two passes, or another region. */
  readonly regions: readonly Region[];
  readonly work: readonly Work[];
  /** What the loop reads from in front of it. */
  readonly values: readonly IrValueId[];
  readonly slots: readonly number[];
}

/** Of a counter with its end. Neither is negative, so that the sign bit means the same in all of them. */
const COMPARISONS: ReadonlySet<string> = new Set([
  "i32.lt_s",
  "i32.le_s",
  "i32.lt_u",
  "i32.le_u",
]);
/** Each pair of regions is compared at run time. */
const MAX_REGIONS = 8;
/** What a call counts as, whose body is out of sight here. */
const CALL_INSTRUCTIONS = 40;

/** Which functions only compute an answer from their arguments. `functions` are all of the program. */
export function computingFunctions(
  functions: readonly IrFunction[],
): (unitId: IrUnitId) => boolean {
  const program = new Map(functions.map((fn) => [fn.unitId, fn]));
  const doesMore = leastFixpoint((unitId: IrUnitId): boolean => {
    const fn = program.get(unitId);
    if (!fn || suspendsFunction(fn)) return true;
    let found = false;
    for (const root of fn.blocks.flatMap(({ instrs }) => instrs)) {
      forEachInstrDeep(root, (instr) => {
        if (instr.kind === "call")
          found ||= isUnknown(instr.target.binding, doesMore);
        else found ||= instr.kind !== "early.return" && hasEffects(instr);
      });
    }
    return found;
  });
  return (unitId) => !doesMore(unitId);
}

type Binding = Extract<IrInstr, { kind: "call" }>["target"]["binding"];
const isUnknown = (
  binding: Binding,
  doesMore: (unitId: IrUnitId) => boolean,
): boolean => binding.kind !== "unit" || doesMore(binding.unitId);

/** Whether it does anything besides computing a value, or writing a slot. */
function hasEffects(instr: IrInstr): boolean {
  if (instr.kind === "loop.param") return false;
  const { reads, writes, control, throws, creates, allSlots } =
    ownEffectsOf(instr);
  return (
    control ||
    throws ||
    creates ||
    allSlots ||
    touchesMemory(reads) ||
    touchesMemory(writes)
  );
}

/** Answers for the loops of one function; undefined where the function has no facts to ask. */
export function independentPassesIn(
  fn: IrFunction,
  computes: (unitId: IrUnitId) => boolean,
): ((loop: IrInstrForLoop) => IndependentPasses | undefined) | undefined {
  const ssa = slotSsaOf(fn);
  if (!ssa) return undefined;
  const facts: SlotFacts = { defs: definitionsOf(fn), ssa };
  const uses = usesOf(fn);
  return (loop) => new LoopQuestion(loop, facts, uses, computes).answer();
}

type Access = IrInstrMemoryLoad | IrInstrMemoryStore;
const isAccess = (instr: IrInstr): instr is Access =>
  instr.kind === "memory.load" || instr.kind === "memory.store";

class LoopQuestion {
  /** Everything in the loop, and itself. */
  private readonly instrs = new Set<IrInstr>();
  private readonly results = new Set<IrValueId>();
  private readonly written = new Set<number>();
  private readonly counters = new Map<IrValueId, PassCounter>();
  private readonly inner: PassCounter[] = [];
  private readonly formOf: (value: IrValueId) => ProductSum | undefined;

  constructor(
    private readonly loop: IrInstrForLoop,
    private readonly facts: SlotFacts,
    private readonly uses: FunctionUses,
    private readonly computes: (unitId: IrUnitId) => boolean,
  ) {
    forEachInstrDeep(loop, (instr) => {
      this.instrs.add(instr);
      if (instr.result !== null) this.results.add(instr.result);
      if (instr.kind === "slot.write") this.written.add(instr.slotIndex);
    });
    this.formOf = formsOf(facts, PRODUCT_SUMS, (value) =>
      this.results.has(value) && !this.counters.has(value) ? undefined : value,
    );
  }

  answer(): IndependentPasses | undefined {
    if (this.loop.params?.length !== 1 || !this.isClosed()) return undefined;
    const counter = this.addCounter(this.loop);
    if (!counter) return undefined;
    const accesses: Access[] = [];
    const work: Work[] = [];
    if (!this.visit(this.loop.body, [counter], accesses, work))
      return undefined;
    const regions = this.regionsOf(accesses, counter);
    return (
      regions && {
        counter,
        inner: this.inner,
        regions,
        work,
        ...this.readFromOutside(),
      }
    );
  }

  /** Nothing in the loop does more than its passes may, and nothing behind it sees what they computed. */
  private isClosed(): boolean {
    for (const instr of this.instrs) {
      const isAllowed =
        instr.kind === "call"
          ? !isUnknown(instr.target.binding, (unitId) => !this.computes(unitId))
          : isAccess(instr) || !hasEffects(instr);
      if (
        !isAllowed ||
        (instr.kind === "slot.read" &&
          !this.isOwnOrFixed(instr.slotIndex, instr.result!))
      )
        return false;
    }
    for (const slot of this.written)
      if (
        this.uses.slots.get(slot)?.reads.some((read) => !this.results.has(read))
      )
        return false;
    return [...this.results].every((value) =>
      this.isUsedInside(value, this.instrs),
    );
  }

  /** The read sees what its own pass wrote, or a slot that the loop never writes. */
  private isOwnOrFixed(slot: number, read: IrValueId): boolean {
    return (
      !this.written.has(slot) ||
      isWrittenInPass(this.facts.ssa.reaching.get(read)!, this.loop)
    );
  }

  private isUsedInside(
    value: IrValueId,
    instrs: ReadonlySet<IrInstr>,
  ): boolean {
    return (
      !this.uses.passedOn.has(value) &&
      (this.uses.users.get(value) ?? []).every((user) => instrs.has(user))
    );
  }

  /** The counter that the condition of `loop` compares, if its end does not change while `loop` runs. */
  private addCounter(loop: IrInstrForLoop): PassCounter | undefined {
    const { defs } = this.facts;
    const compare = defs.get(loop.condValue);
    if (compare?.kind !== "binary" || !COMPARISONS.has(compare.op))
      return undefined;
    const position =
      loop.params?.findIndex(({ result }) => result === compare.lhs) ?? -1;
    const next = position < 0 ? undefined : defs.get(loop.nexts![position]!);
    if (
      next?.kind !== "binary" ||
      next.op !== "i32.add" ||
      next.lhs !== compare.lhs
    )
      return undefined;
    const by = defs.get(next.rhs);
    const step =
      by?.kind === "const" && by.value.kind === "i32" ? by.value.value : 0;
    // The bound has no form where it changes in this loop: the counter is not known yet.
    const first = this.formOf(loop.inits![position]!);
    const bound = this.formOf(compare.rhs);
    if (step <= 0 || !first || !bound) return undefined;
    const end = compare.op.startsWith("i32.le")
      ? addScaledSum(bound, constantSum(1), 1)
      : bound;
    const counter = { value: compare.lhs, first, end, step };
    this.counters.set(counter.value, counter);
    return counter;
  }

  /** Collects the accesses and the work of `buffer`; answers whether each access is one of a known pass. */
  private visit(
    buffer: readonly IrInstr[],
    within: readonly PassCounter[],
    accesses: Access[],
    work: Work[],
  ): boolean {
    let instructions = 0;
    let isKnown = true;
    const visitAll = (instrs: readonly IrInstr[]): void => {
      for (const instr of instrs) {
        instructions += instr.kind === "call" ? CALL_INSTRUCTIONS : 1;
        if (isAccess(instr)) accesses.push(instr);
        else if (instr.kind === "for.loop")
          isKnown &&= this.visitLoop(instr, within, accesses, work);
        else if (instr.kind === "while.loop")
          isKnown &&= this.visitUncounted(instr);
        else if (instr.kind === "if" || instr.kind === "if.stmt")
          [instr.then, instr.else].forEach(visitAll);
      }
    };
    visitAll(buffer);
    work.push({ instructions, within });
    return isKnown;
  }

  private visitLoop(
    loop: IrInstrForLoop,
    within: readonly PassCounter[],
    accesses: Access[],
    work: Work[],
  ): boolean {
    // Behind the loop, and where its condition and its update run, a counter is greater than in a pass.
    const head = [...loop.cond, ...loop.update];
    const counter = this.addCounter(loop);
    if (!counter) return this.visitUncounted(loop);
    const own = new Set<IrInstr>();
    forEachInstrDeep(loop, (instr) => own.add(instr));
    if (
      head.some(touchesProgramMemory) ||
      !this.isUsedInside(counter.value, own)
    )
      return false;
    this.inner.push(counter);
    return this.visit(loop.body, [...within, counter], accesses, work);
  }

  /** A loop that nobody can tell the passes of may compute, but its addresses are not known. */
  private visitUncounted(loop: IrInstr): boolean {
    return !touchesProgramMemory(loop);
  }

  private regionsOf(
    accesses: readonly Access[],
    counter: PassCounter,
  ): readonly Region[] | undefined {
    const regions = new Map<
      string,
      {
        slope: ProductSum;
        touched: Map<string, TouchedBytes>;
        isWritten: boolean;
      }
    >();
    for (const access of accesses) {
      const address = this.formOf(access.address);
      const split = address && splitBy(address, counter.value);
      if (!split || !this.isSteady(split.slope)) return undefined;
      const { slope } = split;
      const start = addScaledSum(split.rest, constantSum(access.offset), 1);
      const isWritten = access.kind === "memory.store";
      // Two passes write to one place.
      if (isWritten && slope.size === 0) return undefined;
      const key = `${keyOf(slope)} ${this.arrayIn(start)}`;
      const region = regions.get(key) ?? {
        slope,
        touched: new Map(),
        isWritten: false,
      };
      regions.set(key, region);
      region.isWritten ||= isWritten;
      const size = 1 << MEMORY_ACCESSES[access.access].align;
      region.touched.set(`${size} ${keyOf(start)}`, { start, size });
    }
    if (regions.size > MAX_REGIONS) return undefined;
    return [...regions.values()].map((region) => ({
      ...region,
      touched: [...region.touched.values()],
    }));
  }

  /** The same in every pass of every loop, and never negative where the values are not. */
  private isSteady(sum: ProductSum): boolean {
    return [...sum.values()].every(
      ({ factor, values }) =>
        factor > 0 && !values.some((value) => this.counters.has(value)),
    );
  }

  /** The values that are added as they are, as a pointer is. */
  private arrayIn(start: ProductSum): string {
    const single = [...start.values()].filter(
      ({ factor, values }) => factor === 1 && values.length === 1,
    );
    return single
      .flatMap(({ values }) =>
        values.filter((value) => !this.counters.has(value)),
      )
      .join();
  }

  private readFromOutside(): Pick<IndependentPasses, "values" | "slots"> {
    const values = new Set<IrValueId>();
    const slots = new Set<number>();
    for (const instr of this.instrs) {
      for (const value of directUses(instr))
        if (!this.results.has(value)) values.add(value);
      if (instr.kind === "slot.read" && !this.written.has(instr.slotIndex))
        slots.add(instr.slotIndex);
    }
    return { values: [...values], slots: [...slots] };
  }
}

function touchesProgramMemory(instr: IrInstr): boolean {
  let touches = false;
  forEachInstrDeep(instr, (nested) => (touches ||= isAccess(nested)));
  return touches;
}

/** Whether a loop runs in `loop`. */
export const hasInnerLoop = (loop: IrInstrForLoop): boolean => {
  let found = false;
  for (const root of loop.body)
    forEachInstrDeep(root, (instr) => (found ||= isLoop(instr)));
  return found;
};
