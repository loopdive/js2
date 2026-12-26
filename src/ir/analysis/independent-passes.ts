// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) Whether the passes of a loop may run in any order, or at the same time, in a program that addresses its memory
 * itself, or has its numbers in vectors and buffers. The code answers a part: no pass reads a variable that another one
 * wrote, and every address or index is a sum of products of the counters and of values that the loop does not change.
 * The rest depends on numbers and is a question for the entry of the loop: `regions` says which places a pass touches.
 *
 * Nothing here names what runs the passes. Threads, a GPU and wide instructions ask the same question.
 */
import {
  directUses,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrValueId,
} from "../core/nodes.js";
import { asVal, type IrType } from "../core/types.js";
import { isLoop, suspendsFunction } from "../core/node-questions.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { formsOf, integerIn, isConversion, type SlotFacts } from "./affine-index.js";
import { ownEffectsOf } from "./effects.js";
import { usesOf, type FunctionUses } from "./function-uses.js";
import { MAX_CHECKED_BOUND } from "./counter-bounds.js";
import { leastFixpoint } from "./least-fixpoint.js";
import { touchesMemory } from "./memory-kinds.js";
import { addOffset, constantIn, type ProductSum } from "./product-sums.js";
import { isWrittenInPass, slotSsaOf } from "./slot-ssa.js";
import {
  type ArrayAccess,
  isArrayAccess,
  type LoopForms,
  loopForms,
  type Region,
  regionsOf,
  touchesArrays,
} from "./touched-regions.js";
import { definitionsOf } from "./value-ranges.js";
import { irValueTypes } from "./value-types.js";

/** `for (value = first; value < end; value += step)`, where only the head changes `value`. */
export interface PassCounter {
  readonly value: IrValueId;
  readonly first: ProductSum;
  readonly end: ProductSum;
  /** Positive. */
  readonly step: number;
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
  /** The indexes are what `regions` says where each of these is below 2^31. */
  readonly magnitudes: readonly ProductSum[];
  readonly work: readonly Work[];
  /** What the loop reads from in front of it. */
  readonly values: readonly IrValueId[];
  readonly slots: readonly number[];
}

/** Of a counter with its end. Neither is negative, so that the sign bit means the same in all of them. */
const COMPARISONS: ReadonlySet<string> = new Set(["i32.lt_s", "i32.le_s", "i32.lt_u", "i32.le_u", "f64.lt", "f64.le"]);
const COUNTING: ReadonlySet<string> = new Set(["i32.add", "f64.add"]);
/** How many passes a loop counts as that nobody can tell them of. */
const UNCOUNTED_PASSES = 8;
/** What a call counts as, whose body is out of sight here. */
const CALL_INSTRUCTIONS = 40;

/** Which functions only compute an answer from their arguments. `functions` are all of the program. */
export function computingFunctions(functions: readonly IrFunction[]): (unitId: IrUnitId) => boolean {
  const program = new Map(functions.map((fn) => [fn.unitId, fn]));
  const doesMore = leastFixpoint((unitId: IrUnitId): boolean => {
    const fn = program.get(unitId);
    if (!fn || suspendsFunction(fn)) return true;
    let found = false;
    for (const root of fn.blocks.flatMap(({ instrs }) => instrs)) {
      forEachInstrDeep(root, (instr) => {
        if (instr.kind === "call") found ||= isUnknown(instr.target.binding, doesMore);
        else found ||= instr.kind !== "early.return" && hasEffects(instr);
      });
    }
    return found;
  });
  return (unitId) => !doesMore(unitId);
}

type Binding = Extract<IrInstr, { kind: "call" }>["target"]["binding"];
const isUnknown = (binding: Binding, doesMore: (unitId: IrUnitId) => boolean): boolean =>
  binding.kind !== "unit" || doesMore(binding.unitId);

/** Whether it does anything besides computing a value, or writing a slot. */
function hasEffects(instr: IrInstr): boolean {
  if (instr.kind === "loop.param") return false;
  const { reads, writes, control, throws, creates, allSlots } = ownEffectsOf(instr);
  return control || throws || creates || allSlots || touchesMemory(reads) || touchesMemory(writes);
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
  const types = irValueTypes(fn);
  return (loop) => new LoopQuestion(loop, facts, uses, types, computes).answer();
}

/** The length of a vector stays as it is where the loop stores nothing but elements. */
const mayRun = (instr: IrInstr): boolean => isArrayAccess(instr) || instr.kind === "vec.len" || !hasEffects(instr);

class LoopQuestion {
  /** Everything in the loop, and itself. */
  private readonly instrs = new Set<IrInstr>();
  private readonly results = new Set<IrValueId>();
  private readonly written = new Set<number>();
  private readonly counters = new Map<IrValueId, PassCounter>();
  private readonly inner: PassCounter[] = [];
  private readonly forms: LoopForms;

