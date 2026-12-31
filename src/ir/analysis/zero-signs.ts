// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which numbers of a program may be `-0` or `0` without anyone telling the difference (#9277).
 *
 * `(h * 31 + x) % M` is `-0` for some dividends below zero, and no integer has that value. Most programs only add to it,
 * compare it or take its bits, and all of these treat both zeros alike. The analysis starts at the users that tell them
 * apart, such as a division by the number or a function outside the program, and goes back from each to where its number
 * comes from: an operand, a variable, a global, a number buffer, an argument or a result.
 */
import { FMOD_EARLY_MAGNITUDE_FN, FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import { calledIntrinsic, suspendsFunction } from "../core/node-questions.js";
import { directUses, forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { byOperator, Held, Kind, Op } from "../packed/codes.js";
import { definitionsIn, type Definitions } from "../packed/definitions.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf, usersIn } from "../packed/reading.js";
import type { Users } from "../packed/users.js";
import { stateUpdates, terminatorUses } from "./async-plan-graph.js";
import { signedRemainderOf } from "./integer-divisions.js";
import { extremeRelationOf, numberChoiceOf } from "./number-choices.js";
import {
  parameterPlace,
  placeReadBy,
  placesReturnedTo,
  placesWrittenBy,
  type KnownFunctions,
  type PlaceKey,
} from "./number-places.js";

/** Their result is a zero of the same or of the other sign where the operand is a zero, as `-x` is. */
const PASSES_ZERO: ReadonlySet<number> = new Set([
  Op["f64.neg"],
  Op["f64.sqrt"],
  Op["f64.floor"],
  Op["f64.ceil"],
  Op["f64.trunc"],
]);
/** Their result is `-0` for no operands. */
const IS_NEVER_NEGATIVE_ZERO = byOperator(
  (operator) => operator.startsWith("js.") || operator.startsWith("f64.convert_"),
);
/** The exact remainder, which has the sign of its dividend. */
const REMAINDERS: ReadonlySet<string | undefined> = new Set([FMOD_FN, FMOD_EARLY_MAGNITUDE_FN]);

export interface NumberAccesses {
  readonly fn: IrFunction;
  readonly reads: ReadonlySet<PlaceKey>;
  readonly writes: ReadonlyMap<PlaceKey, IrValueId[]>;
}

// Keep the result bytes live through propagation without retaining the solver through its query.
const zeroQuery = (told: Uint8Array) => (value: IrValueId) => told[value] !== 1;

/** The numbers of one function. */
class FunctionZeros {
  readonly reads = new Set<PlaceKey>();
  readonly writes = new Map<PlaceKey, IrValueId[]>();
  private readonly packed: PackedFunction;
  private readonly defs: Definitions;
  private readonly uses: Users;
  /** The place of the program that a value was read from. */
  private readonly readFrom = new Map<IrValueId, PlaceKey>();
  /** The instruction of each value that hands the zeros of its operands on, or `NONE`. */
  private readonly passes: Int32Array;
  /** 1 for a value whose zeros someone tells apart. */
  private readonly told: Uint8Array;
  private readonly toldSlots: Uint8Array;
  private readonly waiting: IrValueId[] = [];

  constructor(
    private readonly fn: IrFunction,
    private readonly known: KnownFunctions,
    private readonly tellPlace: (place: PlaceKey, writer: FunctionZeros) => void,
  ) {
    const { unitId, params } = fn;
    const isKnown = known.has(unitId);
    this.packed = readingOf(fn);
    this.defs = definitionsIn(fn);
    this.uses = usersIn(fn);
    this.passes = new Int32Array(this.defs.range).fill(NONE);
    this.told = new Uint8Array(this.defs.range);
    this.toldSlots = new Uint8Array(fn.slots?.length ?? 0);
    if (isKnown) params.forEach(({ value }, index) => this.readFrom.set(value, parameterPlace(unitId, index)));
    const suspends = suspendsFunction(fn);
    for (let block = 0; block < this.packed.blockCount; block++) this.walk(this.packed.blockFirst[block]!, suspends);
    for (const [place, value] of placesReturnedTo(fn, known)) this.addWrite(place, value);
    this.addTerminators(isKnown);
    this.addStates();
    this.tellWaiting();
  }

  /** Nobody can tell whether `value` is `-0` or `0`. */
  query(): (value: IrValueId) => boolean {
    return zeroQuery(this.told);
  }

  /** Someone who reads `place` tells its zeros apart. */
  tellWrites(place: PlaceKey): void {
    for (const value of this.writes.get(place) ?? []) this.waiting.push(value);
    this.tellWaiting();
  }

  private walk(first: number, suspends: boolean): void {
    const { packed } = this;
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      const result = packed.result[instr]!;
      if (result !== NONE) this.passes[result] = instr;
      const isWrite = this.addPlaces(packed.kindOf(instr), packed.sources[instr]!);
      if (suspends) this.addOperands(instr);
      else this.addTold(instr, isWrite);
      const start = packed.buffers[instr]!;
      const end = start + packed.bufferCount[instr]!;
      for (let buffer = start; buffer < end; buffer++) this.walk(packed.firsts[buffer]!, suspends);
    }
  }

  /** What `instr` reads from places of the program and writes to them. Answers whether it writes to any, or to a slot. */
  private addPlaces(kind: number, instr: IrInstr): boolean {
    switch (kind) {
      case Kind["slot.write"]:
        return true;
      case Kind["global.get"]:
      case Kind["buffer.get"]:
      case Kind["global.set"]:
      case Kind["buffer.set"]:
      case Kind["early.return"]:
      case Kind.call:
        break;
      default:
        return false;
    }
    const read = placeReadBy(instr, this.known);
    if (read !== undefined) {
      this.reads.add(read);
      if (instr.result !== null) this.readFrom.set(instr.result, read);
    }
    const writes = placesWrittenBy(instr, this.fn.unitId, this.known);
    for (const [place, value] of writes) this.addWrite(place, value);
    return writes.length > 0;
  }

  private addWrite(place: PlaceKey, value: IrValueId): void {
    const values = this.writes.get(place);
    if (values) values.push(value);
    else this.writes.set(place, [value]);
  }

  private addOperands(instr: number): void {
    const { packed } = this;
    const start = packed.uses[instr]!;
    const end = start + packed.useCount[instr]!;
    for (let use = start; use < end; use++) this.waiting.push(packed.operands[use]! as IrValueId);
  }

  /** The operands whose zeros `instr` tells apart itself. */
  private addTold(instr: number, isWrite: boolean): void {
    const { packed } = this;
    switch (packed.kindOf(instr)) {
      case Kind.unary:
        if (packed.operationOf(instr) === Op["i64.reinterpret_f64"]) this.addOperands(instr);
        return;
      case Kind.binary: {
        const operator = packed.operationOf(instr);
        // A remainder is 0 where its dividend is.
        const tells =
          operator === Op["f64.div"] ||
          (operator === Op["f64.copysign"] &&
            signedRemainderOf(packed.result[instr]! as IrValueId, this.defs) === undefined);
        if (tells) this.waiting.push(packed.operandOf(instr, 1));
        return;
      }
      case Kind.if:
      case Kind.select:
        return;
      case Kind.intrinsic:
        if (!this.isExtreme(instr)) this.addOperands(instr);
        return;
      case Kind.call:
        // Who reads the place tells or does not.
        if (!isWrite && !this.isRemainder(instr)) this.addOperands(instr);
        return;
      default:
        if (!isWrite) this.addOperands(instr);
    }
  }

  private isExtreme(instr: number): boolean {
    const source = this.packed.sources[instr]!;
    return source.kind === "intrinsic" && extremeRelationOf(source.id) !== undefined;
  }

  private isRemainder(instr: number): boolean {
    return REMAINDERS.has(calledIntrinsic(this.packed.sources[instr]!));
  }

  /** What a block returns goes to a place if all callers are known. */
  private addTerminators(isKnown: boolean): void {
    const { packed, waiting } = this;
    for (let block = 0; block < packed.blockCount; block++) {
      if (isKnown && packed.terminators[block]!.kind === "return") continue;
      const start = packed.blockUses[block]!;
      const end = start + packed.blockUseCount[block]!;
      for (let use = start; use < end; use++) waiting.push(packed.operands[use]! as IrValueId);
    }
  }

  /** The states of an async function are no part of the columns. They tell the zeros of all that they use. */
  private addStates(): void {
    for (const state of this.fn.asyncPlan?.states ?? []) {
      for (const root of state.body)
        forEachInstrDeep(root, (instr) => {
          this.addPlaces(Kind[instr.kind], instr);
          this.waiting.push(...directUses(instr));
        });
      for (const { value } of stateUpdates(state)) this.waiting.push(value);
      this.waiting.push(...terminatorUses(state.terminator));
    }
  }

  private tellWaiting(): void {
    const { told, defs, readFrom, passes, waiting } = this;
    for (let value = waiting.pop(); value !== undefined; value = waiting.pop()) {
      if (told[value]) continue;
      told[value] = 1;
      const place = readFrom.get(value);
      if (place !== undefined) this.tellPlace(place, this);
      const slot = defs.slotOf(value);
      if (slot !== NONE) this.tellSlot(slot);
      if (passes[value] !== NONE) this.addPassed(passes[value]!, value);
    }
  }

  private tellSlot(slot: number): void {
    if (this.toldSlots[slot]) return;
    this.toldSlots[slot] = 1;
    for (const value of this.uses.writes.of(slot)) this.waiting.push(value as IrValueId);
  }

  /** The operands of `instr` whose zeros it hands on to `value`, its result. */
  private addPassed(instr: number, value: IrValueId): void {
    const { packed, waiting } = this;
    switch (packed.kindOf(instr)) {
      case Kind.unary:
        if (PASSES_ZERO.has(packed.operationOf(instr))) waiting.push(packed.operandOf(instr, 0));
        return;
      case Kind.binary:
        this.addPassedOperands(packed.operationOf(instr), value);
        return;
      case Kind.select:
        // The difference that is taken for a zero is never `-0`.
        if (numberChoiceOf(value, this.defs)?.kind !== "magnitude") this.addArms(instr);
        return;
      case Kind.if:
        this.addArms(instr);
        return;
      case Kind.intrinsic:
        if (this.isExtreme(instr)) this.addOperands(instr);
        return;
      case Kind.call:
        if (this.isRemainder(instr)) waiting.push(packed.operandOf(instr, 0));
        return;
    }
  }

  private addArms(instr: number): void {
    this.waiting.push(this.packed.operandOf(instr, 1), this.packed.operandOf(instr, 2));
  }

  private addPassedOperands(operator: number, value: IrValueId): void {
    const { defs, waiting } = this;
    const [lhs, rhs] = [defs.operandOf(value, 0), defs.operandOf(value, 1)];
    switch (operator) {
      case Op["f64.mul"]:
        waiting.push(lhs, rhs);
        return;
      case Op["f64.div"]:
        waiting.push(lhs);
        return;
      case Op["f64.copysign"]:
        if (signedRemainderOf(value, defs) !== undefined) waiting.push(rhs);
        return;
      // A sum is `-0` only if both of its numbers are, and `x - y` is if `x` is `-0` and `y` is `0`.
      case Op["f64.add"]:
        if (!this.isNeverNegativeZero(lhs) && !this.isNeverNegativeZero(rhs)) waiting.push(lhs, rhs);
        return;
      case Op["f64.sub"]:
        if (!this.isNeverNegativeZero(lhs)) waiting.push(lhs, rhs);
        return;
    }
  }

  /** What defines `value` says so alone. */
  private isNeverNegativeZero(value: IrValueId): boolean {
    const { defs } = this;
    if (defs.constantIn(value) === Held.f64) return !Object.is(defs.constantOf(value), -0);
    return IS_NEVER_NEGATIVE_ZERO[defs.operationOf(value)] === true;
  }
}

export class ProgramZeros {
  private readonly told = new Set<PlaceKey>();
  private readonly functions = new WeakMap<IrFunction, (value: IrValueId) => boolean>();

  /** `known` are those of the `functions` of a program that run by its own calls only. The host reads the places `ofHost`. */
  constructor(
    functions: readonly IrFunction[],
    private readonly known: KnownFunctions,
    ofHost: ReadonlySet<PlaceKey>,
    accesses?: NumberAccesses[],
  ) {
    const writers = new Map<PlaceKey, FunctionZeros[]>();
    const waiting: PlaceKey[] = [];
    const tellPlace = (place: PlaceKey): void => {
      if (this.told.has(place)) return;
      this.told.add(place);
      waiting.push(place);
    };
    for (const fn of functions) {
      const zeros = new FunctionZeros(fn, known, tellPlace);
      this.functions.set(fn, zeros.query());
      accesses?.push({ fn, reads: zeros.reads, writes: zeros.writes });
      for (const place of zeros.writes.keys()) {
        const others = writers.get(place);
        if (others) others.push(zeros);
        else writers.set(place, [zeros]);
      }
    }
    ofHost.forEach(tellPlace);
    for (let place = waiting.pop(); place !== undefined; place = waiting.pop())
      for (const writer of writers.get(place) ?? []) writer.tellWrites(place);
  }

  /** Whether nobody can tell the two zeros of a value of `fn` apart. */
  of(fn: IrFunction): (value: IrValueId) => boolean {
    return this.functions.get(fn) ?? this.addRewritten(fn);
  }

  /** A function of the program that a pass has rewritten since: it reads and writes the same places. */
  private addRewritten(fn: IrFunction): (value: IrValueId) => boolean {
    const zeros = new FunctionZeros(fn, this.known, (place, writer) => {
      if (this.told.has(place)) return;
      this.told.add(place);
      writer.tellWrites(place);
    });
    for (const place of zeros.writes.keys()) if (this.told.has(place)) zeros.tellWrites(place);
    const query = zeros.query();
    this.functions.set(fn, query);
    return query;
  }
}
