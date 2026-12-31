// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9050, ADR-0023 decision B) Which loops keep only Numbers in their dynamic variables, once those that come in are
 * Numbers:
 *
 *     let x = o.x, y = o.y;                       // of unknown kind
 *     for (…) { const q = x * k - y; y = x + 0.1; x = q > 2 ? q - 3 : q; }
 *
 * The analysis assumes that every variable the loop calculates with is a Number, and gives up each one the loop then
 * stores another value in. What is left is a claim about the loop's entry alone: a test of the values that come in
 * decides it for the whole run of the loop. `program/guarded-number-loops.ts` builds the test and the copy behind it.
 */
import {
  directUses,
  forEachInstrDeep,
  type IrBinop,
  type IrInstr,
  type IrInstrCall,
  type IrValueId,
} from "../core/nodes.js";
import { labelOf } from "../core/labels.js";
import type { IrType } from "../core/types.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { stateSlotsOf } from "./effects.js";
import { lacksUnseen } from "./lacking-elements.js";
import { convertedToNumber, convertsOneOf, dynamicOperationOf, isOnNumbers } from "./dynamic-operations.js";
import { runsUnseen, steadyArraysOf, type SteadyArrays } from "./steady-array-reads.js";
import { unguarded, type IrLoop, type SlotDef, type SlotSsa, type SlotValue } from "./slot-ssa.js";
import { isF64, numberInBox } from "./value-types.js";

/** What a function says about its values and slots. */
export interface NumberLoopFacts {
  readonly defs: ReadonlyMap<IrValueId, IrInstr>;
  readonly types: ReadonlyMap<IrValueId, IrType>;
  readonly ssa: SlotSsa;
  /** How often the function reads each slot. */
  readonly slotReads: ReadonlyMap<number, number>;
  /** Whether the program holds typed arrays. */
  readonly holdsTypedArrays: boolean;
  readonly isNumberFunction: AnswersNumber;
}

/** Of a function called with `count` Numbers: it answers a Number, and no one can tell that it ran. */
export type AnswersNumber = (unit: IrUnitId, count: number) => boolean;

/** What comes into the loop: `unread` is a value that no pass reads, because each one stores its own first. */
export type Incoming = "number" | "unknown" | "unread";

export interface NumberLoop {
  readonly loop: IrLoop;
  readonly slots: ReadonlyMap<number, Incoming>;
  /** The dynamic values of the code in front that the loop takes as Numbers. */
  readonly values: ReadonlyMap<IrValueId, Exclude<Incoming, "unread">>;
  /** Of a value the loop defines or takes: it is a Number. */
  readonly isNumber: (value: IrValueId) => boolean;
  /** The calls that answer one in its box. */
  readonly calls: ReadonlySet<IrInstr>;
  /** The Numbers that some instruction of the loop needs as a dynamic value. */
  readonly boxed: ReadonlySet<IrValueId>;
  /** The arrays whose elements are taken as Numbers. If it writes none, it may be left and begun again at any point. */
  readonly arrays?: SteadyArrays;
}

/** Whether `loop` writes to its arrays. Its copy then takes typed arrays alone, and is never left on the way. */
export const writesElements = ({ arrays }: Pick<NumberLoop, "arrays">): boolean =>
  arrays !== undefined && arrays.writes.size > 0;

/**
 * The variables and values that `loop` calculates with as Numbers, or `undefined` where a copy on them saves nothing.
 * With `takesElements`, the elements of its arrays count too if they can.
 */
export function numberLoopOf(loop: IrLoop, facts: NumberLoopFacts, takesElements: boolean): NumberLoop | undefined {
  const body = new LoopBody(loop, facts);
  if (body.jumpsPastEnd()) return undefined;
  const arrays = takesElements ? steadyArraysOf(body.instrs, facts) : undefined;
  const canTake = arrays && (facts.holdsTypedArrays || !writesElements({ arrays }));
  return (canTake && numbersIn(body, arrays)) || numbersIn(body);
}

