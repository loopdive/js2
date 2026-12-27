// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9853) A function as columns of numbers, which passes change in place. An instruction is a row of the columns; the
 * instructions of a buffer are linked. The object an instruction was read from stays beside it: `unpackFunction` hands it out
 * again where nothing in it changed, so a function that no pass changes comes back as itself.
 *
 * (#9908) The columns are views on larger buffers, and every number in them counts from the start of the function. A
 * column that is full moves, so whoever adds rows reads `packed.next` and the others anew afterwards.
 */
import { NO_WORDS, withRows } from "../../shared/contracts/word-memory.js";
import type { IrBlock, IrFunction, IrInstr, IrTerminator, IrValueId } from "../core/nodes.js";
import type { FixedParts } from "./fixed-parts.js";

/** No instruction: the end of a buffer. No value: the result of an instruction without one. No allocation, no slot. */
export const NONE = -1;

/** No terminator goes on to more blocks. */
const MOST_TARGETS = 2;

/** How many rows a column gets that needs `needed`. */
const grown = (needed: number): number => Math.max(16, needed + (needed >> 1));

/** How many rows there is room for from the start. */
interface Room {
  readonly instructions: number;
  readonly operands: number;
  readonly buffers: number;
  readonly blocks: number;
}

export class PackedFunction {
  // One row for each instruction.
  /** The number of the fixed part; `NONE` for an instruction that is gone. */
  part: Int32Array = NO_WORDS;
  result: Int32Array = NO_WORDS;
  /** The operands in the order of `directUses`: from where on in `operands`, and how many. */
  uses: Int32Array = NO_WORDS;
  useCount: Int32Array = NO_WORDS;
  /** The nested buffers in the order of `nestedBuffers`: from where on in `firsts`, and how many. */
  buffers: Int32Array = NO_WORDS;
  bufferCount: Int32Array = NO_WORDS;
  /** The next instruction of the same buffer. */
  next: Int32Array = NO_WORDS;
  /** Its entry in the registry of allocations, or `NONE`. */
  alloc: Int32Array = NO_WORDS;
  instrCount = 0;

  operands: Int32Array = NO_WORDS;
  operandCount = 0;

  /** The first instruction of each nested buffer. */
  firsts: Int32Array = NO_WORDS;
  firstCount = 0;

  // One row for each block.
  blockFirst: Int32Array = NO_WORDS;
  /** The values of the terminator: from where on in `operands`, and how many. */
  blockUses: Int32Array = NO_WORDS;
  blockUseCount: Int32Array = NO_WORDS;
  /** The blocks it goes on to, in the order of the terminator: from where on in `targets`, and how many. */
  blockTargets: Int32Array = NO_WORDS;
  blockTargetCount: Int32Array = NO_WORDS;
  /** The place of each block that a terminator names. */
  targets: Int32Array = NO_WORDS;
  blockCount = 0;

  /** Larger than every value in the columns. What only the states of a suspended function use is not in them. */
  valueRange = 0;
  /** The `valueCount` of the function, which grows with each new value. */
  valueCount: number;
  /** The object each instruction was read from. Its operands and buffers may be old. */
  readonly sources: IrInstr[] = [];
  /** The object each block was read from. */
  blockSources: IrBlock[] = [];
  /** Their values are those the block was read with; the ones that count are in `operands`. */
  terminators: IrTerminator[] = [];

  /** `fn` is the function that was read, or the last one that `unpackFunction` answered. */
  constructor(
    public fn: IrFunction,
    readonly parts: FixedParts,
    { instructions, operands, buffers, blocks }: Room,
  ) {
    this.valueCount = fn.valueCount;
    this.#makeInstructionRoom(instructions);
    this.operands = withRows([NO_WORDS], operands)[0];
    this.firsts = withRows([NO_WORDS], buffers)[0];
    [this.blockFirst, this.blockUses, this.blockUseCount, this.blockTargets, this.blockTargetCount] = withRows(
      [NO_WORDS, NO_WORDS, NO_WORDS, NO_WORDS, NO_WORDS],
      blocks,
    );
    this.targets = withRows([NO_WORDS], blocks * MOST_TARGETS)[0];
  }

  #makeInstructionRoom(rows: number): void {
    [this.part, this.result, this.uses, this.useCount, this.buffers, this.bufferCount, this.next, this.alloc] =
      withRows(
        [this.part, this.result, this.uses, this.useCount, this.buffers, this.bufferCount, this.next, this.alloc],
        rows,
      );
  }

  /** A row for an instruction that stands in no buffer yet and has neither operands nor buffers. `source` is its object. */
  addInstruction(part: number, result: number, alloc: number, source: IrInstr): number {
    const instr = this.instrCount++;
    if (instr === this.part.length) this.#makeInstructionRoom(grown(this.instrCount));
    this.part[instr] = part;
    this.setResult(instr, result);
    this.alloc[instr] = alloc;
    this.uses[instr] = this.operandCount;
    this.buffers[instr] = this.firstCount;
    this.next[instr] = NONE;
    this.sources.push(source);
    return instr;
  }

  setResult(instr: number, result: number): void {
    this.result[instr] = result;
    if (result >= this.valueRange) this.valueRange = result + 1;
  }

  /** Adds an operand behind those that were added last. */
  addOperand(value: number): void {
    if (this.operandCount === this.operands.length)
      this.operands = withRows([this.operands], grown(this.operandCount + 1))[0];
    this.operands[this.operandCount++] = value;
    if (value >= this.valueRange) this.valueRange = value + 1;
  }

  /** Room for the `count` nested buffers of an instruction, which are empty. Answers where it starts. */
  addBuffers(count: number): number {
    const start = this.firstCount;
    this.firstCount += count;
    if (this.firstCount > this.firsts.length) this.firsts = withRows([this.firsts], grown(this.firstCount))[0];
    this.firsts.fill(NONE, start, this.firstCount);
    return start;
  }

  /** A block behind those there are, of which there may not be more than room was made for. */
  addBlock(first: number, uses: number, targets: readonly number[], terminator: IrTerminator, source: IrBlock): void {
    const block = this.blockCount++;
    this.blockFirst[block] = first;
    this.blockUses[block] = uses;
    this.blockUseCount[block] = this.operandCount - uses;
    this.blockTargets[block] = block * MOST_TARGETS;
    this.blockTargetCount[block] = targets.length;
    this.targets.set(targets, block * MOST_TARGETS);
    this.terminators.push(terminator);
    this.blockSources.push(source);
  }

  /** The blocks `kept`, in their order, are those of the function from now on. */
  selectBlocks(kept: readonly number[]): void {
    for (const column of [
      this.blockFirst,
      this.blockUses,
      this.blockUseCount,
      this.blockTargets,
      this.blockTargetCount,
    ])
      kept.forEach((block, place) => (column[place] = column[block]!));
    this.terminators = kept.map((block) => this.terminators[block]!);
    this.blockSources = kept.map((block) => this.blockSources[block]!);
    this.blockCount = kept.length;
  }

  /** A value that nothing has yet. */
  newValue(): number {
    const value = this.valueCount++;
    if (value >= this.valueRange) this.valueRange = value + 1;
    return value;
  }

  /** All instructions in program order, each one in front of those inside of it. */
  inOrder(): Int32Array {
    const { next, buffers, bufferCount, firsts } = this;
    const order = new Int32Array(this.instrCount);
    let count = 0;
    /** Where buffers go on that the walk has left for a nested one. */
    const pending: number[] = [];
    for (let block = 0; block < this.blockCount; block++) {
      pending.push(this.blockFirst[block]!);
      while (pending.length > 0) {
        const instr = pending.pop()!;
        if (instr === NONE) continue;
        order[count++] = instr;
        pending.push(next[instr]!);
        const start = buffers[instr]!;
        for (let buffer = start + bufferCount[instr]! - 1; buffer >= start; buffer--) pending.push(firsts[buffer]!);
      }
    }
    return order.subarray(0, count);
  }

  /** Calls `visit` with every instruction, in program order. */
  forEachInstruction(visit: (instr: number) => void): void {
    for (let block = 0; block < this.blockCount; block++) this.forEach(this.blockFirst[block]!, visit);
  }

  /** Whether an instruction of the function has `flag`, one of `Part`. */
  has(flag: number): boolean {
    for (let block = 0; block < this.blockCount; block++) if (this.#hasFrom(this.blockFirst[block]!, flag)) return true;
    return false;
  }

  #hasFrom(first: number, flag: number): boolean {
    for (let instr = first; instr !== NONE; instr = this.next[instr]!) {
      if (this.flagsOf(instr) & flag) return true;
      const start = this.buffers[instr]!;
      const end = start + this.bufferCount[instr]!;
      for (let buffer = start; buffer < end; buffer++) if (this.#hasFrom(this.firsts[buffer]!, flag)) return true;
    }
    return false;
  }

  /** Whether some instruction does `operation`. */
  does(operation: number): boolean {
    return this.someRow((instr) => this.operationOf(instr) === operation);
  }

  /** Whether `holds` says yes to some instruction. */
  someRow(holds: (instr: number) => boolean): boolean {
    for (let instr = 0; instr < this.instrCount; instr++) if (this.part[instr] !== NONE && holds(instr)) return true;
    return false;
  }

  /** Larger than every value, also those that only the states of a suspended function have, which no column holds. */
  get allValues(): number {
    return Math.max(this.valueRange, this.valueCount);
  }

  /** Calls `visit` with each instruction from `first` to the end of its buffer, and with those inside of it. */
  forEach(first: number, visit: (instr: number) => void): void {
    for (let instr = first; instr !== NONE; instr = this.next[instr]!) this.forEachInside(instr, visit);
  }

  /** Calls `visit` with `instr` and each instruction inside of it. */
  forEachInside(instr: number, visit: (instr: number) => void): void {
    visit(instr);
    if (this.bufferCount[instr]) this.forEachBuffer(instr, (first) => this.forEach(first, visit));
  }

  /** The last instruction of the buffer that starts with `first`; `NONE` if it is empty. */
  lastOf(first: number): number {
    let last = first;
    for (let instr = first; instr !== NONE; instr = this.next[instr]!) last = instr;
    return last;
  }

  /** Whether `holds` says yes to `instr` or to an instruction inside of it. */
  someInside(instr: number, holds: (instr: number) => boolean): boolean {
    if (holds(instr)) return true;
    const start = this.buffers[instr]!;
    const end = start + this.bufferCount[instr]!;
    for (let buffer = start; buffer < end; buffer++)
      for (let nested = this.firsts[buffer]!; nested !== NONE; nested = this.next[nested]!)
        if (this.someInside(nested, holds)) return true;
    return false;
  }

  /** Calls `visit` with the `count` values from `start` on: the operands of an instruction or of a terminator. */
  forEachUse(start: number, count: number, visit: (value: IrValueId) => void): void {
    for (let use = start; use < start + count; use++) visit(this.operands[use]! as IrValueId);
  }

  forEachOperand(instr: number, visit: (value: IrValueId) => void): void {
    this.forEachUse(this.uses[instr]!, this.useCount[instr]!, visit);
  }

  /** Sets `marks` to 1 for the values that the blocks return, or for those that they hand on in another way. */
  markTerminatorUses(marks: Uint8Array, returned: boolean): void {
    for (let block = 0; block < this.blockCount; block++) {
      if ((this.terminators[block]!.kind === "return") !== returned) continue;
      const start = this.blockUses[block]!;
      const end = start + this.blockUseCount[block]!;
      for (let use = start; use < end; use++) marks[this.operands[use]!] = 1;
    }
  }

  /** Calls `visit` with the values of all terminators. */
  forEachTerminatorUse(visit: (value: IrValueId) => void): void {
    for (let block = 0; block < this.blockCount; block++)
      this.forEachUse(this.blockUses[block]!, this.blockUseCount[block]!, visit);
  }

  forEachBuffer(instr: number, visit: (first: number) => void): void {
    const start = this.buffers[instr]!;
    const end = start + this.bufferCount[instr]!;
    for (let buffer = start; buffer < end; buffer++) visit(this.firsts[buffer]!);
  }

  /** Replaces each nested buffer by the one that starts with the answer. */
  mapBuffers(instr: number, map: (first: number) => number): void {
    const start = this.buffers[instr]!;
    const end = start + this.bufferCount[instr]!;
    for (let buffer = start; buffer < end; buffer++) {
      const first = map(this.firsts[buffer]!);
      // Read `firsts` after `map`, which may have added rows and moved it.
      this.firsts[buffer] = first;
    }
  }

  /** The kind of `instr`, see `codes.ts`. */
  kindOf(instr: number): number {
    return this.parts.kind.at[this.part[instr]!]!;
  }

  /** What the result of `instr` is held in. */
  heldIn(instr: number): number {
    return this.parts.held.at[this.part[instr]!]!;
  }

  /** The slot that `instr` reads or writes by its name, or `NONE`. */
  slotOf(instr: number): number {
    return this.parts.slot.at[this.part[instr]!]!;
  }

  flagsOf(instr: number): number {
    return this.parts.flags.at[this.part[instr]!]!;
  }

  /** What the instruction does, as `operation` numbers it. */
  operationOf(instr: number): number {
    return this.parts.operation.at[this.part[instr]!]!;
  }

  /** The operand at `place`, counted from 0. */
  operandOf(instr: number, place: number): IrValueId {
    return this.operands[this.uses[instr]! + place]! as IrValueId;
  }

  setOperand(instr: number, place: number, value: number): void {
    this.operands[this.uses[instr]! + place] = value;
  }

  /** The first instruction of the nested buffer at `place`, counted from 0. */
  bufferOf(instr: number, place: number): number {
    return this.firsts[this.buffers[instr]! + place]!;
  }

  setBuffer(instr: number, place: number, first: number): void {
    this.firsts[this.buffers[instr]! + place] = first;
  }

  /** The places that `block` goes on to. */
  targetsOf(block: number): Int32Array {
    const start = this.blockTargets[block]!;
    return this.targets.subarray(start, start + this.blockTargetCount[block]!);
  }

  /** The places that each block goes on to. */
  successors(): number[][] {
    return Array.from({ length: this.blockCount }, (_, block) => [...this.targetsOf(block)]);
  }
}
