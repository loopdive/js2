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
import { effectsOf, writesMemory, type IrEffects } from "../analysis/effects.js";
import { memoryOverlaps } from "../analysis/memory-kinds.js";
import { isIrLoop, type IrLoop } from "../analysis/slot-ssa.js";
import { mayTrap, neverFails, receiverOf } from "../analysis/speculation.js";
import { IR_ASYNC_NUMBER_TO_STRING_FN } from "../core/async-callables.js";
import { calledIntrinsic, suspendsFunction } from "../core/node-questions.js";
import {
  asValueId,
  directUses,
  flatMapArray,
  forEachInstrDeep,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { isWordOperator } from "../core/number-operators.js";
import { asVal, type IrType } from "../core/types.js";
import { renameDirectOperands } from "./inline-small.js";
import { flattenChoice, reuseStringBounds } from "./read-flat-strings.js";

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
  const effects = new Map<IrInstr, IrEffects>();
  let { valueCount } = fn;
  const freshValue = (): IrValueId => asValueId(valueCount++);
  /** Inner loops first: what leaves one may leave the next one too. */
  const visit = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const visited = mapNestedBuffers(instr, visit);
      if (!isIrLoop(visited)) return visited;
      const loop = nativeStrings ? reuseStringBounds(visited, fn) : visited;
      return new LoopInvariants(loop, effects, freshValue, nativeStrings).hoisted();
    });
  const blocks = fn.blocks.map((block) => {
    const instrs = visit(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks.some((block, index) => block !== fn.blocks[index]) ? { ...fn, blocks, valueCount } : fn;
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
  private readonly moved = new Set<IrInstr>();
  /** What defines each value of the loop, in program order. */
  private readonly definitions = new Map<IrValueId, IrInstr>();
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
    private readonly loop: IrLoop,
    private readonly effects: Map<IrInstr, IrEffects>,
    private readonly freshValue: () => IrValueId,
    private readonly nativeStrings: boolean,
  ) {
    this.scanning = nativeStrings && loop.kind === "for.loop" && !!loop.params?.length;
    this.written = effectsOf(loop, effects);
    forEachNestedBuffer(loop, (buffer) => {
      for (const root of buffer)
        forEachInstrDeep(root, (instr) => {
          if (instr.result !== null) this.definitions.set(instr.result, instr);
        });
    });
  }

  hoisted(): readonly IrInstr[] {
    const { loop } = this;
    const [first, ...rest] =
      loop.kind === "for.loop"
        ? [loop.cond, loop.body, loop.update]
        : loop.postCond
          ? [loop.body, loop.cond]
          : [loop.cond, loop.body];
    this.collect(first);
    this.certain = false;
    for (const buffer of rest) this.collect(buffer);
    return this.moved.size > 0 ? [...this.front, mapNestedBuffers(loop, this.withoutMoved)] : [loop];
  }

  private collect(buffer: readonly IrInstr[]): void {
    for (const instr of buffer) {
      if (instr.kind === "labeled.block") this.collect(instr.body);
      else if (this.scanning && instr.kind === "if") {
        const join = flattenChoice(instr, this.definitions);
        if (join && this.isInvariant(join)) this.move(join, instr);
      } else if (this.isInvariant(instr)) {
        if (isCheap(instr, this.nativeStrings)) this.copyable.add(instr.result!);
        else this.move(instr);
      }
      const own = effectsOf(instr, this.effects);
      this.mayHaveLeft ||= own.control || own.throws;
      const canContinue = !this.mayHaveLeft && !writesMemory(own);
      this.certain &&= canContinue;
      this.scanning &&= canContinue;
      const receiver = this.certain ? receiverOf(instr) : undefined;
      if (receiver !== undefined) this.present.add(receiver);
    }
  }

  private isInvariant(instr: IrInstr): boolean {
    return (
      instr.result !== null &&
      this.canLeaveLoop(instr) &&
      directUses(instr).every((use) => {
        const definition = this.definitions.get(use);
        return !definition || this.copyable.has(use) || this.moved.has(definition);
      })
    );
  }

  private canLeaveLoop(instr: IrInstr): boolean {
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
    const { reads, readSlots } = effectsOf(instr, this.effects);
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

  private move(instr: IrInstr, original = instr): void {
    const always = this.certain || !needsFirstPass(instr);
    const test = always ? undefined : this.testOfFirstPass();
    if (!always && test === undefined) return;
    this.moved.add(original);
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
    const result = this.freshValue();
    this.front.push({ ...renameDirectOperands(instr, copies), result });
    copies.set(instr.result!, result);
  }

  /** The condition of the loop as its first pass finds it, unless that pass may end before the walk's instruction. */
  private testOfFirstPass(): IrValueId | undefined {
    const { loop } = this;
    if (this.mayHaveLeft || (loop.kind === "while.loop" && loop.postCond)) return undefined;
    if (this.firstTest !== undefined) return this.firstTest;
    const stays = loop.cond.filter((instr) => !this.moved.has(instr));
    if (stays.some((instr) => !isCheap(instr, this.nativeStrings))) return undefined;
    const values = new Map(loop.params?.map(({ result }, index) => [result!, loop.inits![index]!]));
    for (const instr of stays) this.copy(instr, values);
    return (this.firstTest = values.get(loop.condValue) ?? loop.condValue);
  }

  private onlyIf(cond: IrValueId, instr: IrInstr): IrInstr {
    const [thenValue, elseValue] = [this.freshValue(), this.freshValue()];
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

  private readonly withoutMoved = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) =>
      this.moved.has(instr) ? [] : instr.kind === "labeled.block" ? mapNestedBuffers(instr, this.withoutMoved) : instr,
    );
}