function numbersIn(body: LoopBody, arrays?: SteadyArrays): NumberLoop | undefined {
  const taken: Taken = { slots: body.incomingSlots(), values: body.incomingValues(), arrays };
  const numbers = settle(body, taken);
  if (arrays && !runsOnArrays(body, taken, numbers, arrays)) return undefined;
  const { boxed, saved } = boxesOf(body, taken, numbers);
  // A Number that was in its box all along is put in one in each pass.
  const added = [...boxed].filter((value) => !taken.values.has(value) && !body.isBoxedNumber(value)).length;
  const storesNumbers = body.instrs.some((instr) => instr.kind === "slot.write" && taken.slots.has(instr.slotIndex));
  if (!(storesNumbers || arrays) || saved <= added) return undefined;
  return {
    loop: body.loop,
    arrays,
    slots: taken.slots,
    values: new Map([...taken.values].map((value) => [value, body.isBoxedNumber(value) ? "number" : "unknown"])),
    isNumber: (value) => numbers.has(value),
    calls: new Set(body.instrs.filter((instr) => numbers.has(instr.result!) && body.isCallOnNumbers(instr, numbers))),
    boxed,
  };
}

/** What the loop is assumed to hold Numbers in. */
interface Taken {
  readonly slots: Map<number, Incoming>;
  readonly values: Set<IrValueId>;
  readonly arrays?: SteadyArrays;
}

class LoopBody {
  /** The loop and all in it, an instruction after its operands (an `if` or a loop comes before its buffers). */
  readonly instrs: readonly IrInstr[];
  private readonly inside: ReadonlySet<IrInstr>;

  constructor(
    readonly loop: IrLoop,
    private readonly facts: NumberLoopFacts,
  ) {
    const instrs: IrInstr[] = [];
    forEachInstrDeep(loop, (instr) => instrs.push(instr));
    this.instrs = instrs;
    this.inside = new Set(instrs);
  }

  isDynamic(value: IrValueId): boolean {
    return this.facts.types.get(value)?.kind === "dynamic";
  }

  isBoxedNumber(value: IrValueId): boolean {
    return numberInBox(value, this.facts.types, this.facts.defs) !== undefined;
  }

  isCallOnNumbers(instr: IrInstr, numbers: ReadonlySet<IrValueId>): instr is IrInstrCall {
    if (instr.kind !== "call" || instr.target.binding.kind !== "unit") return false;
    const isNumber = (value: IrValueId): boolean => numbers.has(value) || isF64(this.facts.types.get(value));
    return instr.args.every(isNumber) && this.facts.isNumberFunction(instr.target.binding.unitId, instr.args.length);
  }

  calculates(instr: IrInstr, numbers: ReadonlySet<IrValueId>): boolean {
    return isOnNumbers(dynamicOperationOf(instr), numbers) || this.isCallOnNumbers(instr, numbers);
  }

  /** A box of a string, a Boolean or `null`. */
  private isOtherBox(value: IrValueId): boolean {
    return this.facts.defs.get(value)?.kind === "box" && !this.isBoxedNumber(value);
  }

  /** A jump to a label outside passes the code behind the loop, which stores the variables back. */
  jumpsPastEnd(): boolean {
    const labels = new Set(this.instrs.filter(({ kind }) => kind !== "br.label").map(labelOf));
    return this.instrs.some((instr) => instr.kind === "br.label" && !labels.has(instr.label));
  }

  /** The dynamic values of the code in front that may be Numbers. */
  incomingValues(): Set<IrValueId> {
    const isOutside = (value: IrValueId): boolean => {
      const def = this.facts.defs.get(value);
      return !def || !this.inside.has(def);
    };
    const uses = this.instrs.flatMap(directUses);
    return new Set(uses.filter((value) => this.isDynamic(value) && isOutside(value) && !this.isOtherBox(value)));
  }

