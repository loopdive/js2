// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Gives a number that a branch tests a slot, and behind the test a read of its own (#9309):
 *
 *     d = …; if (d != 0) use(d);   →   s = …; d = s; if (d != 0) { e = s; use(e); }
 *
 * The ranges know what a test says about each read of a slot, while a value has one range for all of its users.
 * `slotsToValues` takes the slots back.
 */
import { slotSsaOf } from "../analysis/slot-ssa.js";
import { decidedComparisons, testedRelationOf } from "../analysis/slot-tests.js";
import { definitionsOf, type IrDefinitions } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import { suspendsFunction } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrSlotDef, IrValueId } from "../core/nodes.js";
import { readSlot, writeSlot } from "../core/statements.js";
import { asVal } from "../core/types.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";

type SlotsByValue = ReadonlyMap<number, IrSlotDef>;

/** The two ways of a branch: its condition holds, or it does not. */
const WAYS = [true, false] as const;

/** What a branch on `condition` compares, as far as it is decided on the way where it holds, or on the other one. */
function testedBy(condition: number, holds: boolean, defs: IrDefinitions): readonly IrValueId[] {
  const comparisons = decidedComparisons(condition as IrValueId, holds, defs);
  return comparisons.flatMap(([{ op, lhs, rhs }]) => (testedRelationOf(op) ? [lhs, rhs] : []));
}

export function splitTestedValues(fn: IrFunction): IrFunction {
  if (suspendsFunction(fn)) return fn;
  const defs = definitionsOf(fn);
  const slots = slotsOfTestedValues(fn, defs);
  if (slots.size === 0 || !slotSsaOf(fn)) return fn;
  return onPacked(fn, (packed) => {
    new TestedValues(packed, defs, slots).split();
    return true;
  });
}

class TestedValues {
  /** The last read of each tested value, or `NONE`. */
  readonly #reads: Int32Array;
  /** The values that got a read, each with the one it had before, so that a buffer can take back its own. */
  readonly #trail: number[] = [];

  constructor(
    private readonly packed: PackedFunction,
    private readonly defs: IrDefinitions,
    private readonly slots: SlotsByValue,
  ) {
    this.#reads = new Int32Array(packed.valueRange).fill(NONE);
  }

  split(): void {
    const { packed } = this;
    const { params, slots = [] } = packed.fn;
    for (let block = 0; block < packed.blockCount; block++) {
      const out = new BufferWriter(packed);
      if (block === 0) for (const { value } of params) this.#store(value, out);
      this.#rewrite(packed.blockFirst[block]!, out);
      packed.blockFirst[block] = out.first;
      this.#rename(packed.blockUses[block]!, packed.blockUseCount[block]!);
      this.#takeBack(0);
    }
    packed.fn = { ...packed.fn, slots: [...slots, ...this.slots.values()] };
  }

