// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9120) Moves what takes time and has the same result in every pass of a loop in front of it:
 *
 *     for (; i < size; ) sum += Math.sin(k + 1) * i;
 *     →   n = size; r = 0 < n ? Math.sin(k + 1) : 0; for (; i < n; ) sum += r * i;
 *
 * The first thing a loop does runs in any case, so a read that could fail may move from there. From elsewhere only a read
 * moves that cannot fail, because the loop may end before it, and costly calls move together with the question
 * whether the loop runs at all (the native number formatter has no observable effects). What only one arm
 * of a branch needs stays there. Cheap arithmetic is copied for what moves, and stays otherwise: engines move it on their
 * own, and in front of the loop each result would need a local.
 */
import { writesMemory, type IrEffects } from "../analysis/effects.js";
import { memoryOverlaps } from "../analysis/memory-kinds.js";
import { isIrLoop, type IrLoop } from "../analysis/slot-ssa.js";
import { mayTrap, neverFails, receiverOf, type Definitions } from "../analysis/speculation.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { IR_ASYNC_NUMBER_TO_STRING_FN } from "../core/async-callables.js";
import { calledIntrinsic, suspendsFunction } from "../core/node-questions.js";
import { asValueId, directUses, type IrConst, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { isWordOperator } from "../core/number-operators.js";
import { asVal, type IrType } from "../core/types.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { dropInstruction, rewriteBuffer, rewriteInstructions } from "../packed/edits.js";
import { operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { effectsIn } from "../packed/row-effects.js";
import { renameDirectOperands } from "./inline-small.js";
import { flattenChoice, reuseStringBounds } from "./read-flat-strings.js";

/** An unsigned comparison, which is how a string's bound is tested. */
const IS_BELOW = operation("i32.lt_u");

function zeroOf(type: IrType): IrConst {
  // A string from the skipped arm has no readers. A typed null needs no new allocation site in a stored function.
  if (type.kind === "string") return { kind: "null", ty: type };
  const kind = asVal(type)?.kind;
  if (kind === "i64") return { kind, value: 0n };
  return { kind: kind === "i32" || kind === "f32" ? kind : "f64", value: 0 };
}

export function hoistInvariants(fn: IrFunction, nativeStrings = false): IrFunction {
  // Its locals live in its frame, and only those that the split into states has listed.
  if (suspendsFunction(fn)) return fn;
  const reading = readingOf(fn);
  const rows = reading.inOrder();
  if (!rows.some((instr) => isIrLoop(reading.sources[instr]!))) return fn;
  // Only the test of a string's bound needs the definitions of the whole function.
  const definitions =
    nativeStrings && rows.some((instr) => reading.operationOf(instr) === IS_BELOW) ? definitionsOf(fn) : undefined;
  return onPacked(fn, (packed) => {
    const effects = new Map<number, IrEffects>();
    let changed = false;
    // Inner loops first: what leaves one may leave the next one too.
    rewriteInstructions(packed, (instr, out) => {
      const loop = packed.sources[instr]!;
      if (isIrLoop(loop)) {
        const [, body] = loopBuffers(packed, loop, instr);
        if (definitions && reuseStringBounds(packed, loop, packed.firsts[body!]!, definitions)) changed = true;
        if (new LoopInvariants(packed, instr, loop, effects, nativeStrings).hoistTo(out)) changed = true;
      }
      out.add(instr);
    });
    return changed;
  });
}

/** Where in `firsts` the condition of `loop` starts, its body, and what else it has in the end. */
function loopBuffers({ buffers, bufferCount }: PackedFunction, loop: IrLoop, instr: number): readonly number[] {
  const start = buffers[instr]!;
  const end = start + bufferCount[instr]!;
  const places: number[] = [];
  for (let buffer = loop.params ? start + 1 : start; buffer < end; buffer++) places.push(buffer);
  return places;
}

/** Operators that take several machine instructions, or a slow one. */
const SLOW_OPERATORS: ReadonlySet<string> = new Set([
  "f32.div",
  "f32.sqrt",
  "f64.div",
  "f64.sqrt",
  "i32.trunc_sat_f64_s",
  "f64x2.splat",
]);

/** It takes about as long as a read of a local, so it is only copied, for something else that moves. */
function isCheap(instr: IrInstr, nativeStrings: boolean): boolean {
  switch (instr.kind) {
    case "coerce.to_externref":
      return nativeStrings;
    case "const":
    case "select":
    case "slot.read":
      return true;
    case "unary":
      return !SLOW_OPERATORS.has(instr.op);
    case "binary":
      return !SLOW_OPERATORS.has(instr.op) && !mayTrap(instr.op) && !isWordOperator(instr.op);
    default:
      return false;
  }
}

/** It only moves together with the question whether the loop runs: it is slow, or the address may be none. */
const needsFirstPass = ({ kind }: IrInstr): boolean =>
  kind === "intrinsic" || kind === "memory.load" || kind === "call";

class LoopInvariants {
  private readonly front: IrInstr[] = [];
  private readonly moved = new Set<number>();
  /** What defines each value of the loop, in program order. */
  private readonly rows = new Map<IrValueId, number>();
  private readonly definitions: Definitions = {
    get: (value) => {
      const row = this.rows.get(value);
      return row === undefined ? undefined : this.packed.sources[row];
    },
  };
  /** The cheap results that are the same in every pass. */
  private readonly copyable = new Set<IrValueId>();
  /** The copies in front of the loop. */
  private readonly copies = new Map<IrValueId, IrValueId>();
  /** What a read that always runs reads from, so that it isn't null. */
  private readonly present = new Set<IrValueId>();
  private readonly written: IrEffects;
  /** Whether the instruction that the walk is at runs whenever the loop is reached. */
  private certain = true;
  /** Whether the first pass may have ended before the instruction that the walk is at. */
  private mayHaveLeft = false;
  /** A counted scan can amortize a call. Keep the inline flat arm of short
   * sentinel searches, and never project a string ahead of possible user code. */
  private scanning: boolean;
  private firstTest: IrValueId | undefined;

  constructor(
    private readonly packed: PackedFunction,
    private readonly row: number,
    private readonly loop: IrLoop,
    private readonly effects: Map<number, IrEffects>,
    private readonly nativeStrings: boolean,
  ) {
    this.scanning = nativeStrings && loop.kind === "for.loop" && !!loop.params?.length;
    this.written = effectsIn(packed, row, effects);
    packed.forEachBuffer(row, (first) =>
      packed.forEach(first, (instr) => {
        const result = packed.result[instr]!;
        if (result !== NONE) this.rows.set(asValueId(result), instr);
      }),
    );
  }

  /** Puts what moves at the end of `out`. Answers whether anything does. */
  hoistTo(out: BufferWriter): boolean {
    const { packed, loop } = this;
    const buffers = loopBuffers(packed, loop, this.row);
    // The body runs in front of the condition.
    const [first, ...rest] = loop.kind === "while.loop" && loop.postCond ? [...buffers].reverse() : buffers;
    this.collect(packed.firsts[first!]!);
    this.certain = false;
    for (const buffer of rest) this.collect(packed.firsts[buffer]!);
    if (this.moved.size === 0) return false;
    for (const object of this.front) out.push(object);
    packed.mapBuffers(this.row, (nested) => rewriteBuffer(packed, nested, this.withoutMoved).first);
    this.effects.delete(this.row);
    return true;
  }

  private collect(first: number): void {
    const { packed } = this;
    for (let row = first; row !== NONE; row = packed.next[row]!) {
      const instr = packed.sources[row]!;
      if (instr.kind === "labeled.block") this.collect(packed.bufferOf(row, 0));
      else if (this.scanning && instr.kind === "if") {
        const join = flattenChoice(instr, this.definitions);
        if (join && this.isInvariant(join, row)) this.move(join, row);
      } else if (this.isInvariant(instr, row)) {
        if (isCheap(instr, this.nativeStrings)) this.copyable.add(instr.result!);
        else this.move(instr, row);
      }
      const own = effectsIn(packed, row, this.effects);
      this.mayHaveLeft ||= own.control || own.throws;
      const canContinue = !this.mayHaveLeft && !writesMemory(own);
      this.certain &&= canContinue;
      this.scanning &&= canContinue;
      const receiver = this.certain ? receiverOf(instr) : undefined;
      if (receiver !== undefined) this.present.add(receiver);
    }
  }

  /** Whether `instr`, which stands for what the loop has at `row`, answers the same in every pass. */
  private isInvariant(instr: IrInstr, row: number): boolean {
    return (
      instr.result !== null &&
      this.canLeaveLoop(instr, row) &&
      directUses(instr).every((use) => {
        const definition = this.rows.get(use);
        return definition === undefined || this.copyable.has(use) || this.moved.has(definition);
      })
    );
  }

  private canLeaveLoop(instr: IrInstr, row: number): boolean {
    // The native formatter takes an f64 and returns an immutable primitive. Its private cache is invisible to JS.
    // The same binding can be a host import outside standalone, where a call remains a full barrier.
    if (instr.kind === "call") {
      const symbol = calledIntrinsic(instr);
      return (
        (this.nativeStrings && symbol === IR_ASYNC_NUMBER_TO_STRING_FN) ||
        (this.scanning && symbol === "js.object.string-flatten")
      );
    }
    // Project the same native carrier, never a JS ToString conversion.
    if (
      this.scanning &&
      (instr.kind === "coerce.to_externref" || (instr.kind === "intrinsic" && instr.id === "js.value.as_string"))
    )
      return true;
    if (!this.mayRunEarly(instr)) return false;
    const { reads, readSlots } = effectsIn(this.packed, row, this.effects);
    const { writes, writeSlots, allSlots } = this.written;
    if (memoryOverlaps(writes, reads) || (readSlots.size > 0 && allSlots)) return false;
    for (const slot of readSlots) if (writeSlots.has(slot)) return false;
    return true;
  }

  private mayRunEarly(instr: IrInstr): boolean {
    if (instr.kind === "memory.load" || neverFails(instr, this.definitions)) return true;
    const receiver = receiverOf(instr);
    return receiver !== undefined && (this.certain || this.present.has(receiver));
  }

  private move(instr: IrInstr, row: number): void {
    const always = this.certain || !needsFirstPass(instr);
    const test = always ? undefined : this.testOfFirstPass();
    if (!always && test === undefined) return;
    this.moved.add(row);
    this.copyOperands(instr);
    const early = renameDirectOperands(instr, this.copies);
    this.front.push(test === undefined ? early : this.onlyIf(test, early));
  }

  /** Copies the cheap calculations that `instr` needs, each behind those that it needs itself. */
  private copyOperands(instr: IrInstr): void {
    const needed = new Set<IrValueId>();
    const add = (user: IrInstr): void => {
      for (const use of directUses(user)) if (this.copyable.has(use) && !this.copies.has(use)) needed.add(use);
    };
    add(instr);
    if (needed.size === 0) return;
    for (const value of needed) add(this.definitions.get(value)!);
    for (const value of this.copyable) if (needed.has(value)) this.copy(this.definitions.get(value)!, this.copies);
  }

  private copy(instr: IrInstr, copies: Map<IrValueId, IrValueId>): void {
    const result = asValueId(this.packed.newValue());
    this.front.push({ ...renameDirectOperands(instr, copies), result });
    copies.set(instr.result!, result);
  }

  /** The condition of the loop as its first pass finds it, unless that pass may end before the walk's instruction. */
  private testOfFirstPass(): IrValueId | undefined {
    const { loop, packed } = this;
    if (this.mayHaveLeft || (loop.kind === "while.loop" && loop.postCond)) return undefined;
    if (this.firstTest !== undefined) return this.firstTest;
    const [cond] = loopBuffers(packed, loop, this.row);
    const stays: IrInstr[] = [];
    for (let row = packed.firsts[cond!]!; row !== NONE; row = packed.next[row]!)
      if (!this.moved.has(row)) stays.push(packed.sources[row]!);
    if (stays.some((instr) => !isCheap(instr, this.nativeStrings))) return undefined;
    const values = new Map(loop.params?.map(({ result }, index) => [result!, loop.inits![index]!]));
    for (const instr of stays) this.copy(instr, values);
    return (this.firstTest = values.get(loop.condValue) ?? loop.condValue);
  }

  private onlyIf(cond: IrValueId, instr: IrInstr): IrInstr {
    const thenValue = asValueId(this.packed.newValue());
    const elseValue = asValueId(this.packed.newValue());
    const { result, resultType, site } = instr;
    return {
      kind: "if",
      cond,
      then: [{ ...instr, result: thenValue }],
      thenValue,
      else: [{ kind: "const", value: zeroOf(resultType!), result: elseValue, resultType, site }],
      elseValue,
      result,
      resultType,
      site,
    };
  }

  private readonly withoutMoved = (instr: number, out: BufferWriter): void => {
    if (this.moved.has(instr)) {
      dropInstruction(this.packed, instr, undefined);
      return;
    }
    // Something may have left it.
    if (this.packed.bufferCount[instr]) this.effects.delete(instr);
    out.add(instr);
  };
}
