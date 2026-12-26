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
import { grouped, numberBoxes, slotAccesses } from "../analysis/number-homes.js";
import { type SlotDef, slotSsaOf, type SlotValue, unguarded } from "../analysis/slot-ssa.js";
import {
  flatMapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrSlotRead,
  type IrInstrSlotWrite,
  type IrValueId,
} from "../core/nodes.js";
import { F64, PartsCode } from "./number-parts.js";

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
      if (def.kind === "write") this.#writes.set(def.write, def);
      else if (def.kind === "entry") this.#start = def;
      else for (const input of def.inputs.map(unguarded)) if (found.push(input)) this.#join(def, input);
    }
    return true;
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

export function splitVariables(fn: IrFunction): IrFunction {
  const { slots: candidates, reads, writes } = slotAccesses(fn);
  const writesTo = grouped(writes, ({ slotIndex }) => slotIndex);
  for (const slot of candidates) if (writesTo(slot).length === 0) candidates.delete(slot);
  const ssa = candidates.size > 0 ? slotSsaOf(fn) : undefined;
  if (!ssa) return fn;

  const definitions = new Definitions();
  for (const [read, slot] of reads)
    if (candidates.has(slot) && !definitions.add(ssa.reaching.get(read)!)) candidates.delete(slot);

  /** What stands for the assignments that belong together with this one, or that the read sees. */
  const useOf = (instr: IrInstrSlotRead | IrInstrSlotWrite): SlotValue | undefined =>
    instr.kind === "slot.write" ? definitions.ofWrite(instr) : seenBy(instr.result!);
  const seenBy = (read: IrValueId): SlotValue => definitions.of(unguarded(ssa.reaching.get(read)!));
  const boxes = numberBoxes(fn);
  const readsOf = grouped(reads.keys(), (read) => reads.get(read)!);
  const slots = [...fn.slots!];
  const variables = new Map<number, ReadonlyMap<SlotValue | undefined, Variable>>();
  for (const slot of candidates) {
    const written = grouped(writesTo(slot), useOf);
    const uses = new Set([...readsOf(slot).map(seenBy), ...writesTo(slot).flatMap((write) => useOf(write) ?? [])]);
    const { name, type } = slots[slot]!;
    const variableOf = (use: SlotValue, index: number): Variable => {
      const holdsNumbers = !definitions.isFromStart(use) && written(use).every(({ value }) => boxes.has(value));
      const slotIndex = index === 0 ? slot : slots.length;
      slots[slotIndex] = { index: slotIndex, name, type: holdsNumbers ? { kind: "f64" } : type };
      return { slotIndex, holdsNumbers };
    };
    variables.set(slot, new Map([...uses].map((use, index) => [use, variableOf(use, index)])));
  }

  const code = new PartsCode(fn.valueCount);
  const boxOf = (number: IrValueId, { result, resultType, site }: IrInstrSlotRead): IrInstr => {
    const [[box]] = code.intrinsic("js.number.box", number, { site });
    return { ...box!, result, resultType };
  };
  const rewrite = (instrs: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(instrs, (instr) => {
      if ((instr.kind !== "slot.read" && instr.kind !== "slot.write") || !variables.has(instr.slotIndex))
        return mapNestedBuffers(instr, rewrite);
      const variable = variables.get(instr.slotIndex)!.get(useOf(instr));
      if (!variable) return []; // No read sees the assignment.
      const { slotIndex, holdsNumbers } = variable;
      if (!holdsNumbers) return { ...instr, slotIndex };
      if (instr.kind === "slot.write") return { ...instr, slotIndex, value: boxes.get(instr.value)! };
      const result = code.fresh();
      return [{ ...instr, slotIndex, result, resultType: F64 }, boxOf(result, instr)];
    });
  const blocks = fn.blocks.map((block) => ({ ...block, instrs: rewrite(block.instrs) }));
  return { ...fn, blocks, slots, valueCount: code.valueCount };
}
