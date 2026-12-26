// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9569) Which kind a function seems to want for its parameters of unknown type, by what its body does with them:
 * `i < n` tests whether `n` is a number, and calls the general conversion where it is none.
 *
 * Code outside is taken to call a function as the code inside does: a kind that no call inside passes is no guess.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { calledIntrinsic, forEachBodyInstruction, isBranch, isLoop, isPlainCarrier } from "../core/node-questions.js";
import {
  directUses,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrValueId,
} from "../core/nodes.js";
import { dividedParameters } from "./divided-parameters.js";

export type GuessedKind = "number" | "string";
/** By the position of a parameter: what it seems to be. */
export type ParameterGuesses = ReadonlyMap<number, GuessedKind>;
/** By function and position: whether a call inside the program may pass a value of the kind. Without calls all may be. */
export type PassedKinds = ReadonlyMap<IrUnitId, ReadonlyMap<number, ReadonlySet<string>>>;

/** What the calls inside the program show. */
export interface CallsInside {
  readonly passed: PassedKinds;
  /** The functions that a loop or they themselves call. */
  readonly repeated: ReadonlySet<IrUnitId>;
}

/** A loop counts as this many passes, and a function that a loop or itself calls as this many calls. */
const REPEATED = 8;
/** The tests, weighted like that, that one at the entry has to replace to be worth a second version. */
const MIN_TESTS = 8;

const TESTS: ReadonlyMap<string, GuessedKind> = new Map([
  ["js.value.is_number", "number"],
  ["js.value.is_string", "string"],
]);

/** Those of `functions` that are worth a version of their own, with their guesses. */
export function parameterGuesses(
  functions: readonly IrFunction[],
  { passed, repeated }: CallsInside,
): ReadonlyMap<IrFunction, ParameterGuesses> {
  const uses = new Map(functions.map((fn) => [fn, new ParameterUses(fn, repeated.has(fn.unitId))]));
  const guesses = new Map<IrFunction, ParameterGuesses>();
  const known = new Map<IrUnitId, ParameterGuesses>();
  // A function that only hands a parameter on wants what the function that gets it wants.
  for (let before = -1; before !== known.size; ) {
    before = known.size;
    for (const [fn, ofFn] of uses) {
      const guess = known.has(fn.unitId) ? undefined : guessFrom(ofFn, known, passed.get(fn.unitId));
      if (!guess) continue;
      known.set(fn.unitId, guess);
      guesses.set(fn, guess);
    }
  }
  return guesses;
}

function guessFrom(
  { tests, handedOn, isText }: ParameterUses,
  known: ReadonlyMap<IrUnitId, ParameterGuesses>,
  passed: ReadonlyMap<number, ReadonlySet<string>> | undefined,
): ParameterGuesses | undefined {
  const weights = new Map([...tests].map(([position, byKind]) => [position, new Map(byKind)]));
  for (const { parameter, to, position, weight } of handedOn) {
    const kind = known.get(to)?.get(position);
    if (kind) add(weights, parameter, kind, weight);
  }
  for (const [position, byKind] of weights) {
    // What takes the elements of a list or a text by index has a guess of its own, which says nothing about this one.
    if (tests.has(position) && !isText(position)) byKind.delete("string");
    for (const kind of byKind.keys()) if (passed?.get(position)?.has(kind) === false) byKind.delete(kind);
    if (byKind.size === 0) weights.delete(position);
  }
  const best = [...weights].map(([position, byKind]) => {
    const [first] = [...byKind].sort(([, a], [, b]) => b - a);
    return [position, ...first!] as const;
  });
  // A list and a text are read alike by an index. One wrong guess would cost the others their version.
  const sure = best.filter(([position, kind]) => kind !== "string" || isText(position));
  const taken = sure.length > 0 ? sure : best;
  const saved = taken.reduce((sum, [, , weight]) => sum + weight, 0);
  return saved >= MIN_TESTS ? new Map(taken.map(([position, kind]) => [position, kind])) : undefined;
}

type Weights = Map<number, Map<GuessedKind, number>>;

function add(weights: Weights, position: number, kind: GuessedKind, weight: number): void {
  const byKind = weights.get(position) ?? new Map<GuessedKind, number>();
  weights.set(position, byKind.set(kind, (byKind.get(kind) ?? 0) + weight));
}

interface HandedOn {
  readonly parameter: number;
  readonly to: IrUnitId;
  readonly position: number;
  readonly weight: number;
}

