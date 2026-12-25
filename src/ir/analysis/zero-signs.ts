// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which numbers of a program may be `-0` or `0` without anyone telling the difference (#9277).
 *
 * `(h * 31 + x) % M` is `-0` for some dividends below zero, and no integer has that value. Most programs only add to it,
 * compare it or take its bits, and all of these treat both zeros alike. The analysis starts at the users that tell them
 * apart, such as a division by the number or a function outside the program, and goes back from each to where its number
 * comes from: an operand, a variable, a global, a number buffer, an argument or a result.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { FMOD_EARLY_MAGNITUDE_FN, FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import { irGlobalBindingKey } from "../core/global-binding-keys.js";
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
import { signedRemainderOf } from "./integer-divisions.js";
import { ofCallee } from "./known-callers.js";

type KnownFunctions = ReadonlyMap<IrUnitId, unknown>;

/** A place that hands a number to other instructions, of the same function or of any. */
type PlaceKey = string;

const NOTHING: readonly IrValueId[] = [];

/** Their result is a zero of the same or of the other sign where the operand is a zero, as `-x` is. */
const PASSING_UNARY: ReadonlySet<IrUnop> = new Set(["f64.neg", "f64.sqrt", "f64.floor", "f64.ceil", "f64.trunc"]);
const PASSING_INTRINSICS: ReadonlySet<string> = new Set(["math.min", "math.max"]);
/** The exact remainder, which has the sign of its dividend. */
const REMAINDERS: ReadonlySet<string | undefined> = new Set([FMOD_FN, FMOD_EARLY_MAGNITUDE_FN]);

/** The numbers of one function. */
class FunctionZeros {
  private readonly defs = new Map<IrValueId, IrInstr>();
  private readonly writes = new Map<PlaceKey, IrValueId[]>();
  private readonly parameters: ReadonlyMap<IrValueId, PlaceKey>;
  private readonly told = new Set<IrValueId>();

  constructor(
    private readonly fn: IrFunction,
    private readonly known: KnownFunctions,
    private readonly tellPlace: (place: PlaceKey) => void,
  ) {
    const { unitId } = fn;
    this.parameters = new Map(
      known.has(unitId) ? fn.params.map(({ value }, i) => [value, parameterKey(unitId, i)]) : [],
    );
    forEachBodyInstruction(fn, (instr) => {
      if (instr.result !== null) this.defs.set(instr.result, instr);
      for (const [place, value] of this.writesOf(instr)) this.write(place, value);
    });
    if (known.has(unitId))
      for (const { terminator } of fn.blocks)
        if (terminator.kind === "return") for (const value of terminator.values) this.write(resultKey(unitId), value);
  }

  get places(): Iterable<PlaceKey> {
    return this.writes.keys();
  }

  /** Nobody can tell whether `value` is `-0` or `0`. */
  readonly areAlike = (value: IrValueId): boolean => !this.told.has(value);

  /** Tells what the instructions of the function tell apart themselves. */
  tellUses(): void {
    const { fn, known } = this;
    const suspends = suspendsFunction(fn);
    forEachBodyInstruction(fn, (instr) => this.tell(suspends ? directUses(instr) : this.toldBy(instr)));
    for (const block of fn.blocks)
      if (block.terminator.kind !== "return" || !known.has(fn.unitId)) this.tell(collectTerminatorUses(block));
  }

  /** Someone who reads `place` tells its zeros apart. */
  tellWrites(place: PlaceKey): void {
    this.tell(this.writes.get(place) ?? NOTHING);
  }

  private tell(values: readonly IrValueId[]): void {
    const waiting = [...values];
    for (let value = waiting.pop(); value !== undefined; value = waiting.pop()) {
      if (this.told.has(value)) continue;
      this.told.add(value);
      const def = this.defs.get(value);
      const place = def ? this.readBy(def) : this.parameters.get(value);
      if (place !== undefined) this.tellPlace(place);
      if (def) waiting.push(...this.sourcesOf(def));
    }
  }

  private write(place: PlaceKey, value: IrValueId): void {
    const values = this.writes.get(place);
    if (values) values.push(value);
    else this.writes.set(place, [value]);
  }

  /** The operands that `instr` puts where others read them. */
  private writesOf(instr: IrInstr): readonly (readonly [PlaceKey, IrValueId])[] {
    switch (instr.kind) {
      case "slot.write":
        return [[this.slotKey(instr.slotIndex), instr.value]];
      case "global.set":
        return instr.target.binding.kind === "source" ? [[irGlobalBindingKey(instr.target.binding), instr.value]] : [];
      case "buffer.set":
        return [[bufferKey(instr.buffer.id), instr.newValue]];
      case "early.return":
        return instr.value !== null && this.known.has(this.fn.unitId) ? [[resultKey(this.fn.unitId), instr.value]] : [];
      case "call": {
        const { binding } = instr.target;
        if (binding.kind !== "unit" || !ofCallee(this.known, instr)) return [];
        return instr.args.map((arg, index) => [parameterKey(binding.unitId, index), arg]);
      }
      default:
        return [];
    }
  }

  /** Where `instr` reads its number. */
  private readBy(instr: IrInstr): PlaceKey | undefined {
    switch (instr.kind) {
      case "slot.read":
        return this.slotKey(instr.slotIndex);
      case "global.get":
        return instr.target.binding.kind === "source" ? irGlobalBindingKey(instr.target.binding) : undefined;
      case "buffer.get":
        return bufferKey(instr.buffer.id);
      case "call":
        return ofCallee(this.known, instr) && instr.target.binding.kind === "unit"
          ? resultKey(instr.target.binding.unitId)
          : undefined;
      default:
        return undefined;
    }
  }

  /** The operands of `instr` whose zeros it tells apart, whatever its user does. */
  private toldBy(instr: IrInstr): readonly IrValueId[] {
    switch (instr.kind) {
      case "unary":
        return instr.op === "i64.reinterpret_f64" ? [instr.rand] : NOTHING;
      case "binary": {
        const isSign = instr.op === "f64.copysign" && !signedRemainderOf(instr, this.defs);
        return instr.op === "f64.div" || isSign ? [instr.rhs] : NOTHING;
      }
      case "if":
      case "select":
        return NOTHING;
      case "intrinsic":
        return PASSING_INTRINSICS.has(instr.id) ? NOTHING : instr.args;
      default: {
        const handsOn = REMAINDERS.has(calledIntrinsic(instr)) || this.writesOf(instr).length > 0;
        return handsOn ? NOTHING : directUses(instr);
      }
    }
  }

  /** The operands whose zeros a user of `instr` tells apart if it does so with those of its result. */
  private sourcesOf(instr: IrInstr): readonly IrValueId[] {
    switch (instr.kind) {
      case "unary":
        return PASSING_UNARY.has(instr.op) ? [instr.rand] : NOTHING;
      case "binary":
        return this.sourcesOfBinary(instr);
      case "if":
        return [instr.thenValue, instr.elseValue];
      case "select":
        return [instr.whenTrue, instr.whenFalse];
      case "intrinsic":
        return PASSING_INTRINSICS.has(instr.id) ? instr.args : NOTHING;
      case "call":
        return REMAINDERS.has(calledIntrinsic(instr)) ? [instr.args[0]!] : NOTHING;
      default:
        return NOTHING;
    }
  }

  private sourcesOfBinary({ op, lhs, rhs }: IrInstrBinary): readonly IrValueId[] {
    switch (op) {
      case "f64.mul":
        return [lhs, rhs];
      case "f64.div":
        return [lhs];
      case "f64.copysign":
        return [rhs];
      // A sum is `-0` only if both of its numbers are, and `x - y` is if `x` is `-0` and `y` is `0`.
      case "f64.add":
        return this.isNeverNegativeZero(lhs) || this.isNeverNegativeZero(rhs) ? NOTHING : [lhs, rhs];
      case "f64.sub":
        return this.isNeverNegativeZero(lhs) ? NOTHING : [lhs, rhs];
      default:
        return NOTHING;
    }
  }

  /** What defines `value` says so alone. */
  private isNeverNegativeZero(value: IrValueId): boolean {
    const def = this.defs.get(value);
    if (def?.kind === "const") return def.value.kind === "f64" && !Object.is(def.value.value, -0);
    if (def?.kind === "binary") return def.op.startsWith("js.");
    return def?.kind === "unary" && def.op.startsWith("f64.convert_");
  }

  private slotKey(index: number): PlaceKey {
    return `slot|${this.fn.unitId}|${index}`;
  }
}

const parameterKey = (unitId: IrUnitId, index: number): PlaceKey => `parameter|${unitId}|${index}`;
const resultKey = (unitId: IrUnitId): PlaceKey => `result|${unitId}`;
const bufferKey = (id: unknown): PlaceKey => `buffer|${String(id)}`;

export class ProgramZeros {
  private readonly told = new Set<PlaceKey>();
  private readonly functions = new Map<IrFunction, FunctionZeros>();

  /** `known` are those of the `functions` of a program that run by its own calls only. */
  constructor(
    functions: readonly IrFunction[],
    private readonly known: KnownFunctions,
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
      for (const place of zeros.places) {
        const others = writers.get(place);
        if (others) others.push(zeros);
        else writers.set(place, [zeros]);
      }
    }
    for (const zeros of this.functions.values()) zeros.tellUses();
    for (let place = waiting.pop(); place !== undefined; place = waiting.pop())
      for (const writer of writers.get(place) ?? []) writer.tellWrites(place);
  }

  /** Whether nobody can tell the two zeros of a value of `fn` apart. */
  of(fn: IrFunction): (value: IrValueId) => boolean {
    return (this.functions.get(fn) ?? this.addRewritten(fn)).areAlike;
  }

  /** A function of the program that a pass has rewritten since: it reads and writes the same places. */
  private addRewritten(fn: IrFunction): FunctionZeros {
    const zeros: FunctionZeros = new FunctionZeros(fn, this.known, (place) => {
      if (this.told.has(place)) return;
      this.told.add(place);
      zeros.tellWrites(place);
    });
    this.functions.set(fn, zeros);
    zeros.tellUses();
    for (const place of zeros.places) if (this.told.has(place)) zeros.tellWrites(place);
    return zeros;
  }
}
