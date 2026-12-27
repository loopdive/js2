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
import { calledIntrinsic, forEachBodyInstruction, suspendsFunction } from "../core/node-questions.js";
import {
  collectTerminatorUses,
  directUses,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrUnop,
  type IrValueId,
} from "../core/nodes.js";
import { stateUpdates, terminatorUses } from "./async-plan-graph.js";
import { definitionsOf, type IrDefinitions } from "./value-ranges.js";
import { signedRemainderOf } from "./integer-divisions.js";
import { numberChoiceOf } from "./number-choices.js";
import {
  parameterPlace,
  placeReadBy,
  placesReturnedTo,
  placesWrittenBy,
  type KnownFunctions,
  type PlaceKey,
  type PlaceWrite,
} from "./number-places.js";

/** The operands whose zeros an instruction tells apart itself, and those whose zeros it hands on to its result. */
interface ZeroUses {
  readonly tells: readonly IrValueId[];
  readonly passes: readonly IrValueId[];
}

const NONE: readonly IrValueId[] = [];

/** Their result is a zero of the same or of the other sign where the operand is a zero, as `-x` is. */
const PASSING_UNARY: ReadonlySet<IrUnop> = new Set(["f64.neg", "f64.sqrt", "f64.floor", "f64.ceil", "f64.trunc"]);
const PASSING_INTRINSICS: ReadonlySet<string> = new Set(["math.min", "math.max"]);
/** The exact remainder, which has the sign of its dividend. */
const REMAINDERS: ReadonlySet<string | undefined> = new Set([FMOD_FN, FMOD_EARLY_MAGNITUDE_FN]);

/** The numbers of one function. */
class FunctionZeros {
  private readonly defs: IrDefinitions;
  readonly reads = new Set<PlaceKey>();
  readonly writes = new Map<PlaceKey, IrValueId[]>();
  private readonly parameters: ReadonlyMap<IrValueId, PlaceKey>;
  private readonly told = new Set<IrValueId>();

  constructor(
    private readonly fn: IrFunction,
    private readonly known: KnownFunctions,
    private readonly tellPlace: (place: PlaceKey, writer: FunctionZeros) => void,
  ) {
    const { unitId, params } = fn;
    this.parameters = new Map(
      known.has(unitId) ? params.map(({ value }, i) => [value, parameterPlace(unitId, i)]) : [],
    );
    // Async states also define values. Their users observe all operands directly.
    const states = fn.asyncPlan && new Map<IrValueId, IrInstr>();
    this.defs = states ?? definitionsOf(fn);
    const suspends = suspendsFunction(fn);
    const roots: IrValueId[] = [];
    forEachBodyInstruction(fn, (instr) => {
      if (states && instr.result !== null) states.set(instr.result, instr);
      const read = placeReadBy(instr, known);
      if (read !== undefined) this.reads.add(read);
      const writes = this.writesOf(instr);
      writes.forEach(this.addWrite);
      const uses = suspends ? directUses(instr) : this.usesOf(instr, writes.length === 0).tells;
      for (const value of uses) roots.push(value);
    });
    placesReturnedTo(fn, known).forEach(this.addWrite);
    this.tell(roots);
    for (const block of fn.blocks)
      if (block.terminator.kind !== "return" || !known.has(fn.unitId)) this.tell(collectTerminatorUses(block));
    for (const state of fn.asyncPlan?.states ?? []) {
      this.tell(stateUpdates(state).map(({ value }) => value));
      this.tell(terminatorUses(state.terminator));
    }
  }

  /** Nobody can tell whether `value` is `-0` or `0`. */
  readonly areAlike = (value: IrValueId): boolean => !this.told.has(value);

  /** Someone who reads `place` tells its zeros apart. */
  tellWrites(place: PlaceKey): void {
    this.tell(this.writes.get(place) ?? NONE);
  }

  private tell(values: readonly IrValueId[]): void {
    const waiting = [...values];
    for (let value = waiting.pop(); value !== undefined; value = waiting.pop()) {
      if (this.told.has(value)) continue;
      this.told.add(value);
      const def = this.defs.get(value);
      const place = def ? this.readBy(def) : this.parameters.get(value);
      if (place !== undefined) this.tellPlace(place, this);
      if (def) waiting.push(...this.usesOf(def).passes);
    }
  }

  private readonly addWrite = ([place, value]: PlaceWrite): void => {
    const values = this.writes.get(place);
    if (values) values.push(value);
    else this.writes.set(place, [value]);
  };