  /** Emits a read of the slot of `value`, for what follows. */
  #read(value: number, out: BufferWriter): void {
    const slot = this.slots.get(value);
    if (!slot) return;
    const result = this.packed.newValue();
    const read = readSlot(slot.index, result as IrValueId, { kind: "val", val: slot.type });
    out.push(read);
    this.#trail.push(value, this.#reads[value]!);
    this.#reads[value] = result;
  }

  #store(value: number, out: BufferWriter): void {
    const slot = this.slots.get(value);
    if (!slot) return;
    out.push(writeSlot(slot.index, value as IrValueId));
    this.#read(value, out);
  }

  /** The reads that came behind the first `length` entries of the trail do not count any more. */
  #takeBack(length: number): void {
    while (this.#trail.length > length) {
      const before = this.#trail.pop()!;
      this.#reads[this.#trail.pop()!] = before;
    }
  }

  /** The `count` operands from `start` on become the last reads of them. */
  #rename(start: number, count: number): void {
    const { operands } = this.packed;
    for (let use = start; use < start + count; use++) {
      const read = this.#reads[operands[use]!]!;
      if (read !== NONE) operands[use] = read;
    }
  }

  /** Adds the instructions from `first` on to `out`, each with the last reads in front of it. */
  #rewrite(first: number, out: BufferWriter): void {
    const { packed } = this;
    for (let instr = first; instr !== NONE; ) {
      const following = packed.next[instr]!;
      if (packed.flagsOf(instr) & Part.isBranch) this.#rewriteBranch(instr, out);
      else {
        this.#rename(packed.uses[instr]!, packed.useCount[instr]!);
        packed.mapBuffers(instr, (nested) => this.#rewriteNested(nested));
        out.add(instr);
      }
      if (packed.result[instr] !== NONE) this.#store(packed.result[instr]!, out);
      instr = following;
    }
  }

  #rewriteNested(first: number): number {
    const known = this.#trail.length;
    const out = new BufferWriter(this.packed);
    this.#rewrite(first, out);
    this.#takeBack(known);
    return out.first;
  }

  #rewriteBranch(branch: number, out: BufferWriter): void {
    const { packed } = this;
    const condition = packed.operandOf(branch, 0);
    this.#rename(packed.uses[branch]!, 1);
    WAYS.forEach((holds, arm) => this.#rewriteArm(branch, arm, testedBy(condition, holds, this.defs)));
    out.add(branch);
    if (packed.flagsOf(branch) & Part.isIf) return;
    // Only one way may lead here.
    WAYS.forEach((holds, arm) => {
      if (this.#isLeft(packed.bufferOf(branch, 1 - arm)))
        for (const value of testedBy(condition, holds, this.defs)) this.#read(value, out);
    });
  }

  /** The `arm` of `branch` starts with a read of each value of `tested`. */
  #rewriteArm(branch: number, arm: number, tested: readonly number[]): void {
    const { packed } = this;
    const known = this.#trail.length;
    const out = new BufferWriter(packed);
    for (const value of tested) this.#read(value, out);
    this.#rewrite(packed.bufferOf(branch, arm), out);
    packed.firsts[packed.buffers[branch]! + arm] = out.first;
    // An `if` with a value takes that from the arm.
    if (packed.flagsOf(branch) & Part.isIf) this.#rename(packed.uses[branch]! + 1 + arm, 1);
    this.#takeBack(known);
  }

  /** Nothing gets to the end of the buffer that starts with `first`. */
  #isLeft(first: number): boolean {
    const last = this.packed.lastOf(first);
    return last !== NONE && (this.packed.flagsOf(last) & Part.isJump) !== 0;
  }
}

/** A slot for each number that a branch tests and that something else uses too. */
function slotsOfTestedValues(fn: IrFunction, defs: IrDefinitions): SlotsByValue {
  const packed = readingOf(fn);
  const tested = new Set<IrValueId>();
  const used = new Uint8Array(packed.valueRange);
  for (const instr of packed.inOrder()) {
    if (!isTest(packed.sources[instr]!)) packed.forEachOperand(instr, (use) => (used[use] = 1));
    if (packed.flagsOf(instr) & Part.isBranch)
      for (const holds of WAYS)
        for (const value of testedBy(packed.operandOf(instr, 0), holds, defs)) tested.add(value);
  }
  const types = irValueTypes(fn);
  const slots = new Map<number, IrSlotDef>();
  for (const value of tested) {
    const type = asVal(types.get(value)!);
    const isNumber = type?.kind === "f64" || (type?.kind === "i32" && !type.boolean);
    // The reads of a slot have what its tests say already.
    const kind = defs.get(value)?.kind;
    if (!isNumber || !used[value] || kind === "const" || kind === "slot.read") continue;
    const index = (fn.slots?.length ?? 0) + slots.size;
    slots.set(value, { index, name: `tested${value}`, type });
  }
  return slots;
}

const isTest = (instr: IrInstr): boolean => instr.kind === "binary" && testedRelationOf(instr.op) !== undefined;
