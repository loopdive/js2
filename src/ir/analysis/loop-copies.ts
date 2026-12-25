// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the passes share that put a copy of a loop into a function (#9050, #9479). */
import { mapDirectUses } from "../core/instruction-fields.js";
import {
  forEachInstrDeep,
  asLabelId,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrValueId,
} from "../core/nodes.js";
import type { IrLoop } from "./slot-ssa.js";
import { forEachInstr } from "./value-types.js";

const LABEL_FIELDS = ["loopLabel", "label", "breakLabel"] as const;
type Labelled = {
  readonly [field in (typeof LABEL_FIELDS)[number]]?: IrLabelId;
};

/** The instructions of the loops that a pass may put into one function a second time. */
export class CopyBudget {
  private left = 400;

  allows(loop: IrLoop): boolean {
    return sizeOf(loop) <= this.left;
  }

  spend(loop: IrLoop): void {
    this.left -= sizeOf(loop);
  }
}

function sizeOf(root: IrInstr): number {
  let size = 0;
  forEachInstrDeep(root, () => size++);
  return size;
}

/** How far the labels of a copy are from those of the function, and its label for the way out. */
export interface CopyLabels {
  readonly offset: number;
  readonly exit: IrLabelId;
}

/** The labels of the function are below `range`, and those of the n-th copy between n and n + 1 times it. */
export class LabelRanges {
  private readonly range: number;
  private copies = 0;

  constructor(fn: IrFunction) {
    // One more than the function has: a copy's own exit.
    let range = 1;
    forEachInstr(fn, (instr) => {
      for (const field of LABEL_FIELDS) range = Math.max(range, ((instr as Labelled)[field] ?? -1) + 2);
    });
    this.range = range;
  }

  next(): CopyLabels {
    const offset = ++this.copies * this.range;
    return { offset, exit: asLabelId(offset + this.range - 1) };
  }
}

/** `instr` with the labels it names or sets moved up by `offset`. */
function relabelled(instr: IrInstr, offset: number): IrInstr {
  const moved = LABEL_FIELDS.flatMap((field) => {
    const label = (instr as Labelled)[field];
    return label === undefined ? [] : [[field, asLabelId(label + offset)] as const];
  });
  return moved.length === 0 ? instr : { ...instr, ...Object.fromEntries(moved) };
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
    const own = relabelled(this.withCopiedParts(instr), this.labels.offset);
    const renamed = mapDirectUses(own, (value) => this.valueOf(value));
    return instr.result === null ? renamed : { ...renamed, result: this.define(instr) };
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
