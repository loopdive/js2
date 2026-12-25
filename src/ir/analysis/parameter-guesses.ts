// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9569) Which kind a function seems to want for its parameters of unknown type, by what its body does with them:
 * `i < n` tests whether `n` is a number, and calls the general conversion where it is none.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import { forEachBodyInstruction, isBranch, isLoop, isPlainCarrier, suspendsFunction } from "../core/node-questions.js";
import { forEachNestedBuffer, type IrFunction, type IrInstr, type IrInstrCall, type IrValueId } from "../nodes.js";

export type GuessedKind = "number" | "string";
/** By the position of a parameter: what it seems to be. */
export type ParameterGuesses = ReadonlyMap<number, GuessedKind>;

/** A loop counts as this many passes, and a function that calls itself as this many calls. */
const REPEATED = 8;
/** The tests, weighted like that, that one at the entry has to replace to be worth a second version. */
const MIN_TESTS = 8;
/** The instructions of the greatest function worth a second version. */
const MAX_INSTRUCTIONS = 600;

const TESTS: ReadonlyMap<string, GuessedKind> = new Map([
  ["js.value.is_number", "number"],
  ["js.value.is_string", "string"],
]);

/** The functions worth a version of their own, with their guesses. `functions` are all of the program. */
export function parameterGuesses(functions: readonly IrFunction[]): ReadonlyMap<IrFunction, ParameterGuesses> {
  const uses = new Map(functions.filter(canHaveVersions).map((fn) => [fn, new ParameterUses(fn)]));
  const guesses = new Map<IrFunction, ParameterGuesses>();
  const known = new Map<IrUnitId, ParameterGuesses>();
  // A function that only hands a parameter on wants what the function that gets it wants.
  for (let before = -1; before !== known.size; ) {
    before = known.size;
    for (const [fn, ofFn] of uses) {
      const guess = known.has(fn.unitId) ? undefined : guessFrom(ofFn, known);
      if (!guess) continue;
      known.set(fn.unitId, guess);
      guesses.set(fn, guess);
    }
  }
  return guesses;
}

function canHaveVersions(fn: IrFunction): boolean {
  if (fn.asyncRuntime || fn.realmOfParameter !== undefined || suspendsFunction(fn)) return false;
  if (hasCountedStringAppend(fn) || !fn.params.some(({ type }) => isPlainCarrier(type))) return false;
  let size = 0;
  let isPlain = true;
  forEachBodyInstruction(fn, ({ kind }) => {
    size++;
    isPlain &&= kind !== "raw.wasm";
  });
  return isPlain && size <= MAX_INSTRUCTIONS;
}

function guessFrom(
  { tests, handedOn }: ParameterUses,
  known: ReadonlyMap<IrUnitId, ParameterGuesses>,
): ParameterGuesses | undefined {
  const weights = new Map([...tests].map(([position, byKind]) => [position, new Map(byKind)]));
  for (const { parameter, to, position, weight } of handedOn) {
    const kind = known.get(to)?.get(position);
    if (kind) add(weights, parameter, kind, weight);
  }
  const best = [...weights].map(([position, byKind]) => {
    const [first] = [...byKind].sort(([, a], [, b]) => b - a);
    return [position, ...first!] as const;
  });
  const saved = best.reduce((sum, [, , weight]) => sum + weight, 0);
  return saved >= MIN_TESTS ? new Map(best.map(([position, kind]) => [position, kind])) : undefined;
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
  private weight: number;

  constructor(fn: IrFunction) {
    fn.params.forEach(({ value, type }, position) => {
      if (isPlainCarrier(type)) this.origins.set(value, position);
    });
    let callsItself = false;
    forEachBodyInstruction(fn, (instr) => {
      if (instr.kind === "slot.write" && this.origins.has(instr.value))
        this.slots.set(instr.slotIndex, this.origins.get(instr.value)!);
      callsItself ||= calledUnit(instr) === fn.unitId;
    });
    this.weight = callsItself ? REPEATED : 1;
    for (const { instrs } of fn.blocks) instrs.forEach(this.visit);
  }

  private readonly visit = (instr: IrInstr): void => {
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