  /** The dynamic variables that may come in as Numbers. */
  incomingSlots(): Map<number, Incoming> {
    const reads = new Map<number, IrValueId[]>();
    for (const instr of this.instrs) {
      if (instr.kind !== "slot.read") continue;
      const ofSlot = reads.get(instr.slotIndex);
      if (ofSlot) ofSlot.push(instr.result!);
      else reads.set(instr.slotIndex, [instr.result!]);
    }
    const owned = new Set(this.instrs.flatMap(stateSlotsOf));
    const slots = new Map<number, Incoming>();
    for (const [slot, ofSlot] of reads) {
      if (owned.has(slot) || !ofSlot.every((read) => this.isDynamic(read))) continue;
      const incoming = this.incomingOf(slot, ofSlot);
      if (incoming) slots.set(slot, incoming);
    }
    return slots;
  }

  /** What `slot` holds at the loop's entry, as far as `reads` see it. `undefined`: no Number, or not worth a guess. */
  private incomingOf(slot: number, reads: readonly IrValueId[]): Incoming | undefined {
    const sources = this.entriesOf(reads);
    // The code behind the loop would read what the copy did not keep.
    if (sources.length === 0) return this.facts.slotReads.get(slot) === reads.length ? "unread" : undefined;
    if (sources.every(({ kind }) => kind === "entry")) return undefined;
    if (sources.every((def) => def.kind === "write" && this.isBoxedNumber(def.write.value))) return "number";
    return sources.some((def) => def.kind === "write" && this.isOtherBox(def.write.value)) ? undefined : "unknown";
  }

  /**
   * The definitions of the variable in front of the loop that `reads` may see. A write in the loop is one of them if it
   * comes back through a loop around this one: the general copy may have made it.
   */
  private entriesOf(reads: readonly IrValueId[]): readonly SlotValue[] {
    const entries = new Set<SlotValue>();
    const [seenInPass, seenInFront] = [new Set<SlotValue>(), new Set<SlotValue>()];
    const visit = (def: SlotDef, inPass: boolean): void => {
      const value = unguarded(def);
      const seen = inPass ? seenInPass : seenInFront;
      if (seen.has(value) || (inPass && value.kind === "write" && this.inside.has(value.write))) return;
      seen.add(value);
      if (value.kind !== "merge") entries.add(value);
      // The first input of a loop's merge is what comes in.
      else value.inputs.forEach((input, at) => visit(input, inPass && !(value.loop === this.loop && at === 0)));
    };
    for (const read of reads) visit(this.facts.ssa.reaching.get(read) ?? { kind: "unknown" }, true);
    return [...entries];
  }
}

/** Gives up in `taken` what the loop does not keep on Numbers, or never calculates with. Answers its Numbers. */
function settle(body: LoopBody, taken: Taken): ReadonlySet<IrValueId> {
  const { slots, values } = taken;
  for (;;) {
    const numbers = numbersOf(body, taken);
    const size = slots.size + values.size;
    for (const instr of body.instrs)
      if (instr.kind === "slot.write" && !numbers.has(instr.value)) slots.delete(instr.slotIndex);
    const wanted = calculatedWith(body, taken, numbers);
    for (const slot of slots.keys()) if (!wanted.slots.has(slot)) slots.delete(slot);
    for (const value of values) if (!wanted.values.has(value)) values.delete(value);
    if (size === slots.size + values.size) return numbers;
  }
}

/** The values that are Numbers if everything in `taken` holds Numbers. */
function numbersOf(body: LoopBody, { slots, values, arrays }: Taken): ReadonlySet<IrValueId> {
  const numbers = new Set(values);
  // An `if` comes before its arms, so what it answers is known one round later.
  for (let size = -1; size !== numbers.size; ) {
    size = numbers.size;
    for (const instr of body.instrs) {
      if (instr.result === null || !body.isDynamic(instr.result)) continue;
      const isNumber =
        body.isBoxedNumber(instr.result) ||
        (instr.kind === "slot.read" && slots.has(instr.slotIndex)) ||
        arrays?.reads.has(instr.result) ||
        (instr.kind === "if" && numbers.has(instr.thenValue) && numbers.has(instr.elseValue)) ||
        body.calculates(instr, numbers);
      if (isNumber) numbers.add(instr.result);
    }
  }
  return numbers;
}

/**
 * Whether the loop calculates with each element it reads, and does nothing that anyone could see but write Numbers to
 * elements. If it does, no one may tell an element that a typed array lacks from a NaN.
 */