  constructor(
    private readonly loop: IrInstrForLoop,
    private readonly facts: SlotFacts,
    private readonly uses: FunctionUses,
    private readonly types: ReadonlyMap<IrValueId, IrType>,
    private readonly computes: (unitId: IrUnitId) => boolean,
  ) {
    forEachInstrDeep(loop, (instr) => {
      this.instrs.add(instr);
      if (instr.result !== null) this.results.add(instr.result);
      if (instr.kind === "slot.write") this.written.add(instr.slotIndex);
    });
    const isKnown = (value: IrValueId): boolean => !this.results.has(value) || this.counters.has(value);
    this.forms = loopForms((sums) => formsOf(facts, sums, (value) => (isKnown(value) ? value : undefined)));
  }

  answer(): IndependentPasses | undefined {
    if (this.loop.params?.length !== 1 || !this.isClosed()) return undefined;
    const counter = this.addCounter(this.loop);
    if (!counter || headOf(this.loop).some(touchesArrays)) return undefined;
    const accesses: ArrayAccess[] = [];
    const work: Work[] = [];
    if (!this.visit(this.loop.body, [counter], accesses, work)) return undefined;
    const regions = regionsOf(accesses, {
      forms: this.forms,
      types: this.types,
      counter: counter.value,
      isCounter: (value) => this.counters.has(value),
      isInside: (value) => this.results.has(value),
    });
    return (
      regions && {
        counter,
        inner: this.inner,
        regions,
        work,
        magnitudes: this.forms.magnitudes,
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
          : mayRun(instr) || this.staysInside(instr);
      if (!isAllowed || (instr.kind === "slot.read" && !this.isOwnOrFixed(instr.slotIndex, instr.result!)))
        return false;
    }
    for (const slot of this.written)
      if (this.uses.slots.get(slot)?.reads.some((read) => !this.results.has(read))) return false;
    return [...this.results].every((value) => this.isUsedInside(value, this.instrs));
  }

  /** Whether it leaves a loop inside, or starts the next pass of one. */
  private staysInside(instr: IrInstr): boolean {
    if (instr.kind !== "br.label") return false;
    return [...this.instrs].some((other) => {
      return other !== this.loop && isLoop(other) && "loopLabel" in other && other.loopLabel === instr.label;
    });
  }

  /** The read sees what its own pass wrote, or a slot that the loop never writes. */
  private isOwnOrFixed(slot: number, read: IrValueId): boolean {
    return !this.written.has(slot) || isWrittenInPass(this.facts.ssa.reaching.get(read)!, this.loop);
  }

  private isUsedInside(value: IrValueId, instrs: ReadonlySet<IrInstr>): boolean {
    return !this.uses.passedOn.has(value) && (this.uses.users.get(value) ?? []).every((user) => instrs.has(user));
  }

  /** The counter that the condition of `loop` compares, if its end does not change while `loop` runs. */
  private addCounter(loop: IrInstrForLoop): PassCounter | undefined {
    const { defs } = this.facts;
    const compare = defs.get(loop.condValue);
    if (compare?.kind !== "binary" || !COMPARISONS.has(compare.op)) return undefined;
    const converted = defs.get(compare.lhs);
    const value = converted?.kind === "unary" && converted.op === "f64.convert_i32_s" ? converted.rand : compare.lhs;
    const position = loop.params?.findIndex(({ result }) => result === value) ?? -1;
    const next = position < 0 ? undefined : defs.get(loop.nexts![position]!);
    if (next?.kind !== "binary" || !COUNTING.has(next.op) || next.lhs !== value) return undefined;
    const by = defs.get(next.rhs);
    const step = (by?.kind === "const" && integerIn(by.value, true)) || 0;
    if (step <= 0 || step > MAX_CHECKED_BOUND || this.mayBeNegativeZero(loop.inits![position]!)) return undefined;
    // The bound has no form where it changes in this loop: the counter is not known yet.
    const formOf = (number: IrValueId): ProductSum | undefined =>
      asVal(this.types.get(number)!)?.kind === "f64" ? this.forms.integer(number) : this.forms.word(number);
    const first = formOf(loop.inits![position]!);
    const bound = formOf(compare.rhs);
    if (!first || !bound) return undefined;
    const end = compare.op.includes(".le") ? addOffset(bound, 1) : bound;
    const counter = { value, first, end, step };
    this.counters.set(value, counter);
    return counter;
  }

  /**
   * Whether a number that has a form may be -0, which the i32 is not that takes its place. What the form does not look
   * into has no sign, by the check in front of the loop.
   */
  private mayBeNegativeZero(number: IrValueId): boolean {
    const def = this.lookInto(number);
    if (def?.kind === "const") return def.value.kind === "f64" && Object.is(def.value.value, -0);
    if (def?.kind !== "binary") return false;
    if (def.op === "f64.add") return this.mayBeNegativeZero(def.lhs) && this.mayBeNegativeZero(def.rhs);
    if (def.op === "f64.sub") return this.mayBeNegativeZero(def.lhs);
    return def.op === "f64.mul" && !(this.hasNoSign(def.lhs) && this.hasNoSign(def.rhs));
  }

  private hasNoSign(number: IrValueId): boolean {
    const def = this.lookInto(number);
    if (def?.kind === "const") return (integerIn(def.value, true) ?? -1) >= 0 && !this.mayBeNegativeZero(number);
    if (def?.kind === "unary" && isConversion(def)) return this.hasNoSign(def.rand);
    return def?.kind !== "binary" || (!def.op.endsWith(".sub") && this.hasNoSign(def.lhs) && this.hasNoSign(def.rhs));
  }

  /** What computes the number, also behind a slot that has kept it. */
  private lookInto(number: IrValueId): IrInstr | undefined {
    const def = this.facts.defs.get(number);
    const seen = def?.kind === "slot.read" ? this.facts.ssa.reaching.get(number) : undefined;
    return seen?.kind === "write" ? this.lookInto(seen.write.value) : def;
  }

  /** Collects the accesses and the work of `buffer`; answers whether each access is one of a known pass. */
  private visit(
    buffer: readonly IrInstr[],
    within: readonly PassCounter[],
    accesses: ArrayAccess[],
    work: Work[],
  ): boolean {
    let instructions = 0;
    let isKnown = true;
    const visitAll = (instrs: readonly IrInstr[]): void => {
      for (const instr of instrs) {
        instructions += instr.kind === "call" ? CALL_INSTRUCTIONS : 1;
        if (isArrayAccess(instr)) accesses.push(instr);
        else if (instr.kind === "for.loop") isKnown &&= this.visitLoop(instr, within, accesses, work);
        else if (instr.kind === "while.loop") isKnown &&= this.visitUncounted(instr, within, work);
        else if (instr.kind === "if" || instr.kind === "if.stmt") [instr.then, instr.else].forEach(visitAll);
      }
    };
    visitAll(buffer);
    work.push({ instructions, within });
    return isKnown;
  }

  private visitLoop(
    loop: IrInstrForLoop,
    within: readonly PassCounter[],
    accesses: ArrayAccess[],
    work: Work[],
  ): boolean {
    const counter = this.addCounter(loop);
    if (!counter) return this.visitUncounted(loop, within, work);
    const own = new Set<IrInstr>();
    forEachInstrDeep(loop, (instr) => own.add(instr));
    if (headOf(loop).some(touchesArrays) || !this.isUsedInside(counter.value, own)) return false;
    this.inner.push(counter);
    return this.visit(loop.body, [...within, counter], accesses, work);
  }

  /** A loop that nobody can tell the passes of may compute, but its addresses are not known. */
  private visitUncounted(loop: IrInstr, within: readonly PassCounter[], work: Work[]): boolean {
    let instructions = 0;
    forEachInstrDeep(loop, () => instructions++);
    work.push({ instructions: instructions * UNCOUNTED_PASSES, within });
    return !touchesArrays(loop);
  }

  private readFromOutside(): Pick<IndependentPasses, "values" | "slots"> {
    const values = new Set<IrValueId>();
    const slots = new Set<number>();
    for (const instr of this.instrs) {
      for (const value of directUses(instr)) if (!this.results.has(value)) values.add(value);
      if (instr.kind === "slot.read" && !this.written.has(instr.slotIndex)) slots.add(instr.slotIndex);
    }
    return { values: [...values], slots: [...slots] };
  }
}

/** How many instructions all passes run at most, if the numbers are known when compiling. */
export function instructionsIn({ work }: IndependentPasses): number | undefined {
  let total = 0;
  for (const { instructions, within } of work) {
    let product = instructions;
    for (const { first, end, step } of within) {
      const [from, to] = [constantIn(first), constantIn(end)];
      if (from === undefined || to === undefined) return undefined;
      product *= Math.max(0, Math.ceil((to - from) / step));
    }
    total += product;
  }
  return total;
}

/** Behind the loop, and where its condition and its update run, a counter is greater than in a pass. */
const headOf = ({ cond, update }: IrInstrForLoop): readonly IrInstr[] => [...cond, ...update];

/** Whether a loop runs in `loop`. */
export const hasInnerLoop = (loop: IrInstrForLoop): boolean => {
  let found = false;
  for (const root of loop.body) forEachInstrDeep(root, (instr) => (found ||= isLoop(instr)));
  return found;
};