  /** A slot is a place that only this function knows. */
  private writesOf(instr: IrInstr): readonly PlaceWrite[] {
    if (instr.kind === "slot.write") return [[this.slotPlace(instr.slotIndex), instr.value]];
    return placesWrittenBy(instr, this.fn.unitId, this.known);
  }

  private readBy(instr: IrInstr): PlaceKey | undefined {
    return instr.kind === "slot.read" ? this.slotPlace(instr.slotIndex) : placeReadBy(instr, this.known);
  }

  private usesOf(instr: IrInstr, observesInputs = false): ZeroUses {
    switch (instr.kind) {
      case "unary":
        if (instr.op === "i64.reinterpret_f64") return { tells: [instr.rand], passes: NONE };
        return { tells: NONE, passes: PASSING_UNARY.has(instr.op) ? [instr.rand] : NONE };
      case "binary":
        return this.usesOfBinary(instr);
      case "if":
        return { tells: NONE, passes: [instr.thenValue, instr.elseValue] };
      case "select":
        // The difference that is taken for a zero is never `-0`.
        if (numberChoiceOf(instr, this.defs)?.kind === "magnitude") return { tells: NONE, passes: NONE };
        return { tells: NONE, passes: [instr.whenTrue, instr.whenFalse] };
      case "intrinsic":
        if (PASSING_INTRINSICS.has(instr.id)) return { tells: NONE, passes: instr.args };
        break;
      case "call":
        if (REMAINDERS.has(calledIntrinsic(instr))) return { tells: NONE, passes: [instr.args[0]!] };
        break;
    }
    // Who reads the place tells or does not.
    return { tells: observesInputs ? directUses(instr) : NONE, passes: NONE };
  }

  private usesOfBinary(instr: IrInstrBinary): ZeroUses {
    const { op, lhs, rhs } = instr;
    switch (op) {
      case "f64.mul":
        return { tells: NONE, passes: [lhs, rhs] };
      case "f64.div":
        return { tells: [rhs], passes: [lhs] };
      case "f64.copysign":
        // A remainder is 0 where its dividend is.
        return signedRemainderOf(instr, this.defs) ? { tells: NONE, passes: [rhs] } : { tells: [rhs], passes: NONE };
      // A sum is `-0` only if both of its numbers are, and `x - y` is if `x` is `-0` and `y` is `0`.
      case "f64.add":
        return { tells: NONE, passes: [lhs, rhs].some(this.isNeverNegativeZero, this) ? NONE : [lhs, rhs] };
      case "f64.sub":
        return { tells: NONE, passes: this.isNeverNegativeZero(lhs) ? NONE : [lhs, rhs] };
      default:
        return { tells: NONE, passes: NONE };
    }
  }

  /** What defines `value` says so alone. */
  private isNeverNegativeZero(value: IrValueId): boolean {
    const def = this.defs.get(value);
    if (def?.kind === "const") return def.value.kind === "f64" && !Object.is(def.value.value, -0);
    if (def?.kind === "binary") return def.op.startsWith("js.");
    return def?.kind === "unary" && def.op.startsWith("f64.convert_");
  }

  private slotPlace(index: number): PlaceKey {
    return `slot|${this.fn.unitId}|${index}`;
  }
}

export class ProgramZeros {
  private readonly told = new Set<PlaceKey>();
  private readonly functions = new WeakMap<IrFunction, FunctionZeros>();

  /** `known` are those of the `functions` of a program that run by its own calls only. The host reads the places `ofHost`. */
  constructor(
    functions: readonly IrFunction[],
    private readonly known: KnownFunctions,
    ofHost: ReadonlySet<PlaceKey>,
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
      this.functions.set(fn, zeros);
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

  /** Share the original access order with range propagation. Slots are private to the function. */
  accessesOf(fn: IrFunction) {
    const { reads, writes } = this.functions.get(fn)!;
    return { reads, writes };
  }

  /** Whether nobody can tell the two zeros of a value of `fn` apart. */
  of(fn: IrFunction): (value: IrValueId) => boolean {
    return (this.functions.get(fn) ?? this.addRewritten(fn)).areAlike;
  }

  /** A function of the program that a pass has rewritten since: it reads and writes the same places. */
  private addRewritten(fn: IrFunction): FunctionZeros {
    const zeros = new FunctionZeros(fn, this.known, (place, writer) => {
      if (this.told.has(place)) return;
      this.told.add(place);
      writer.tellWrites(place);
    });
    this.functions.set(fn, zeros);
    for (const place of zeros.writes.keys()) if (this.told.has(place)) zeros.tellWrites(place);
    return zeros;
  }
}
