// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9686) Gives each use of a local variable of unknown type a variable of its own. Code that a minifier has written
 * uses one name for several things, one after the other:
 *
 *     x = body.R; … x.col1 …; x = a * b; … x + 1 …
 *
 * Assignments belong together where one read can see both. Those that no read sees go. A variable that then only gets
 * numbers holds them without a box.
 */
import { grouped } from "../analysis/grouped.js";
import { numberBoxes, slotAccesses } from "../analysis/number-homes.js";
import { type SlotDef, slotSsaOf, type SlotValue, unguarded } from "../analysis/slot-ssa.js";
import {
  asValueId,
  type IrFunction,
  type IrInstr,
  type IrInstrSlotRead,
  type IrInstrSlotWrite,
  type IrSlotDef,
} from "../core/nodes.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import {
  changeFunction,
  dropInstruction,
  recastInstruction,
  replaceInstruction,
  rewriteInstructions,
} from "../packed/edits.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { intrinsicOf } from "./new-values.js";
import { F64 } from "./number-parts.js";

/** What the reads of the slots see, joined where one read can see both. */
class Definitions {
  readonly #above = new Map<SlotValue, SlotValue>();
  readonly #known = new Set<SlotValue>();
  readonly #writes = new Map<IrInstr, SlotValue>();
  #start: SlotValue | undefined;

  /** The definition that stands for all that `def` is joined with. */
  of(def: SlotValue): SlotValue {
    let top = def;
    for (let above = this.#above.get(top); above; above = this.#above.get(top)) top = above;
    return top;
  }

  /** The same for an assignment, unless no read sees it. */
  ofWrite(write: IrInstrSlotWrite): SlotValue | undefined {
    const def = this.#writes.get(write);
    return def && this.of(def);
  }

  /** Whether `def` is joined with what a variable holds before its first assignment. */
  isFromStart = (def: SlotValue): boolean => this.#start !== undefined && this.of(this.#start) === def;

  /** Joins what a read sees. False where that is not known. */
  add(seen: SlotDef): boolean {
    const found = [unguarded(seen)];
    for (const def of found) {
      if (def.kind === "unknown") return false;
      if (this.#known.has(def)) continue;
      this.#known.add(def);
      if (def.kind === "write") this.#addWrite(def);
      else if (def.kind === "entry") this.#start = def;
      else for (const input of def.inputs.map(unguarded)) if (found.push(input)) this.#join(def, input);
    }
    return true;
  }

  /** The handler of a `try` sees each assignment in it as a definition of its own. */
  #addWrite(def: SlotValue & { readonly kind: "write" }): void {
    const before = this.#writes.get(def.write);
    if (before) this.#join(before, def);
    else this.#writes.set(def.write, def);
  }

  #join(one: SlotValue, other: SlotValue): void {
    const [top, below] = [this.of(one), this.of(other)];
    if (top !== below) this.#above.set(below, top);
  }
}

/** Where the assignments that belong together go. */
interface Variable {
  readonly slotIndex: number;
  readonly holdsNumbers: boolean;
}

/** The uses of the slots that change, and all slots after that. */
interface Split {
  readonly slots: readonly IrSlotDef[];
  /** By the value of the read. */
  readonly ofRead: ReadonlyMap<number, Variable>;
  /** Undefined where no read sees the assignment. */
  readonly ofWrite: ReadonlyMap<IrInstr, Variable | undefined>;
  readonly boxes: ReadonlyMap<number, number>;
}

export function splitVariables(fn: IrFunction): IrFunction {
  const split = splitOf(readingOf(fn));
  if (!split) return fn;
  return onPacked(fn, (packed) => {
    rewriteInstructions(packed, (instr, out) => rewrite(packed, instr, out, split));
    changeFunction(packed, { slots: split.slots });
    return true;
  });
}

