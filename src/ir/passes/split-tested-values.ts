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
import { forEachBodyInstruction, suspendsFunction } from "../core/node-questions.js";
import {
  directUses,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";
import { FreshValues } from "./rewriting.js";

type Branch = IrInstrIf | IrInstrIfStmt;
/** The last read of each tested value. */
type Reads = Map<IrValueId, IrValueId>;

const isBranch = (instr: IrInstr): instr is Branch => instr.kind === "if" || instr.kind === "if.stmt";

/** What a branch compares, as far as it is decided on the way where its condition holds, or on the other one. */
function testedBy({ cond }: Branch, holds: boolean, defs: IrDefinitions): readonly IrValueId[] {
  const comparisons = [...decidedComparisons(cond, holds, defs).keys()];
  return comparisons.flatMap(({ op, lhs, rhs }) => (testedRelationOf(op) ? [lhs, rhs] : []));
}

export function splitTestedValues(fn: IrFunction): IrFunction {
  if (suspendsFunction(fn)) return fn;
  const defs = definitionsOf(fn);
  const slots = slotsOfTestedValues(fn, defs);
  return slots.size > 0 && slotSsaOf(fn) ? new TestedValues(fn, defs, slots).split() : fn;
}

class TestedValues {
  private readonly fresh: FreshValues;

  constructor(
    private readonly fn: IrFunction,
    private readonly defs: IrDefinitions,
    private readonly slots: ReadonlyMap<IrValueId, IrSlotDef>,
  ) {
    this.fresh = new FreshValues(fn.valueCount);
  }

  split(): IrFunction {
    const { fn, slots } = this;
    const blocks = fn.blocks.map((block, index) => {
      const reads: Reads = new Map();
      const instrs: IrInstr[] = [];
      if (index === 0) for (const { value } of fn.params) this.store(value, reads, instrs);
      this.rewrite(block.instrs, reads, instrs);
      return { ...block, instrs, terminator: renameTerminatorOperands(block.terminator, reads) };
    });
    return { ...fn, blocks, slots: [...(fn.slots ?? []), ...slots.values()], valueCount: this.fresh.count };
  }

  /** Emits a read of the slot of `value`, for what follows. */
  private read(value: IrValueId, reads: Reads, out: IrInstr[]): void {
    const slot = this.slots.get(value);
    if (!slot) return;
    const result = this.fresh.next();
    out.push({ kind: "slot.read", slotIndex: slot.index, result, resultType: { kind: "val", val: slot.type } });
    reads.set(value, result);
  }

  private store(value: IrValueId, reads: Reads, out: IrInstr[]): void {
    const slot = this.slots.get(value);
    if (!slot) return;
    out.push({ kind: "slot.write", slotIndex: slot.index, value, result: null, resultType: null });
    this.read(value, reads, out);
  }

  private rewrite(buffer: readonly IrInstr[], reads: Reads, out: IrInstr[]): void {
    for (const instr of buffer) {
      if (isBranch(instr)) this.rewriteBranch(instr, reads, out);
      else out.push(this.withNestedBuffers(renameDirectOperands(instr, reads), reads));
      if (instr.result !== null) this.store(instr.result, reads, out);
    }
  }

  private withNestedBuffers(instr: IrInstr, reads: Reads): IrInstr {
    return mapNestedBuffers(instr, (buffer) => {
      const out: IrInstr[] = [];
      this.rewrite(buffer, new Map(reads), out);
      return out;
    });
  }

  private rewriteBranch(branch: Branch, reads: Reads, out: IrInstr[]): void {
    const then = this.armOf(branch, true, reads);
    const otherwise = this.armOf(branch, false, reads);
    const arms = { cond: reads.get(branch.cond) ?? branch.cond, then: then.instrs, else: otherwise.instrs };
    if (branch.kind === "if") {
      const thenValue = then.reads.get(branch.thenValue) ?? branch.thenValue;
      const elseValue = otherwise.reads.get(branch.elseValue) ?? branch.elseValue;
      out.push({ ...branch, ...arms, thenValue, elseValue });
      return;
    }
    out.push({ ...branch, ...arms });
    // Only one way may lead here.
    for (const holds of [true, false])
      if (isLeft(holds ? branch.else : branch.then)) this.readTested(branch, holds, reads, out);
  }

  private armOf(branch: Branch, holds: boolean, reads: Reads): { reads: Reads; instrs: IrInstr[] } {
    const arm = { reads: new Map(reads), instrs: [] };
    this.readTested(branch, holds, arm.reads, arm.instrs);
    this.rewrite(holds ? branch.then : branch.else, arm.reads, arm.instrs);
    return arm;
  }

  private readTested(branch: Branch, holds: boolean, reads: Reads, out: IrInstr[]): void {
    for (const value of testedBy(branch, holds, this.defs)) this.read(value, reads, out);
  }
}

/** A slot for each number that a branch tests and that something else uses too. */
function slotsOfTestedValues(fn: IrFunction, defs: IrDefinitions): ReadonlyMap<IrValueId, IrSlotDef> {
  const tested = new Set<IrValueId>();
  const used = new Set<IrValueId>();
  forEachBodyInstruction(fn, (instr) => {
    if (instr.kind !== "binary" || !testedRelationOf(instr.op)) for (const use of directUses(instr)) used.add(use);
    if (isBranch(instr))
      for (const holds of [true, false]) for (const value of testedBy(instr, holds, defs)) tested.add(value);
  });
  const types = irValueTypes(fn);
  const slots = new Map<IrValueId, IrSlotDef>();
  for (const value of tested) {
    const type = asVal(types.get(value)!);
    const isNumber = type?.kind === "f64" || (type?.kind === "i32" && !type.boolean);
    // The reads of a slot have what its tests say already.
    const kind = defs.get(value)?.kind;
    if (!isNumber || !used.has(value) || kind === "const" || kind === "slot.read") continue;
    const index = (fn.slots?.length ?? 0) + slots.size;
    slots.set(value, { index, name: `tested${value}`, type });
  }
  return slots;
}

/** Nothing gets to the end of `arm`. */
function isLeft(arm: readonly IrInstr[]): boolean {
  const last = arm.at(-1)?.kind;
  return last === "br.label" || last === "early.return" || last === "throw";
}
