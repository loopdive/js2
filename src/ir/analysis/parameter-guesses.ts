// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9569) Which kind a function seems to want for its parameters of unknown type, by what its body does with them:
 * `i < n` tests whether `n` is a number, and calls the general conversion where it is none.
 *
 * Code outside is taken to call a function as the code inside does: a kind that no call inside passes is no guess.
 */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { calledIntrinsic, isPlainCarrier } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrCall, IrInstrIntrinsic } from "../core/nodes.js";
import { Op } from "../packed/codes.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import { dividedParameters } from "./divided-parameters.js";

export type GuessedKind = "number" | "string";
/** By the position of a parameter: what it seems to be. */
export type ParameterGuesses = ReadonlyMap<number, GuessedKind>;
/** By function and position: whether a call inside the program may pass a value of the kind. Without calls all may be. */
export type PassedKinds = ReadonlyMap<IrUnitId, ReadonlyMap<number, ReadonlySet<string>>>;

/** What the calls inside the program show. */
export interface CallsInside {
  readonly passed: PassedKinds;
  /** By function: the positions of the values whose kind is known in a loop that calls it. */
  readonly knownInLoops: ReadonlyMap<IrUnitId, ReadonlySet<number>>;
  /** The functions that call themselves. */
  readonly recursive: ReadonlySet<IrUnitId>;
}

