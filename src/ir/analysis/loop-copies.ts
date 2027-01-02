// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the passes share that put a copy of a loop into a function (#9050, #9479). */
import { mapDirectUses } from "../core/instruction-fields.js";
import { labelOf, labelRangeOf, relabelled } from "../core/labels.js";
import {
  forEachInstrDeep,
  asLabelId,
  flatMapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { readSlot, writeSlot } from "../core/statements.js";
import type { IrType } from "../core/types.js";
import { readingOf, usersIn } from "../packed/reading.js";
import { type AllocSiteRegistry, forkAllocInInstr } from "./alloc-registry.js";
import type { IrLoop } from "./slot-ssa.js";

/** The instructions of the loops that a pass may put into one function a second time, or do anything else with. */
export class CopyBudget {
  constructor(private left = 400) {}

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

/**
 * The values from `inside` a loop that code outside of it uses. The condition of a loop runs in any case, so code behind it
 * may read what that computed, but not when the loop no longer runs each time. What is `moved` leaves the loop.
 */
export function valuesReadOutside(
  fn: IrFunction,
  inside: ReadonlySet<IrInstr>,
  moved: ReadonlySet<IrInstr> = new Set(),
): readonly IrValueId[] {
  const { users, isPassedOn } = usersIn(fn);
  const { sources } = readingOf(fn);
  const isRead = (value: IrValueId): boolean =>
    isPassedOn[value] === 1 || [...users.of(value)].some((user) => !inside.has(sources[user]!));
  return [...inside].flatMap((instr) =>
    instr.result !== null && !moved.has(instr) && isRead(instr.result) ? [instr.result] : [],
  );
}

/** The labels that a loop with the instructions `inside` sets. */
export function labelsSetIn(inside: ReadonlySet<IrInstr>): ReadonlySet<IrLabelId> {
  const setting = [...inside].filter(({ kind }) => kind !== "br.label");
  return new Set(setting.flatMap((instr) => labelOf(instr) ?? []));
}

/** Adds a slot like the one at `index` to `slots`. */
export function addSlotLike(slots: IrSlotDef[], index: number, use: string): number {
  const like = slots[index]!;
  return slots.push({ ...like, index: slots.length, name: `${like.name}#${use}` }) - 1;
}

interface OwnSlot {
  readonly index: number;
  readonly type: IrType;
  readonly isHandedBack: boolean;
}

/** The slots that a copy has in the place of variables of the function, whose values it takes and hands back. */
export class OwnSlots {
  private readonly own = new Map<number, OwnSlot>();

  constructor(
    private readonly slots: IrSlotDef[],
    private readonly use: string,
    private readonly fresh: () => IrValueId,
    private readonly place: Pick<IrInstr, "site">,
  ) {}

  /** `isHandedBack`: whether something reads the variable that the copy has written behind it. */
  add(slot: number, type: IrType, isHandedBack: boolean): void {
    this.own.set(slot, { index: addSlotLike(this.slots, slot, this.use), type, isHandedBack });
  }

  /** What the copy has for `slot`. */
  of(slot: number): number {
    return this.own.get(slot)?.index ?? slot;
  }

  /** What stands in front of the copy. */
  taken(): IrInstr[] {
    return [...this.own].flatMap(([slot, { index, type }]) => this.moved(slot, index, type));
  }

  /** What stands at an end of the copy. */
  handedBack(): IrInstr[] {
    return [...this.own].flatMap(([slot, { index, type, isHandedBack }]) =>
      isHandedBack ? this.moved(index, slot, type) : [],
    );
  }

  private moved(from: number, to: number, type: IrType): IrInstr[] {
    const { site } = this.place;
    const value = this.fresh();
    return [
      { ...readSlot(from, value, type), site },
      { ...writeSlot(to, value), site },
    ];
  }
}

/** `loop` but for `left`. */
export function withoutInstructions(loop: IrLoop, left: ReadonlySet<IrInstr>): IrLoop {
  const without = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => (left.has(instr) ? [] : mapNestedBuffers(instr, without)));
  return mapNestedBuffers(loop, without) as IrLoop;
}

/**
 * How far the labels of a copy are from those of the function, and its labels for the ways out of it: at a test that fails,
 * at its end, past it, and past the loop behind it.
 */
export interface CopyLabels {
  readonly offset: number;
  readonly exit: IrLabelId;
  readonly end: IrLabelId;
  readonly skip: IrLabelId;
  readonly done: IrLabelId;
}

/** The labels of the function are below `range`, and those of the n-th copy between n and n + 1 times it. */
export class LabelRanges {
  private readonly range: number;
  private copies = 0;

  constructor(fn: IrFunction) {
    // Four more than the function has: a copy's own ones.
    this.range = labelRangeOf(fn) + 4;
  }

  next(): CopyLabels {
    const offset = ++this.copies * this.range;
    const own = (place: number): IrLabelId => asLabelId(offset + this.range - place);
    return { offset, exit: own(1), end: own(2), skip: own(3), done: own(4) };
  }
}

/** A loop once more, with values and labels of its own. What the copy does in another way, its pass says. */
export abstract class LoopCopy {
  protected constructor(
    protected readonly labels: CopyLabels,
    protected readonly fresh: () => IrValueId,
    /** What each value of the loop is called in the copy. A value from outside of the loop keeps its name. */
    protected readonly values = new Map<IrValueId, IrValueId>(),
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

/** A copy of a loop, or of a turn of it. `own` are the labels that the loop sets: a jump out of it still finds its target. */
export class SecondCopy extends LoopCopy {
  constructor(
    labels: CopyLabels,
    fresh: () => IrValueId,
    private readonly own: ReadonlySet<IrLabelId>,
    private readonly allocations: AllocSiteRegistry | undefined,
    values?: Map<IrValueId, IrValueId>,
  ) {
    super(labels, fresh, values);
  }

  of(instr: IrInstr): IrInstr[] {
    return this.copied(instr);
  }

  protected copied(instr: IrInstr): IrInstr[] {
    return [forkAllocInInstr(this.renamed(instr), this.allocations)];
  }

  protected override withOwnLabel(instr: IrInstr): IrInstr {
    const label = labelOf(instr);
    return label !== undefined && this.own.has(label) ? super.withOwnLabel(instr) : instr;
  }
}
