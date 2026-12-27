// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9853) A function as columns of numbers, which passes change in place. An instruction is a place in the columns; the
 * instructions of a buffer are linked. The object an instruction was read from stays beside it: `unpacked` hands it out
 * again where nothing in it changed, so a function that no pass changes comes back as itself.
 */
import {
  asBlockId,
  mapNestedBuffers,
  mapTerminatorUses,
  type IrBlock,
  type IrFunction,
  type IrInstr,
  type IrTerminator,
  type IrValueId,
} from "../core/nodes.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import { successorsOf } from "../core/node-questions.js";
import type { FixedParts } from "./fixed-parts.js";
import { GrowingWords } from "./growing-words.js";

/** No instruction: the end of a buffer. No value: the result of an instruction without one. */
export const NONE = -1;

export interface PackedBlock {
  source: IrBlock;
  first: number;
  /** Its values are those the block was read with; the ones that count are in `operands`. */
  terminator: IrTerminator;
  /** Where the values of the terminator start in `operands`, and how many there are. */
  uses: number;
  useCount: number;
  /** The places of the blocks it goes on to, in the order of the terminator. */
  targets: readonly number[];
}

export class PackedFunction {
  /** The number of the fixed part; `NONE` for an instruction that is gone. */
  readonly part = new GrowingWords();
  readonly result = new GrowingWords();
  /** The operands in the order of `directUses`: from where on in `operands`, and how many. */
  readonly uses = new GrowingWords();
  readonly useCount = new GrowingWords();
  /** The nested buffers in the order of `nestedBuffers`: from where on in `firsts`, and how many. */
  readonly buffers = new GrowingWords();
  readonly bufferCount = new GrowingWords();
  /** The next instruction of the same buffer. */
  readonly next = new GrowingWords();
  readonly operands = new GrowingWords();
  /** The first instruction of each nested buffer. */
  readonly firsts = new GrowingWords();
  blocks: PackedBlock[] = [];
  /** Larger than every value. */
  valueRange = 0;
  /** The object each instruction was read from, see `sourceOf`. */
  readonly sources: IrInstr[] = [];

  #fn: IrFunction;

  constructor(
    fn: IrFunction,
    readonly parts: FixedParts,
  ) {
    this.#fn = fn;
  }

  /** The function that was read, or the last one that `unpacked` answered. */
  get fn(): IrFunction {
    return this.#fn;
  }

  /** Calls `visit` with each instruction from `first` to the end of its buffer, and with those inside of it. */
  forEach(first: number, visit: (instr: number) => void): void {
    for (let instr = first; instr !== NONE; instr = this.next.at[instr]!) this.forEachInside(instr, visit);
  }

  /** Calls `visit` with `instr` and each instruction inside of it. */
  forEachInside(instr: number, visit: (instr: number) => void): void {
    visit(instr);
    if (this.bufferCount.at[instr]) this.forEachBuffer(instr, (nested) => this.forEach(nested, visit));
  }

  /** Whether `holds` says yes to `instr` or to an instruction inside of it. */
  someInside(instr: number, holds: (instr: number) => boolean): boolean {
    if (holds(instr)) return true;
    const start = this.buffers.at[instr]!;
    const end = start + this.bufferCount.at[instr]!;
    for (let buffer = start; buffer < end; buffer++)
      for (let nested = this.firsts.at[buffer]!; nested !== NONE; nested = this.next.at[nested]!)
        if (this.someInside(nested, holds)) return true;
    return false;
  }

  /** Calls `visit` with the `count` values from `start` on: the operands of an instruction or of a terminator. */
  forEachUse(start: number, count: number, visit: (value: IrValueId) => void): void {
    for (let use = start; use < start + count; use++) visit(this.operands.at[use]! as IrValueId);
  }

  forEachOperand(instr: number, visit: (value: IrValueId) => void): void {
    this.forEachUse(this.uses.at[instr]!, this.useCount.at[instr]!, visit);
  }

  forEachBuffer(instr: number, visit: (first: number) => void): void {
    const start = this.buffers.at[instr]!;
    const end = start + this.bufferCount.at[instr]!;
    for (let buffer = start; buffer < end; buffer++) visit(this.firsts.at[buffer]!);
  }

  /** Replaces each nested buffer by the one that starts with the answer. */
  mapBuffers(instr: number, map: (first: number) => number): void {
    const start = this.buffers.at[instr]!;
    const end = start + this.bufferCount.at[instr]!;
    for (let buffer = start; buffer < end; buffer++) this.firsts.at[buffer] = map(this.firsts.at[buffer]!);
  }

  flagsOf(instr: number): number {
    return this.parts.flags.at[this.part.at[instr]!]!;
  }

  /** The instruction as an object. */
  objectOf(instr: number): IrInstr {
    const source = this.sources[instr]!;
    let use = this.uses.at[instr]!;
    const operands = this.operands.at;
    const renamed = mapDirectUses(source, () => operands[use++] as IrValueId);
    let buffer = this.buffers.at[instr]!;
    const object = this.bufferCount.at[instr]
      ? mapNestedBuffers(renamed, (nested) => this.#listOf(this.firsts.at[buffer++]!, nested))
      : renamed;
    if (object === source) return source;
    this.parts.remember(object, this.part.at[instr]!);
    return (this.sources[instr] = object);
  }

  /** The object `instr` was read from. Its operands and buffers may be old. */
  sourceOf(instr: number): IrInstr {
    return this.sources[instr]!;
  }

  /** Puts `object`, which has no operands and no buffers, in the place of `instr`. */
  replace(instr: number, object: IrInstr): void {
    this.part.at[instr] = this.parts.numberOf(object);
    this.useCount.at[instr] = this.bufferCount.at[instr] = 0;
    this.sources[instr] = object;
  }

  /** The function with all changes. The columns are a reading of it from then on. */
  unpacked(): IrFunction {
    const fn = this.#fn;
    const blocks = this.blocks.map((block, place) => this.#blockOf(block, place));
    if (blocks.length === fn.blocks.length && blocks.every((block, place) => block === fn.blocks[place])) return fn;
    return (this.#fn = { ...fn, blocks });
  }

  #blockOf(block: PackedBlock, place: number): IrBlock {
    const { source } = block;
    const instrs = this.#listOf(block.first, source.instrs);
    const terminator = this.#terminatorOf(block);
    if (instrs === source.instrs && terminator === source.terminator && source.id === place) return source;
    block.terminator = terminator;
    return (block.source = { ...source, id: asBlockId(place), instrs, terminator });
  }

  #terminatorOf({ terminator, uses, targets }: PackedBlock): IrTerminator {
    const operands = this.operands.at;
    const renamed = mapTerminatorUses(terminator, () => operands[uses++] as IrValueId);
    if (successorsOf(renamed).every(({ target }, index) => target === targets[index])) return renamed;
    const [target, other] = targets.map(asBlockId);
    if (renamed.kind === "br") return { ...renamed, branch: { ...renamed.branch, target: target! } };
    if (renamed.kind !== "br_if") return renamed;
    const { ifTrue, ifFalse } = renamed;
    return { ...renamed, ifTrue: { ...ifTrue, target: target! }, ifFalse: { ...ifFalse, target: other! } };
  }

  /** The buffer from `first` on; `before` itself if it holds the same instructions. */
  #listOf(first: number, before: readonly IrInstr[]): readonly IrInstr[] {
    const list: IrInstr[] = [];
    for (let instr = first; instr !== NONE; instr = this.next.at[instr]!) list.push(this.objectOf(instr));
    return list.length === before.length && list.every((instr, index) => instr === before[index]) ? before : list;
  }
}
