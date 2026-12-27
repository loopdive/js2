// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9853) One number for all that an instruction says beside its operands, its nested buffers and its identity: kind,
 * types, names, constants. Two instructions with the same number and the same operands do the same, and what the passes
 * ask about an instruction is a look into a column.
 */
import { changesAnything, ownEffectsOf, stateSlotsOf, type IrEffects } from "../analysis/effects.js";
import type { IrMemory, IrMemoryKind } from "../analysis/memory-kinds.js";
import { isFoldable, isNaNConstant } from "../analysis/operator-results.js";
import { asksKind } from "../analysis/runtime-operations.js";
import { mayAnswerRead } from "../analysis/stored-reads.js";
import { isBufferList, operandFields, bufferFields, type BufferValue } from "../core/instruction-fields.js";
import { labelOf } from "../core/labels.js";
import { hasNestedBuffers, isBranch, isComparison, isLoop } from "../core/node-questions.js";
import type { IrConst, IrInstr } from "../core/nodes.js";
import { irTypeIsBoolean } from "../core/types.js";
import { Held, heldIn, Kind, NOTHING, Op } from "./codes.js";
import { GrowingWords } from "./growing-words.js";

export const NO_LABEL = -1;

/** What a fixed part says yes to. */
export const Part = {
  /** It runs even if nothing reads its result. */
  hasEffect: 1 << 0,
  /** It does more than answer a value: it writes, jumps, may throw, touches a slot or makes an object. */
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
  /** It touches slots that it does not name. */
  hidesSlots: 1 << 21,
  /** It keeps something of its own in slots, see `stateSlotsOf`. */
  keepsState: 1 << 22,
  /** It answers a number that `WideValues` could let through as an i64. */
  mayAnswerWide: 1 << 23,
} as const;

const WIDE_OPERATORS: ReadonlySet<string> = new Set([
  ...["f64.add", "f64.sub", "f64.mul", "f64.trunc", "f64.floor", "f64.ceil", "i64.trunc_f64_s"],
]);

const mayAnswerWide = (instr: IrInstr): boolean =>
  instr.kind === "unary" || instr.kind === "binary"
    ? WIDE_OPERATORS.has(instr.op)
    : (instr.kind === "if" || instr.kind === "select") && heldIn(instr.resultType) === Held.f64;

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

export class FixedParts {
  readonly flags = new GrowingWords();
  /** The label of a loop or of a jump, or `NO_LABEL`. */
  readonly label = new GrowingWords();
  /** Which kinds of memory it reads and writes itself: from where on in `kinds`, and how many. */
  readonly reads = new GrowingWords();
  readonly readCount = new GrowingWords();
  readonly writes = new GrowingWords();
  readonly writeCount = new GrowingWords();
  readonly kinds = new GrowingWords();

  /** What it is, see `codes.ts`: its kind, its operator, and what its result is held in. */
  readonly kind = new GrowingWords();
  readonly operator = new GrowingWords();
  readonly held = new GrowingWords();
  /** The slot that a `slot.read` or a `slot.write` names. */
  readonly slot = new GrowingWords();
  /** What a number or a truth value that is a constant is held in, `Held.none` for any other instruction, and its value. */
  readonly constantIn = new GrowingWords();
  readonly constant: number[] = [];

  /** How many characters the texts have that tell the parts apart. */
  textLength = 0;

  readonly #numbers = new WeakMap<IrInstr, number>();
  readonly #byText = new Map<string, number>();
  readonly #kindNumbers = new Map<IrMemoryKind, number>();
  /** Types and references are shared by many instructions, so each is written out once. */
  readonly #objects = new WeakMap<object, string>();

  numberOf(instr: IrInstr): number {
    const known = this.#numbers.get(instr);
    if (known !== undefined) return known;
    const text = this.#textOf(instr);
    let number = text === undefined ? undefined : this.#byText.get(text);
    if (number === undefined) {
      number = this.#add(instr);
      if (text !== undefined) {
        this.#byText.set(text, number);
        this.textLength += text.length;
      }
    }
    this.#numbers.set(instr, number);
    return number;
  }

  /** `instr` is another instruction with this number, so it need not be read again. */
  remember(instr: IrInstr, number: number): void {
    this.#numbers.set(instr, number);
  }

  /** Each field with its length in front, so that no text runs into the next. Undefined for data that refers to itself. */
  #textOf(instr: IrInstr): string | undefined {
    const operands = operandFields(instr.kind);
    const buffers = bufferFields(instr.kind);
    let text = "";
    try {
      for (const name in instr) {
        const field = (instr as unknown as Record<string, unknown>)[name];
        if (field === undefined || IDENTITY.has(name)) continue;
        let part: string;
        if (buffers.includes(name)) part = this.#aroundBuffer(name, field as BufferValue);
        else if (field === null || !operands.includes(name)) part = this.#fieldText(field);
        else part = Array.isArray(field) ? `#${field.length}` : "#";
        text += `${name}:${part.length}:${part}`;
      }
    } catch {
      return undefined;
    }
    return text;
  }

  #fieldText(field: unknown): string {
    if (typeof field === "string") return `"${field}`;
    if (typeof field !== "object" || field === null) return jsonOf(field) + typeof field;
    let text = this.#objects.get(field);
    if (text === undefined) this.#objects.set(field, (text = jsonOf(field)));
    return text;
  }

  /** What a field says around its buffers. How many instructions they hold changes. */
  #aroundBuffer(name: string, field: BufferValue): string {
    if (isBufferList(name, field)) return `@${field.length}`;
    return "body" in field ? jsonOf({ ...field, body: undefined }) : "@";
  }

  #add(instr: IrInstr): number {
    const effects = ownEffectsOf(instr);
    this.label.push(labelOf(instr) ?? NO_LABEL);
    this.kind.push(Kind[instr.kind]);
    this.operator.push(instr.kind === "unary" || instr.kind === "binary" ? Op[instr.op] : NOTHING);
    this.held.push(heldIn(instr.resultType));
    this.slot.push(instr.kind === "slot.read" || instr.kind === "slot.write" ? instr.slotIndex : NOTHING);
    const constant = instr.kind === "const" ? instr.value : undefined;
    this.constantIn.push(CONSTANTS.get(constant?.kind) ?? Held.none);
    this.constant.push(constant && "value" in constant ? Number(constant.value) : NaN);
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

function flagsOf(instr: IrInstr, effects: IrEffects): number {
  const hasEffect = changesAnything(effects);
  const answers: { readonly [flag in keyof typeof Part]: boolean } = {
    hasEffect,
    isNoValue: hasEffect || effects.creates || effects.readSlots.size > 0,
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
    hidesSlots: effects.allSlots,
    keepsState: stateSlotsOf(instr).length > 0,
    mayAnswerWide: mayAnswerWide(instr),
  };
  let flags = 0;
  for (const name of Object.keys(Part) as (keyof typeof Part)[]) if (answers[name]) flags |= Part[name];
  return flags;
}
