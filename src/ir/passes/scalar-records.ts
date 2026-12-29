// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8530) An object literal that never leaves its function is not created: its fields become values and slots.
 *
 * {@link recordUse} admits reads and writes of existing data fields, kind questions and verified counts of truthy
 * fields. A count also requires a pristine realm root. Any use that could expose the object, change its shape,
 * compare its identity or invoke user code keeps it intact.
 */
import { calledUnit } from "../analysis/parameter-guesses.js";
import type { IrUnitId } from "../identity.js";
import { countFields } from "./count-fields.js";
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { calledIntrinsic, isKindQuestion, suspendsFunction } from "../core/node-questions.js";
import type { AllocSiteId, IrFunction, IrInstr, IrSlotDef, IrValueId } from "../core/nodes.js";
import { writeSlot } from "../core/statements.js";
import { readInstruction } from "../packed/buffer-writer.js";
import { changeFunction, dropInstruction, followed, renameEverywhere, rewriteInstructions } from "../packed/edits.js";
import { Kind } from "../packed/codes.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { placesOf, type Places } from "../packed/places.js";
import { onPacked, readingOf } from "../packed/reading.js";

/** Instructions are rows. */
interface RecordLiteral {
  readonly creation: number;
  /** The object and its plain copies, with the instruction that makes each. */
  readonly holders: ReadonlyMap<number, number>;
  /** Each definition of the literal, with the key it defines. */
  readonly definitions: ReadonlyMap<number, string>;
  /** Everything else that is done with a holder. */
  readonly uses: readonly number[];
}

type RecordAccess = { readonly kind: "read" | "write"; readonly key: string };
type RecordUse = RecordAccess | { readonly kind: "question" } | { readonly kind: "count" };

/** The instructions that make an object literal or one of the `callbacks`. */
function creationsIn(packed: PackedFunction, callbacks: ReadonlySet<AllocSiteId> | undefined): readonly number[] {
  const creations: number[] = [];
  for (const instr of packed.inOrder()) {
    const source = packed.sources[instr]!;
    if (source.kind === "closure.new" ? source.alloc !== undefined && callbacks?.has(source.alloc) : isLiteral(source))
      creations.push(instr);
  }
  return creations;
}

const isLiteral = (instr: IrInstr): boolean => calledIntrinsic(instr) === "js.object.create-default";

/** Where values come from and go to, for one round. The columns by value or by row stay as the function was then. */
class FunctionFacts {
  /** By value: the instruction that answers it. */
  readonly #definition: Int32Array;
  /** By value: the place of its first use in `operands`; by place: that of the next use of the same value. */
  readonly #firstUse: Int32Array;
  readonly #nextUse: Int32Array;
  /** By place in `operands`: whose operand it is. */
  readonly #user: Int32Array;
  /** By value: whether a terminator uses it. */
  readonly #leaves: Uint8Array;
  readonly places: Places;