/** A loop counts as this many passes, and a function as this many calls if it or a loop calls it again. */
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
  { passed, knownInLoops, recursive }: CallsInside,
): ReadonlyMap<IrFunction, ParameterGuesses> {
  const uses = new Map(
    functions.map((fn) => {
      const isRepeated = (position: number) =>
        recursive.has(fn.unitId) || knownInLoops.get(fn.unitId)?.has(position) === true;
      return [fn, new ParameterUses(fn, isRepeated)];
    }),
  );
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
  uses: ParameterUses,
  known: ReadonlyMap<IrUnitId, ParameterGuesses>,
  passed: ReadonlyMap<number, ReadonlySet<string>> | undefined,
): ParameterGuesses | undefined {
  const { tests, handedOn } = uses;
  const weights = new Map([...tests].map(([position, byKind]) => [position, new Map(byKind)]));
  for (const { parameter, to, position, weight } of handedOn) {
    const kind = known.get(to)?.get(position);
    if (kind) add(weights, parameter, kind, weight);
  }
  for (const [position, byKind] of weights) {
    // What takes the elements of a list or a text by index has a guess of its own, which says nothing about this one.
    if (tests.has(position) && !uses.isText(position)) byKind.delete("string");
    for (const kind of byKind.keys()) if (passed?.get(position)?.has(kind) === false) byKind.delete(kind);
    if (byKind.size === 0) weights.delete(position);
  }
  const best = [...weights].flatMap(([position, byKind]) => {
    const [kind, weight] = [...byKind].sort(([, a], [, b]) => b - a)[0]!;
    return weight > (uses.classTests.get(position) ?? 0) ? [[position, kind, weight] as const] : [];
  });
  // A list and a text are read alike by an index. One wrong guess would cost the others their version.
  const sure = best.filter(([position, kind]) => kind !== "string" || uses.isText(position));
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
  /** (#10811) How often it asks for a class instead: what it does with an instance then outweighs a test behind that. */
  readonly classTests = new Map<number, number>();
  readonly #packed: PackedFunction;
  /** The parameter that a value is, or was when a local variable got it, or `NONE`. */
  readonly #origins: Int32Array;
  /** The same for each slot. */
  readonly #slots: Int32Array;
  /** The parameter that a condition tests, or `NONE`, and those whose test failed on the way here. */
  readonly #testedBy: Int32Array;
  readonly #failed: number[] = [];
  /** The parameter that a value is the text of, or `NONE`. */
  readonly #texts: Int32Array;
  /** The parameters whose text is good for more than its length. */
  readonly #asText = new Set<number>();
  readonly #asArray = new Set<number>();
  /** (#10710) The conditions of numbers that only make an index: a box answers that from the integer in it, without an f64. */
  readonly #forIndexes: ReadonlySet<number>;
  #weight = 1;

  constructor(
    fn: IrFunction,
    /** (#10710) A test at the entry leaves a loop only where the loop knows the answer. Otherwise it is one test more. */
    private readonly isRepeated: (position: number) => boolean,
  ) {
    const packed = readingOf(fn);
    this.#packed = packed;
    const range = Math.max(packed.valueRange, packed.valueCount);
    this.#origins = new Int32Array(range).fill(NONE);
    this.#testedBy = new Int32Array(range).fill(NONE);
    this.#texts = new Int32Array(range).fill(NONE);
    this.#slots = new Int32Array(fn.slots?.length ?? 0).fill(NONE);
    fn.params.forEach(({ value, type }, position) => {
      if (isPlainCarrier(type)) this.#origins[value] = position;
    });
    for (const instr of packed.inOrder()) {
      const source = packed.sources[instr]!;
      if (source.kind === "slot.write" && this.#origins[source.value] !== NONE)
        this.#slots[source.slotIndex] = this.#origins[source.value]!;
    }
    this.#forIndexes = indexConditions(packed);
    for (let block = 0; block < packed.blockCount; block++) this.#visitBuffer(packed.blockFirst[block]!);
    this.#noteDivisions(fn);
  }

  /** A number that a loop divides is worth a guess even if it is tested once only: its version gets one for int32s (#9639). */
  #noteDivisions(fn: IrFunction): void {
    const numbers = [...this.tests].filter(([, byKind]) => byKind.has("number"));
    if (numbers.length === 0) return;
    const divided = dividedParameters(fn);
    for (const [position] of numbers) if (divided.has(position)) add(this.tests, position, "number", MIN_TESTS);
  }

  /** The read of a field asks for a string too, and an array has a length and elements as a string has characters. */
  isText(parameter: number): boolean {
    return this.#asText.has(parameter) && !this.#asArray.has(parameter);
  }

  #weightOf(parameter: number): number {
    return this.isRepeated(parameter) ? this.#weight * REPEATED : this.#weight;
  }

  #visitBuffer(first: number): void {
    for (let instr = first; instr !== NONE; instr = this.#packed.next[instr]!) this.#visit(instr);
  }

  #visit(instr: number): void {
    const packed = this.#packed;
    const source = packed.sources[instr]!;
    this.#noteText(instr, source);
    if (source.kind === "slot.read") this.#origins[source.result!] = this.#slots[source.slotIndex]!;
    else if (source.kind === "coerce.to_externref") this.#origins[source.result!] = this.#origins[source.value]!;
    else if (source.kind === "intrinsic") this.#noteTest(source);
    else if (source.kind === "call") this.#noteCall(source);
    else if (source.kind === "class.instanceof") this.#noteClassTest(this.#origins[source.value]!);
    if (packed.flagsOf(instr) & Part.isBranch) {
      this.#visitBuffer(packed.bufferOf(instr, 0));
      const tested = this.#testedBy[packed.operandOf(instr, 0)]!;
      if (tested !== NONE) this.#failed.push(tested);
      this.#visitBuffer(packed.bufferOf(instr, 1));
      if (tested !== NONE) this.#failed.pop();
      return;
    }
    const outside = this.#weight;
    if (packed.flagsOf(instr) & Part.isLoop) this.#weight *= REPEATED;
    for (let place = 0; place < packed.bufferCount[instr]!; place++) this.#visitBuffer(packed.bufferOf(instr, place));
    this.#weight = outside;
  }

  #noteTest({ id, args, result }: IrInstrIntrinsic): void {
    // A numeric version takes an f64. Count the unboxes it saves as well as the kind tests.
    // Unboxing a proven number alone is no reason to guess its kind.
    if (id === "js.number.unbox") {
      const parameter = this.#origins[args[0]!]!;
      if (this.tests.get(parameter)?.has("number")) add(this.tests, parameter, "number", this.#weightOf(parameter));
      return;
    }
    const kind = TESTS.get(id);
    const parameter = kind ? this.#origins[args[0]!]! : NONE;
    if (parameter === NONE) return;
    this.#testedBy[result!] = parameter;
    if (!this.#failed.includes(parameter) && !this.#forIndexes.has(result!))
      add(this.tests, parameter, kind!, this.#weightOf(parameter));
  }

  #noteClassTest(parameter: number): void {
    if (parameter !== NONE)
      this.classTests.set(parameter, (this.classTests.get(parameter) ?? 0) + this.#weightOf(parameter));
  }

  #noteText(instr: number, source: IrInstr): void {
    if (source.kind === "intrinsic" && source.id === "js.value.as_string")
      this.#texts[source.result!] = this.#origins[source.args[0]!]!;
    if (source.kind !== "string.len")
      for (let place = 0; place < this.#packed.useCount[instr]!; place++) {
        const text = this.#texts[this.#packed.operandOf(instr, place)]!;
        if (text !== NONE) this.#asText.add(text);
      }
    if (source.kind !== "call" || calledIntrinsic(source) !== "js.object.dense-length") return;
    const array = this.#origins[source.args[0]!]!;
    // Behind a failed test for a string, a plain read of `length` asks this too (#10877).
    if (array !== NONE && !this.#failed.includes(array)) this.#asArray.add(array);
  }

  #noteCall(call: IrInstrCall): void {
    const to = calledUnit(call);
    if (to === undefined) return;
    call.args.forEach((value, position) => {
      const parameter = this.#origins[value]!;
      if (parameter !== NONE && !this.#failed.includes(parameter))
        this.handedOn.push({ parameter, to, position, weight: this.#weightOf(parameter) });
    });
  }
}

/** The conditions of the `if`s whose value is only rounded to an i32. */
function indexConditions(packed: PackedFunction): ReadonlySet<number> {
  const order = packed.inOrder();
  const otherUses = new Uint8Array(packed.valueRange);
  const rounded = new Uint8Array(packed.valueRange);
  const noteUses = (start: number, count: number) => {
    for (const value of packed.operands.subarray(start, start + count)) otherUses[value] = 1;
  };
  for (const instr of order)
    if (packed.operationOf(instr) === Op["i32.trunc_sat_f64_s"]) rounded[packed.operandOf(instr, 0)] = 1;
    else noteUses(packed.uses[instr]!, packed.useCount[instr]!);
  for (let block = 0; block < packed.blockCount; block++)
    noteUses(packed.blockUses[block]!, packed.blockUseCount[block]!);
  const conditions = new Set<number>();
  for (const instr of order) {
    const value = packed.result[instr]!;
    if (packed.flagsOf(instr) & Part.isIf && value !== NONE && rounded[value] && !otherUses[value])
      conditions.add(packed.operandOf(instr, 0));
  }
  return conditions;
}

/** The function of the program that `instr` calls. */
export const calledUnit = (instr: IrInstr): IrUnitId | undefined =>
  instr.kind === "call" && instr.target.binding.kind === "unit" ? instr.target.binding.unitId : undefined;

/** Whether `fn` has a direct call of a function that is one of those asked for. */
export function calls(fn: IrFunction, isCallee: (unitId: IrUnitId) => boolean): boolean {
  const packed = readingOf(fn);
  for (const instr of packed.inOrder()) {
    const callee = calledUnit(packed.sources[instr]!);
    if (callee !== undefined && isCallee(callee)) return true;
  }
  return false;
}
