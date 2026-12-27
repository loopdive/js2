// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the passes share that put a copy of a loop into a function (#9050, #9479). */
import { mapDirectUses } from "../core/instruction-fields.js";
import { labelRangeOf, relabelled } from "../core/labels.js";
import {
  forEachInstrDeep,
  asLabelId,
  flatMapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrValueId,
} from "../core/nodes.js";
import type { IrLoop } from "./slot-ssa.js";

/** The instructions of the loops that a pass may put into one function a second time. */
export class CopyBudget {
  private left = 400;

  allows(size: number): boolean {
    return size <= this.left;
  }

  /** Spends `size`, if there is as much left. */
  take(size: number): boolean {
    if (!this.allows(size)) return false;
    this.left -= size;
    return true;
  }
}

/** The instructions of `root`, itself and those inside of it included. */
export function sizeOf(root: IrInstr): number {
  let size = 0;
  forEachInstrDeep(root, () => size++);
  return size;
}

/** `loop` but for `left`. */
export function withoutInstructions(loop: IrLoop, left: ReadonlySet<IrInstr>): IrLoop {
  const without = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => (left.has(instr) ? [] : mapNestedBuffers(instr, without)));
  return mapNestedBuffers(loop, without) as IrLoop;
}

/** How far the labels of a copy are from those of the function, and its labels for the way out of it and past it. */
export interface CopyLabels {
  readonly offset: number;
  readonly exit: IrLabelId;
  readonly skip: IrLabelId;
}

/** The labels of the function are below `range`, and those of the n-th copy between n and n + 1 times it. */
export class LabelRanges {
  private readonly range: number;
  private copies = 0;

  constructor(fn: IrFunction) {
    // Two more than the function has: a copy's own ones.
    this.range = labelRangeOf(fn) + 2;
  }

  next(): CopyLabels {
    const offset = ++this.copies * this.range;
    return { offset, exit: asLabelId(offset + this.range - 1), skip: asLabelId(offset + this.range - 2) };
  }
}

/** A loop once more, with values and labels of its own. What the copy does in another way, its pass says. */
export abstract class LoopCopy {
  /** What each value of the loop is called in the copy. A value from outside of the loop keeps its name. */
  protected readonly values = new Map<IrValueId, IrValueId>();

  protected constructor(
    protected readonly labels: CopyLabels,
    protected readonly fresh: () => IrValueId,
  ) {}

  /** What stands in the copy for an instruction that is part of another one. */
  protected abstract copied(instr: IrInstr): IrInstr[];

  /** `instr` as it is, on the values of the copy. */
  protected renamed(instr: IrInstr): IrInstr {
    const own = this.withOwnLabel(this.withCopiedParts(instr));
    const renamed = mapDirectUses(own, (value) => this.valueOf(value));
    return instr.result === null ? renamed : { ...renamed, result: this.define(instr) };
  }

  protected withOwnLabel(instr: IrInstr): IrInstr {
    return relabelled(instr, this.labels.offset);
  }

  protected withCopiedParts<Instr extends IrInstr>(instr: Instr): Instr {
    return mapNestedBuffers(instr, (buffer) => buffer.flatMap((part) => this.copied(part))) as Instr;
  }

  protected valueOf(value: IrValueId): IrValueId {
    return this.values.get(value) ?? value;
  }

  protected define({ result }: IrInstr): IrValueId {
    const defined = this.fresh();
    this.values.set(result!, defined);
    return defined;
  }
}