  constructor(
    readonly packed: PackedFunction,
    readonly counters?: ReadonlySet<IrUnitId>,
  ) {
    const { operands, result, uses, useCount } = packed;
    this.#definition = new Int32Array(packed.valueRange).fill(NONE);
    this.#firstUse = new Int32Array(packed.valueRange).fill(NONE);
    this.#nextUse = new Int32Array(packed.operandCount);
    this.#user = new Int32Array(packed.operandCount);
    this.#leaves = new Uint8Array(packed.valueRange);
    this.places = placesOf(packed);
    const { rows } = this.places;
    // Backwards, so that the first use comes first in the list of its value.
    for (let at = rows.length - 1; at >= 0; at--) {
      const instr = rows[at]!;
      if (result[instr] !== NONE) this.#definition[result[instr]!] = instr;
      for (let use = uses[instr]! + useCount[instr]! - 1; use >= uses[instr]!; use--) {
        const value = operands[use]!;
        this.#user[use] = instr;
        this.#nextUse[use] = this.#firstUse[value]!;
        this.#firstUse[value] = use;
      }
    }
    packed.forEachTerminatorUse((value) => (this.#leaves[value] = 1));
  }

  /** The instructions that use `value`, in program order. */
  usersOf(value: number): readonly number[] {
    const users: number[] = [];
    for (let use = this.#firstUse[value]!; use !== NONE; use = this.#nextUse[use]!)
      if (users.at(-1) !== this.#user[use]) users.push(this.#user[use]!);
    return users;
  }

  leaves(holders: ReadonlyMap<number, number>): boolean {
    for (const value of holders.keys()) if (this.#leaves[value]) return true;
    return false;
  }

  stringOf(value: number): string | undefined {
    let definition = this.#definition[value]!;
    while (definition !== NONE && this.packed.operationOf(definition) === Kind["coerce.to_externref"])
      definition = this.#definition[this.packed.operandOf(definition, 0)]!;
    const source = this.packed.sources[definition];
    return source?.kind === "string.const" ? source.value : undefined;
  }

  isFullDataWord(value: number): boolean {
    const source = this.packed.sources[this.#definition[value]!];
    return source?.kind === "const" && source.value.kind === "f64" && source.value.value === FULL_DATA_DESCRIPTOR;
  }
}

function literalUses(creation: number, facts: FunctionFacts) {
  const { packed } = facts;
  const holders = new Map([[packed.result[creation]!, creation]]);
  const uses: number[] = [];
  // The map grows while it is walked: a copy is a holder, too.
  for (const holder of holders.keys())
    for (const user of facts.usersOf(holder)) {
      if (packed.operationOf(user) === Kind["coerce.to_externref"]) holders.set(packed.result[user]!, user);
      else uses.push(user);
    }
  return { holders, uses };
}

/** The fields are the definitions that precede every other use of the object. */
function readLiteral(creation: number, facts: FunctionFacts): RecordLiteral {
  const {
    packed,
    places: { order, buffer },
  } = facts;
  const { holders, uses } = literalUses(creation, facts);
  uses.sort((left, right) => order[left]! - order[right]!);
  const definitions = new Map<number, string>();
  for (const instr of uses) {
    if (buffer[instr] !== buffer[creation]) break;
    if (calledIntrinsic(packed.sources[instr]!) !== "js.object.define-data") break;
    const name = facts.stringOf(packed.operandOf(instr, 1));
    if (name === undefined || !holders.has(packed.operandOf(instr, 0)) || holders.has(packed.operandOf(instr, 2)))
      break;
    if (!facts.isFullDataWord(packed.operandOf(instr, 3))) break;
    definitions.set(instr, name);
  }
  return { creation, holders, definitions, uses: uses.filter((instr) => !definitions.has(instr)) };
}

/** Once calls are copied, only optional-call tests and the function's own
 * initializer may remain. Let ordinary DCE retire the unused closure and casts. */
function discardInitialization(creation: number, facts: FunctionFacts, rewrite: RecordRewrite): void {
  const { packed } = facts;
  const { holders, uses } = literalUses(creation, facts);
  if (facts.leaves(holders)) return;
  const isInitialization = (use: number): boolean =>
    calledIntrinsic(packed.sources[use]!) === "js.object.init-function" &&
    packed.result[use] === NONE &&
    holders.has(packed.operandOf(use, 0)) &&
    !hasHolder(packed, use, 1, packed.useCount[use]!, holders);
  if (!uses.every((use) => isInitialization(use) || isKindQuestion(packed.sources[use]!))) return;
  for (const use of uses) {
    const source = packed.sources[use]!;
    const callable = source.kind === "intrinsic" && source.id === "js.value.is_function";
    if (source.kind === "call") rewrite.replace(use);
    else rewrite.replace(use, bitConst(source, callable ? 1 : 0));
  }
}

/** Whether one of the operands of `instr` from place `start` up to `end` is a holder. */
function hasHolder(
  packed: PackedFunction,
  instr: number,
  start: number,
  end: number,
  holders: ReadonlyMap<number, number>,
): boolean {
  for (let place = start; place < end; place++) if (holders.has(packed.operandOf(instr, place))) return true;
  return false;
}

function recordUse(instr: number, holders: RecordLiteral["holders"], facts: FunctionFacts): RecordUse | undefined {
  const { packed } = facts;
  const source = packed.sources[instr]!;
  if (
    facts.counters?.size &&
    source.kind === "call" &&
    packed.useCount[instr] === 1 &&
    source.resultType?.kind === "val" &&
    source.resultType.val.kind === "f64"
  ) {
    const unit = calledUnit(source);
    if (unit && facts.counters.has(unit)) return { kind: "count" };
  }
  if (isKindQuestion(source)) return { kind: "question" };
  const feature = calledIntrinsic(source);
  if (feature !== "js.object.get" && feature !== "js.object.set") return undefined;
  const receiver = packed.useCount[instr]! - 1;
  const key = facts.stringOf(packed.operandOf(instr, 1));
  if (key === undefined || !holders.has(packed.operandOf(instr, 0)) || !holders.has(packed.operandOf(instr, receiver)))
    return undefined;
  if (hasHolder(packed, instr, 2, receiver, holders)) return undefined;
  return { kind: feature === "js.object.get" ? "read" : "write", key };
}

/** Every use of the literal outside its own definitions, or `undefined` if one of them needs the object. */
function replaceableUses(literal: RecordLiteral, facts: FunctionFacts): Map<number, RecordUse> | undefined {
  if (facts.leaves(literal.holders)) return undefined;
  const uses = new Map<number, RecordUse>();
  const keys = new Set(literal.definitions.values());
  for (const user of literal.uses) {
    const use = recordUse(user, literal.holders, facts);
    if (!use || ("key" in use && !keys.has(use.key))) return undefined;
    if (use.kind === "count" && keys.size > 8) return undefined;
    uses.set(user, use);
  }
  return uses;
}

/** The rewrite of one round: what stands in place of an instruction, and which value stands for another. */
class RecordRewrite {
  readonly #replacement = new Map<number, readonly number[]>();
  readonly #renamed = new Map<number, number>();
  readonly #gone: number[] = [];
  readonly #slots: IrSlotDef[];

  constructor(private readonly packed: PackedFunction) {
    this.#slots = [...(packed.fn.slots ?? [])];
  }

  get isEmpty(): boolean {
    return this.#replacement.size === 0;
  }

  /** `instr` is gone, and `objects` are in its place. */
  replace(instr: number, ...objects: readonly IrInstr[]): void {
    this.move(
      instr,
      objects.map((object) => readInstruction(this.packed, object)),
    );
    this.#gone.push(instr);
  }

  /** The instructions `others` stand where `instr` did. */
  move(instr: number, others: readonly number[]): void {
    this.#replacement.set(instr, others);
  }

  replaceLiteral(literal: RecordLiteral, uses: ReadonlyMap<number, RecordUse>): void {
    const written = new Set([...uses.values()].flatMap((use) => (use.kind === "write" ? [use.key] : [])));
    const slotOf = new Map([...written].map((key) => [key, this.#newSlot(key)]));
    const fieldValue = new Map<string, number>();
    for (const maker of literal.holders.values()) this.replace(maker);
    for (const [definition, key] of literal.definitions) {
      const value = this.packed.operandOf(definition, 2);
      fieldValue.set(key, value);
      const slotIndex = slotOf.get(key);
      if (slotIndex === undefined) this.replace(definition);
      else this.replace(definition, writeSlot(slotIndex, value as IrValueId));
    }
    for (const [instr, use] of uses) {
      if (use.kind === "question") this.replace(instr, bitConst(this.packed.sources[instr]!, 0));
      else if (use.kind === "count")
        this.replace(instr, ...countFields(this.packed, this.packed.sources[instr]!, slotOf, fieldValue));
      else this.#replaceAccess(instr, use, slotOf.get(use.key), fieldValue);
    }
  }

  #replaceAccess(
    instr: number,
    use: RecordAccess,
    slotIndex: number | undefined,
    fieldValue: ReadonlyMap<string, number>,
  ): void {
    const source = this.packed.sources[instr]!;
    const { result, resultType } = source;
    if (slotIndex === undefined) {
      this.replace(instr);
      this.#renamed.set(result!, fieldValue.get(use.key)!);
    } else if (use.kind === "read") {
      this.replace(instr, { kind: "slot.read", slotIndex, result, resultType });
    } else {
      // [[Set]] of a writable own data property succeeds.
      const succeeded = result === null ? [] : [bitConst(source, 1)];
      this.replace(instr, writeSlot(slotIndex, this.packed.operandOf(instr, 2) as IrValueId), ...succeeded);
    }
  }

  #newSlot(key: string): number {
    const index = this.#slots.length;
    this.#slots.push({ index, name: key, type: { kind: "externref" } });
    return index;
  }

  apply(): void {
    const { packed } = this;
    rewriteInstructions(packed, (instr, out) => {
      for (const each of this.#replacement.get(instr) ?? [instr]) out.add(each);
    });
    for (const instr of this.#gone) dropInstruction(packed, instr, undefined);
    // A field may hold what a read of another record answered.
    renameEverywhere(packed, followed(this.#renamed));
    if (this.#slots.length > 0) changeFunction(packed, { slots: this.#slots });
  }
}

function bitConst(instr: IrInstr, value: number): IrInstr {
  return { kind: "const", value: { kind: "i32", value }, result: instr.result, resultType: instr.resultType };
}

/**
 * A returned or passed literal still needs an object. Leave all its computations
 * in order and put the allocation with the definitions, where the table planner
 * can see them. A plain own definition on an unobserved, extensible literal
 * cannot call a setter. Nothing can see a partially built object on a throw.
 */
function delayLiteral({ creation, definitions }: RecordLiteral, facts: FunctionFacts, rewrite: RecordRewrite): void {
  const {
    packed,
    places: { order },
  } = facts;
  const object = packed.result[creation]!;
  const rows = [...definitions.keys()];
  const last = rows.at(-1)!;
  if (rows.some((row) => packed.result[row] !== NONE || packed.operandOf(row, 0) !== object)) return;
  const end = order[last]!;
  if (end === order[creation]! + rows.length) return;
  // Even an alias before the last definition would lose dominance. Include
  // uses in nested arms, not just instructions in the literal's buffer.
  if (facts.usersOf(object).some((use) => !definitions.has(use) && order[use]! < end)) return;
  rewrite.move(creation, []);
  for (const row of rows) rewrite.move(row, []);
  rewrite.move(last, [creation, ...rows]);
}

export function scalarizeRecords(
  fn: IrFunction,
  groupDefinitions = false,
  callbacks?: ReadonlySet<AllocSiteId>,
  counters?: ReadonlySet<IrUnitId>,
): IrFunction {
  if (suspendsFunction(fn) || creationsIn(readingOf(fn), callbacks).length === 0) return fn;
  return onPacked(fn, (packed) => {
    let changed = false;
    // A literal in a field of another one is free of it once the outer one is gone.
    while (replaceRecords(packed, groupDefinitions, callbacks, counters)) changed = true;
    return changed;
  });
}

/** One round. Answers whether another one may find more. */
function replaceRecords(
  packed: PackedFunction,
  groupDefinitions: boolean,
  callbacks: ReadonlySet<AllocSiteId> | undefined,
  counters?: ReadonlySet<IrUnitId>,
): boolean {
  const facts = new FunctionFacts(packed, counters);
  const rewrite = new RecordRewrite(packed);
  const pending: RecordLiteral[] = [];
  for (const creation of creationsIn(packed, callbacks)) {
    if (!isLiteral(packed.sources[creation]!)) {
      discardInitialization(creation, facts, rewrite);
      continue;
    }
    const literal = readLiteral(creation, facts);
    const uses = replaceableUses(literal, facts);
    if (uses) rewrite.replaceLiteral(literal, uses);
    else if (groupDefinitions && literal.definitions.size) pending.push(literal);
  }
  if (rewrite.isEmpty) {
    // In nested buffers an early break or a caught throw could skip the new allocation site.
    for (const literal of pending)
      if (facts.places.around[literal.creation] === NONE) delayLiteral(literal, facts, rewrite);
  }
  if (rewrite.isEmpty) return false;
  rewrite.apply();
  return true;
}
