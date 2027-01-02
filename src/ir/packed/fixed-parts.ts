// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9853) One number for all that an instruction says beside its operands, its nested buffers and its identity: kind,
 * types, names, constants. Two instructions with the same number and the same operands do the same, and what the passes
 * ask about an instruction is a look into a column.
 */
import { observedBound, type Bound } from "../analysis/observed-bound.js";
import { changesAnything, ownEffectsOf, stateSlotsOf, type IrEffects } from "../analysis/effects.js";
import type { IrMemory } from "../analysis/memory-kinds.js";
import { isFoldable, isNaNConstant } from "../analysis/operator-results.js";
import { asksKind } from "../analysis/runtime-operations.js";
import { mayAnswerRead } from "../analysis/stored-reads.js";
import type { IrMemoryKind } from "../core/call-effects.js";
import { isBufferList, kindNumber, operandFields, bufferFields, type BufferValue } from "../core/instruction-fields.js";
import { labelOf } from "../core/labels.js";
import { hasNestedBuffers, isBranch, isComparison, isLoop } from "../core/node-questions.js";
import { mapNestedBuffers, type IrConst, type IrInstr } from "../core/nodes.js";
import { containsDynamic, irTypeIsBoolean } from "../core/types.js";
import { Held, heldIn } from "./codes.js";
import { GrowingWords } from "./growing-words.js";
import { operationOf } from "./operations.js";
import { NONE } from "./packed-function.js";
import { ValueNumbers } from "./value-numbers.js";

export const NO_LABEL = -1;

/**
 * V8 tells the keys of a WeakMap apart by 21 bits. With more than 2 million keys a store takes 80 µs and not 1 (#11084),
 * so a full map is dropped: an instruction that it forgot is read again and has the same number.
 */
const MOST_REMEMBERED = 1_000_000;

/** What a fixed part says yes to. */
export const Part = {
  /** It runs even if nothing reads its result. */
  hasEffect: 1 << 0,
  /** It does more than answer a value or throw: it writes, jumps, touches a slot or makes an object. */
  isNoValue: 1 << 1,
  readsAnyMemory: 1 << 2,
  writesAnyMemory: 1 << 3,
  /**
   * A question about the kind of a value, or a conversion that emits nothing: a local for the answer costs as much, and
   * the passes behind the lowering look for them in front of the branch that asks (`number-regions.ts`,
   * `method-region.ts`, `bound-groups.ts`, `cold-branches.ts`).
   */
  staysAtItsUse: 1 << 4,
  holdsBuffers: 1 << 5,
  isLoop: 1 << 6,
  /** Each pass of the loop starts with its condition. */
  startsWithCondition: 1 << 7,
  hasLoopParams: 1 << 8,
  isIf: 1 << 9,
  /** An `if`, with a value or without one. */
  isBranch: 1 << 10,
  isBoolean: 1 << 11,
  isNaN: 1 << 12,
  isComparison: 1 << 13,
  isBreak: 1 << 14,
  /** It leaves the arm it stands in. */
  isJump: 1 << 15,
  /** A constant, or a text of the function's own (see `functionStage`). */
  isLiteral: 1 << 16,
  /** Literal operands may decide what it answers. */
  isFoldable: 1 << 17,
  /** A write that a read behind it may see, see `readAnsweredBy`. */
  mayAnswerRead: 1 << 18,
  mayThrow: 1 << 19,
  /** An operation of the JS dialect, which only the legalization knows. */
  isDynamicOperation: 1 << 20,
  /** It touches slots that it does not name. */
  hidesSlots: 1 << 21,
  /** It keeps something of its own in slots, see `stateSlotsOf`. */
  keepsState: 1 << 22,
  /** A type or a constant of it has the dynamic value in it. */
  namesDynamic: 1 << 23,
} as const;

const CONSTANTS: ReadonlyMap<IrConst["kind"] | undefined, number> = new Map([
  ["i32", Held.i32],
  ["i64", Held.i64],
  ["f64", Held.f64],
  ["bool", Held.truth],
  ["f32", Held.other],
]);

const JUMPS: ReadonlySet<IrInstr["kind"]> = new Set(["br.label", "early.return", "throw"]);

/** The identity of an instruction, which is no part of what it does. */
const IDENTITY: ReadonlySet<string> = new Set(["result", "site", "alloc"]);

/**
 * -0 and what is no number for JSON have texts of their own. A field that is missed here would merge two instructions
 * that differ, so all but the identity counts, also what does not matter.
 */
const jsonOf = (value: unknown): string =>
  JSON.stringify(value, (key, field: unknown) => {
    if (IDENTITY.has(key)) return undefined;
    if (typeof field === "bigint") return `bigint:${field}`;
    if (Object.is(field, -0)) return "-0";
    return typeof field === "number" && !Number.isFinite(field) ? String(field) : field;
  });

/** In the place of a value: there is one operand or one buffer, or a list of `count`. No value has such a number. */
const ONE = -1;
const listOf = (count: number): number => -2 - count;