/** How often about a function tests each of its parameters for a kind, and which functions get one from it. */
class ParameterUses {
  readonly tests: Weights = new Map();
  readonly handedOn: HandedOn[] = [];
  /** The parameter that a value is, or was when a local variable got it. */
  private readonly origins = new Map<IrValueId, number>();
  private readonly slots = new Map<number, number>();
  /** The parameters that conditions test, and those whose test failed on the way here. */
  private readonly testedBy = new Map<IrValueId, number>();
  private readonly failed: number[] = [];
  /** The texts made of parameters, and the parameters whose text is good for more than its length. */
  private readonly texts = new Map<IrValueId, number>();
  private readonly asText = new Set<number>();
  private readonly asArray = new Set<number>();
  private weight: number;

  constructor(fn: IrFunction, isRepeated: boolean) {
    fn.params.forEach(({ value, type }, position) => {
      if (isPlainCarrier(type)) this.origins.set(value, position);
    });
    forEachBodyInstruction(fn, (instr) => {
      if (instr.kind === "slot.write" && this.origins.has(instr.value))
        this.slots.set(instr.slotIndex, this.origins.get(instr.value)!);
    });
    this.weight = isRepeated ? REPEATED : 1;
    for (const { instrs } of fn.blocks) instrs.forEach(this.visit);
    this.noteDivisions(fn);
  }

  /** A number that a loop divides is worth a guess even if it is tested once only: its version gets one for int32s (#9639). */
  private noteDivisions(fn: IrFunction): void {
    const numbers = [...this.tests].filter(([, byKind]) => byKind.has("number"));
    if (numbers.length === 0) return;
    const divided = dividedParameters(fn);
    for (const [position] of numbers) if (divided.has(position)) add(this.tests, position, "number", MIN_TESTS);
  }

  /** The read of a field asks for a string too, and an array has a length and elements as a string has characters. */
  readonly isText = (parameter: number): boolean => this.asText.has(parameter) && !this.asArray.has(parameter);

  private readonly visit = (instr: IrInstr): void => {
    this.noteText(instr);
    if (instr.kind === "slot.read") this.copy(this.slots.get(instr.slotIndex), instr);
    else if (instr.kind === "coerce.to_externref") this.copy(this.origins.get(instr.value), instr);
    else if (instr.kind === "intrinsic") this.noteTest(instr.id, instr.args[0], instr);
    else if (instr.kind === "call") this.noteCall(instr);
    if (isBranch(instr)) {
      instr.then.forEach(this.visit);
      const tested = this.testedBy.get(instr.cond);
      if (tested !== undefined) this.failed.push(tested);
      instr.else.forEach(this.visit);
      if (tested !== undefined) this.failed.pop();
      return;
    }
    const outside = this.weight;
    if (isLoop(instr)) this.weight *= REPEATED;
    forEachNestedBuffer(instr, (buffer) => buffer.forEach(this.visit));
    this.weight = outside;
  };

  private copy(parameter: number | undefined, { result }: IrInstr): void {
    if (parameter !== undefined) this.origins.set(result!, parameter);
  }

  private noteTest(id: string, value: IrValueId | undefined, { result }: IrInstr): void {
    const kind = TESTS.get(id);
    const parameter = kind && this.origins.get(value!);
    if (parameter === undefined) return;
    this.testedBy.set(result!, parameter);
    if (!this.failed.includes(parameter)) add(this.tests, parameter, kind!, this.weight);
  }

  private noteText(instr: IrInstr): void {
    if (instr.kind === "intrinsic" && instr.id === "js.value.as_string") {
      const parameter = this.origins.get(instr.args[0]!);
      if (parameter !== undefined) this.texts.set(instr.result!, parameter);
    }
    for (const value of directUses(instr)) {
      const text = this.texts.get(value);
      if (text !== undefined && instr.kind !== "string.len") this.asText.add(text);
    }
    if (calledIntrinsic(instr) !== "js.object.dense-length" || instr.kind !== "call") return;
    const array = this.origins.get(instr.args[0]!);
    if (array !== undefined) this.asArray.add(array);
  }

  private noteCall(call: IrInstrCall): void {
    const to = calledUnit(call);
    if (to === undefined) return;
    call.args.forEach((value, position) => {
      const parameter = this.origins.get(value);
      if (parameter !== undefined && !this.failed.includes(parameter))
        this.handedOn.push({ parameter, to, position, weight: this.weight });
    });
  }
}

/** The function of the program that `instr` calls. */
export const calledUnit = (instr: IrInstr): IrUnitId | undefined =>
  instr.kind === "call" && instr.target.binding.kind === "unit" ? instr.target.binding.unitId : undefined;
