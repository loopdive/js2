// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9120) Moves what has the same result in every pass of a loop in front of it:
 *
 *     for (; i < rows; ) sum += Math.sqrt(k) * i;   →   n = rows; r = Math.sqrt(k); for (; i < n; ) sum += r * i;
 *
 * The first thing a loop does runs in any case, so a read that could fail may move from there. From elsewhere only an
 * instruction moves that cannot fail, because the loop may end before it. What only one arm of a branch needs stays
 * there: in front of the loop it would cost time and a local on every way through.
 */
import { effectsOf, writesMemory, type IrEffects } from "../analysis/effects.js";
import { memoryOverlaps } from "../analysis/memory-kinds.js";
import { runtimeOperation } from "../analysis/runtime-operations.js";
import type { IrLoop } from "../analysis/slot-ssa.js";
import { neverFails, receiverOf } from "../analysis/speculation.js";
import { hasNestedBuffers, suspendsFunction } from "../core/node-questions.js";
import {
  asValueId,
  directUses,
  flatMapArray,
  forEachInstrDeep,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { renameDirectOperands } from "./inline-small.js";

export function hoistInvariants(fn: IrFunction): IrFunction {
  // Its locals live in its frame, and only those that the split into states has listed.
  if (suspendsFunction(fn)) return fn;
  const effects = new Map<IrInstr, IrEffects>();
  let { valueCount } = fn;
  const freshValue = (): IrValueId => asValueId(valueCount++);
  /** Inner loops first: what leaves one may leave the next one too. */
  const visit = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const visited = mapNestedBuffers(instr, visit);
      return isLoop(visited) ? new LoopInvariants(visited, effects, freshValue).hoisted() : visited;
    });
  const blocks = fn.blocks.map((block) => {
    const instrs = visit(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks.some((block, index) => block !== fn.blocks[index]) ? { ...fn, blocks, valueCount } : fn;
}

const isLoop = (instr: IrInstr): instr is IrLoop => instr.kind === "while.loop" || instr.kind === "for.loop";

/** It takes no longer than a read of a local, so it only moves where something else needs it. */
const isConstant = (instr: IrInstr): boolean => instr.kind === "const";

class LoopInvariants {
  private readonly front: IrInstr[] = [];
  private readonly moved = new Set<IrInstr>();
  /** What defines each value of the loop. */
  private readonly definitions = new Map<IrValueId, IrInstr>();
  /** The copies of constants in front of the loop. */
  private readonly constants = new Map<IrValueId, IrValueId>();
  /** What a read that always runs reads from, so that it isn't null. */
  private readonly present = new Set<IrValueId>();
  private readonly written: IrEffects;
  /** Whether the instruction that the walk is at runs whenever the loop is reached. */
  private certain = true;

  constructor(
    private readonly loop: IrLoop,
    private readonly effects: Map<IrInstr, IrEffects>,
    private readonly freshValue: () => IrValueId,
  ) {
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
      else if (this.isInvariant(instr)) this.move(instr);
      this.certain &&= !this.mayLeave(instr);
      const receiver = this.certain ? receiverOf(instr) : undefined;
      if (receiver !== undefined) this.present.add(receiver);
    }
  }

  /** Whether what comes behind `instr` may not run, or may see what `instr` has written. */
  private mayLeave(instr: IrInstr): boolean {
    const own = effectsOf(instr, this.effects);
    return own.control || own.throws || writesMemory(own);
  }

  private isInvariant(instr: IrInstr): boolean {
    if (instr.result === null || isConstant(instr) || hasNestedBuffers(instr) || !this.mayRunEarly(instr)) return false;
    const { reads, readSlots } = effectsOf(instr, this.effects);
    const { writes, writeSlots, allSlots } = this.written;
    if (memoryOverlaps(writes, reads) || (readSlots.size > 0 && allSlots)) return false;
    for (const slot of readSlots) if (writeSlots.has(slot)) return false;
    return directUses(instr).every((use) => {
      const definition = this.definitions.get(use);
      return !definition || isConstant(definition) || this.moved.has(definition);
    });
  }

  private mayRunEarly(instr: IrInstr): boolean {
    if (neverFails(instr)) return true;
    const receiver = receiverOf(instr);
    if (receiver !== undefined) return this.certain || this.present.has(receiver);
    const operation = runtimeOperation(instr);
    return this.certain && operation !== undefined && !operation.creates && !operation.throws;
  }

  private move(instr: IrInstr): void {
    this.moved.add(instr);
    const constants = new Map<IrValueId, IrValueId>();
    for (const use of directUses(instr)) {
      const definition = this.definitions.get(use);
      if (definition && isConstant(definition)) constants.set(use, this.constantInFront(use, definition));
    }
    this.front.push(renameDirectOperands(instr, constants));
  }

  private constantInFront(value: IrValueId, definition: IrInstr): IrValueId {
    let copy = this.constants.get(value);
    if (copy === undefined) {
      copy = this.freshValue();
      this.constants.set(value, copy);
      this.front.push({ ...definition, result: copy });
    }
    return copy;
  }

  private readonly withoutMoved = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) =>
      this.moved.has(instr) ? [] : instr.kind === "labeled.block" ? mapNestedBuffers(instr, this.withoutMoved) : instr,
    );
}