// Only the exact JSON field order of a frozen class type can stand for another wrapper.
// Keep the usual textual comparison for independent shapes, including classes with the same id.
function classTypeShape(value: object): object | undefined {
  if (!("shape" in value) || !Object.isFrozen(value) || "toJSON" in value) return;
  const keys = Object.keys(value);
  if (keys.length !== 2 || keys[0] !== "kind" || keys[1] !== "shape") return;
  const shape = Object.getOwnPropertyDescriptor(value, "shape")?.value;
  if (
    Object.getOwnPropertyDescriptor(value, "kind")?.value === "class" &&
    shape &&
    typeof shape === "object" &&
    Object.isFrozen(shape)
  )
    return shape;
}

// Even a frozen wrapper around a frozen shape can contain mutable field lists.
// Check the graph on the first successful serialization, which already rules out cycles.
function fixedShapeData(value: unknown, seen: Set<object>): boolean {
  if (value === null || typeof value !== "object") return typeof value !== "function";
  if (seen.has(value)) return true;
  if (!Object.isFrozen(value) || "toJSON" in value) return false;
  seen.add(value);
  const keys = Object.keys(value);
  if (Array.isArray(value) && keys.length !== value.length) return false;
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field || !("value" in field) || !fixedShapeData(field.value, seen)) return false;
  }
  return true;
}

export class FixedParts {
  readonly flags = new GrowingWords();
  /** What it does, see `operation`. */
  readonly operation = new GrowingWords();
  /** The label of a loop or of a jump, or `NO_LABEL`. */
  readonly label = new GrowingWords();
  /** Which kinds of memory it reads and writes itself: from where on in `kinds`, and how many. */
  readonly reads = new GrowingWords();
  readonly readCount = new GrowingWords();
  readonly writes = new GrowingWords();
  readonly writeCount = new GrowingWords();
  readonly kinds = new GrowingWords();

  /** Its kind, and what its result is held in, see `codes.ts`. */
  readonly kind = new GrowingWords();
  readonly held = new GrowingWords();
  /** The slot that a `slot.read` or a `slot.write` names, or `NONE`. */
  readonly slot = new GrowingWords();
  /** What a number or a truth value that is a constant is held in, `Held.none` for any other instruction, and its value. */
  readonly constantIn = new GrowingWords();
  readonly #constant: (number | Bound)[] = [];

  constantOf(part: number): number {
    const value = this.#constant[part]!;
    return typeof value === "number" ? value : value.value;
  }

  /** How much is kept to tell the parts apart: characters of texts, and words. */
  size = 0;

  /** The numbers of up to `MOST_REMEMBERED` instructions, and how many there are. */
  #numbers = new WeakMap<IrInstr, number>();
  #remembered = 0;
  /** The part with the fields that the key lists: for each its name and its value, as numbers. */
  readonly #byFields = new ValueNumbers();
  /** The number of each name and of each value that is no object. */
  readonly #values = new Map<unknown, number>();
  readonly #byText = new Map<string, number>();
  /** Types and references are shared by many instructions, so each is written out once. */
  readonly #objects = new WeakMap<object, number>();
  /** Canonical class type wrappers share the text of their entire shape, including its parents. */
  readonly #classTypes = new WeakMap<object, number>();
  #valueCount = 0;
  readonly #kindNumbers = new Map<IrMemoryKind, number>();