function runsOnArrays(body: LoopBody, taken: Taken, numbers: ReadonlySet<IrValueId>, arrays: SteadyArrays): boolean {
  const { reads, writes } = arrays;
  if (writesElements({ arrays }) && !lacksUnseen(body.instrs, arrays, taken.slots, numbers)) return false;
  const wanted = calculatedWith(body, taken, numbers).values;
  return body.instrs.every(
    (instr) =>
      (reads.has(instr.result!) && wanted.has(instr.result!)) ||
      (writes.has(instr) && numbers.has(writes.get(instr)!.value)) ||
      convertsOneOf(numbers, instr) ||
      body.calculates(instr, numbers) ||
      runsUnseen(instr),
  );
}

/** The slots and values that a Number is calculated from. `s + ""` alone says nothing about `s`. */
function calculatedWith(body: LoopBody, taken: Taken, numbers: ReadonlySet<IrValueId>) {
  const values = new Set<IrValueId>();
  const slots = new Set<number>();
  // What is a Number without a guess.
  const known = new Set<IrValueId>();
  for (const instr of body.instrs)
    if (instr.kind === "slot.read" && taken.slots.get(instr.slotIndex) === "number") known.add(instr.result!);
  // Every operator but these makes Numbers of what it takes, or tells them from text at the first element.
  const saysNothing = (number: IrBinop): boolean => number === "f64.add" || number === "f64.eq" || number === "f64.ne";
  // From the uses back to what they use.
  const instrs = [...body.instrs].reverse();
  for (let size = -1; size !== values.size + slots.size; ) {
    size = values.size + slots.size;
    for (const instr of instrs) {
      const isWanted = instr.result !== null && values.has(instr.result);
      const written = taken.arrays?.writes.get(instr);
      const converted = convertedToNumber(instr);
      if (converted !== undefined) values.add(converted);
      else if (written) values.add(written.value);
      else if (instr.kind === "slot.read" && isWanted) slots.add(instr.slotIndex);
      else if (instr.kind === "slot.write" && slots.has(instr.slotIndex)) values.add(instr.value);
      else if (instr.kind === "if" && isWanted) values.add(instr.thenValue).add(instr.elseValue);
      else if (body.isCallOnNumbers(instr, numbers) && (isWanted || !body.isDynamic(instr.result!)))
        instr.args.forEach((argument) => values.add(argument));
      const operation = dynamicOperationOf(instr);
      if (!operation || !isOnNumbers(operation, numbers)) continue;
      const isCounted = (operand: IrValueId): boolean =>
        values.has(operand) ||
        known.has(operand) ||
        body.isBoxedNumber(operand) ||
        (!saysNothing(operation.number) && taken.arrays?.reads.has(operand) === true);
      if (isWanted || operation.operands.some(isCounted)) operation.operands.forEach((operand) => values.add(operand));
    }
  }
  return { values, slots };
}

/** The Numbers that some instruction needs in a box, and how many tests and boxes the others save. */
function boxesOf(body: LoopBody, { slots, arrays }: Taken, numbers: ReadonlySet<IrValueId>) {
  const boxed = new Set<IrValueId>();
  let saved = 0;
  for (const instr of body.instrs) {
    const takesNumbers =
      convertedToNumber(instr) !== undefined ||
      instr.kind === "dyn.truthy" ||
      (instr.kind === "slot.write" && slots.has(instr.slotIndex)) ||
      (instr.kind === "if" && numbers.has(instr.result!)) ||
      arrays?.reads.has(instr.result!) ||
      arrays?.writes.has(instr) ||
      isOnNumbers(dynamicOperationOf(instr), numbers);
    // A function on Numbers takes them in their boxes, but need not test them.
    const isCall = body.isCallOnNumbers(instr, numbers);
    const storesUnboxed = instr.kind === "slot.write" || arrays?.writes.has(instr);
    for (const use of directUses(instr)) {
      if (!numbers.has(use)) continue;
      if (!takesNumbers) boxed.add(use);
      if (isCall || (takesNumbers && (!body.isBoxedNumber(use) || storesUnboxed))) saved++;
    }
  }
  return { boxed, saved };
}