function splitOf(packed: PackedFunction): Split | undefined {
  const { fn, sources } = packed;
  const { slots: candidates, reads, writes } = slotAccesses(packed);
  const writesTo = grouped(writes, ({ slot }) => slot);
  for (const slot of candidates) if (writesTo(slot).length === 0) candidates.delete(slot);
  const ssa = candidates.size > 0 ? slotSsaOf(fn) : undefined;
  if (!ssa) return undefined;

  const definitions = new Definitions();
  const reaching = (read: number): SlotDef => ssa.reaching.get(asValueId(read))!;
  for (const [read, slot] of reads)
    if (candidates.has(slot) && !definitions.add(reaching(read))) candidates.delete(slot);

  /** What stands for the assignments that belong together and that the read sees, or that this one is among. */
  const seenBy = (read: number): SlotValue => definitions.of(unguarded(reaching(read)));
  const sourceOf = ({ instr }: { readonly instr: number }) => sources[instr] as IrInstrSlotWrite;
  const boxes = numberBoxes(packed);
  const readsOf = grouped(reads.keys(), (read) => reads.get(read)!);
  const slots = [...(fn.slots ?? [])];
  const ofRead = new Map<number, Variable>();
  const ofWrite = new Map<IrInstr, Variable | undefined>();
  for (const slot of candidates) {
    const writesOf = grouped(writesTo(slot), (write) => definitions.ofWrite(sourceOf(write)));
    const uses = new Set(readsOf(slot).map(seenBy));
    const holdsNumbers = (use: SlotValue): boolean =>
      !definitions.isFromStart(use) && writesOf(use).every(({ value }) => boxes.has(value));
    // Without a number to gain, one variable stays one: loops that build a string are known by it.
    if (![...uses].some(holdsNumbers)) continue;
    const variables = new Map<SlotValue | undefined, Variable>();
    const whole = slots[slot]!;
    for (const use of uses) {
      const slotIndex = variables.size === 0 ? slot : slots.length;
      variables.set(use, { slotIndex, holdsNumbers: holdsNumbers(use) });
      slots[slotIndex] = { ...whole, index: slotIndex, ...(holdsNumbers(use) && { type: { kind: "f64" } }) };
    }
    for (const read of readsOf(slot)) ofRead.set(read, variables.get(seenBy(read))!);
    for (const write of writesTo(slot))
      ofWrite.set(sourceOf(write), variables.get(definitions.ofWrite(sourceOf(write))));
  }
  return ofRead.size + ofWrite.size > 0 ? { slots, ofRead, ofWrite, boxes } : undefined;
}

function rewrite(packed: PackedFunction, instr: number, out: BufferWriter, { ofRead, ofWrite, boxes }: Split): void {
  const source = packed.sources[instr]!;
  if (ofWrite.has(source)) {
    const variable = ofWrite.get(source);
    if (!variable) {
      dropInstruction(packed, instr, undefined);
      return;
    }
    recastInstruction(packed, instr, { ...source, slotIndex: variable.slotIndex } as IrInstr);
    if (variable.holdsNumbers) packed.setOperand(instr, 0, boxes.get(packed.operandOf(instr, 0))!);
  } else if (source.kind === "slot.read" && ofRead.has(source.result!)) {
    const { slotIndex, holdsNumbers } = ofRead.get(source.result!)!;
    if (holdsNumbers) readNumber(packed, instr, { ...source, slotIndex }, out);
    else recastInstruction(packed, instr, { ...source, slotIndex });
  }
  out.add(instr);
}

/** Puts the number that `read` finds in `out`, and makes `instr` the box of it. */
function readNumber(packed: PackedFunction, instr: number, read: IrInstrSlotRead, out: BufferWriter): void {
  const result = asValueId(packed.newValue());
  out.push({ ...read, result, resultType: F64 });
  const box = intrinsicOf("js.number.box", result, read.result!, read);
  replaceInstruction(packed, instr, { ...box, resultType: read.resultType });
}