  numberOf(instr: IrInstr): number {
    const known = this.#numbers.get(instr);
    if (known !== undefined) return known;
    const original = instr;
    if (observedBound && instr.kind === "const" && instr.value === observedBound.literal) {
      // Intern the same fields as an ordinary f64. The original object
      // remains in the IR and in the column used for numerical queries.
      observedBound.tables.add(this.#byText);
      instr = { ...instr, value: observedBound.plain };
    }
    const hasKey = this.#listFields(instr);
    let number = hasKey ? this.#byFields.find() : undefined;
    if (number === undefined) {
      number = this.#add(instr);
      if (hasKey) {
        this.#byFields.add(number);
        this.size += this.#byFields.key.length;
      }
    }
    this.remember(original, number);
    return number;
  }

  /** `instr` is another instruction with this number, so it need not be read again. */
  remember(instr: IrInstr, number: number): void {
    if (this.#remembered++ === MOST_REMEMBERED) {
      this.#numbers = new WeakMap();
      this.#remembered = 1;
    }
    this.#numbers.set(instr, number);
  }

  /** Makes the fields of `instr` the key of `#byFields`. False for data that refers to itself. */
  #listFields(instr: IrInstr): boolean {
    const { key } = this.#byFields;
    const operands = operandFields(instr.kind);
    const buffers = bufferFields(instr.kind);
    key.length = 0;
    try {
      for (const name in instr) {
        const field = (instr as unknown as Record<string, unknown>)[name];
        if (field === undefined || IDENTITY.has(name)) continue;
        key.push(this.#valueNumber(name));
        if (buffers.includes(name)) key.push(this.#aroundBuffer(name, field as BufferValue));
        else if (field === null || !operands.includes(name)) key.push(this.#valueNumber(field));
        else key.push(Array.isArray(field) ? listOf(field.length) : ONE);
      }
    } catch {
      return false;
    }
    return true;
  }

  #valueNumber(value: unknown): number {
    if (typeof value === "object" && value !== null) {
      let number = this.#objects.get(value);
      if (number === undefined) {
        const shape = classTypeShape(value);
        number = shape && this.#classTypes.get(shape);
        if (number === undefined) {
          number = this.#textNumber(jsonOf(value));
          if (shape && fixedShapeData(shape, new Set())) this.#classTypes.set(shape, number);
        }
        this.#objects.set(value, number);
      }
      return number;
    }
    // A map takes -0 for 0.
    if (Object.is(value, -0)) return this.#textNumber("-0");
    let number = this.#values.get(value);
    if (number === undefined) {
      this.#values.set(value, (number = this.#valueCount++));
      if (typeof value === "string") this.size += value.length;
    }
    return number;
  }

  #textNumber(text: string): number {
    let number = this.#byText.get(text);
    // A second object with this key may make two SSA values identical.
    if (number !== undefined && observedBound && text === observedBound.key) observedBound.required = true;
    if (number === undefined) {
      this.#byText.set(text, (number = this.#valueCount++));
      this.size += text.length;
    }
    return number;
  }

  /** What a field says around its buffers. How many instructions they hold changes. */
  #aroundBuffer(name: string, field: BufferValue): number {
    if (isBufferList(name, field)) return listOf(field.length);
    return "body" in field ? this.#textNumber(jsonOf({ ...field, body: undefined })) : ONE;
  }

  #add(instr: IrInstr): number {
    const effects = ownEffectsOf(instr);
    this.operation.push(operationOf(instr));
    this.label.push(labelOf(instr) ?? NO_LABEL);
    this.kind.push(kindNumber(instr.kind));
    this.held.push(heldIn(instr.resultType));
    this.slot.push(instr.kind === "slot.read" || instr.kind === "slot.write" ? instr.slotIndex : NONE);
    const constant = instr.kind === "const" ? instr.value : undefined;
    this.constantIn.push(CONSTANTS.get(constant?.kind) ?? Held.none);
    this.#constant.push(
      observedBound && constant === observedBound.plain
        ? observedBound.literal
        : constant && "value" in constant
          ? Number(constant.value)
          : NaN,
    );
    this.#list(effects.reads, this.reads, this.readCount);
    this.#list(effects.writes, this.writes, this.writeCount);
    return this.flags.push(flagsOf(instr, effects));
  }

  #list(memory: IrMemory, starts: GrowingWords, counts: GrowingWords): void {
    starts.push(this.kinds.length);
    counts.push(memory === "any" ? 0 : memory.size);
    if (memory === "any") return;
    for (const kind of memory) {
      let number = this.#kindNumbers.get(kind);
      if (number === undefined) this.#kindNumbers.set(kind, (number = this.#kindNumbers.size));
      this.kinds.push(number);
    }
  }
}

const PART_NAMES = Object.keys(Part) as (keyof typeof Part)[];

function flagsOf(instr: IrInstr, effects: IrEffects): number {
  const hasEffect = changesAnything(effects);
  const answers: { readonly [flag in keyof typeof Part]: boolean } = {
    hasEffect,
    isNoValue: changesAnything({ ...effects, throws: false }) || effects.creates || effects.readSlots.size > 0,
    readsAnyMemory: effects.reads === "any",
    writesAnyMemory: effects.writes === "any",
    staysAtItsUse: instr.kind === "coerce.to_externref" || asksKind(instr),
    holdsBuffers: hasNestedBuffers(instr),
    isLoop: isLoop(instr),
    startsWithCondition: instr.kind === "for.loop" || (instr.kind === "while.loop" && !instr.postCond),
    hasLoopParams: (instr.kind === "for.loop" || instr.kind === "while.loop") && instr.params !== undefined,
    isIf: instr.kind === "if",
    isBranch: isBranch(instr),
    isBoolean: instr.resultType !== null && irTypeIsBoolean(instr.resultType),
    isNaN: instr.kind === "const" && isNaNConstant(instr.value),
    isComparison: isComparison(instr),
    isBreak: instr.kind === "br.label" && instr.mode === "break",
    isJump: JUMPS.has(instr.kind),
    isLiteral: instr.kind === "const" || (instr.kind === "string.const" && !instr.message),
    isFoldable: isFoldable(instr),
    mayAnswerRead: mayAnswerRead(instr),
    mayThrow: effects.throws,
    hidesSlots: effects.allSlots,
    keepsState: stateSlotsOf(instr).length > 0,
    namesDynamic: containsDynamic(mapNestedBuffers(instr, () => [])),
    isDynamicOperation: instr.kind.startsWith("dyn."),
  };
  let flags = 0;
  for (const name of PART_NAMES) if (answers[name]) flags |= Part[name];
  return flags;
}
