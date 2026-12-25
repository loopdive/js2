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
  if (slots.size === 0 || !slotSsaOf(fn)) return fn;
  const fresh = new FreshValues(fn.valueCount);

  /** Emits a read of the slot of `value`, for what follows. */
  const read = (value: IrValueId, reads: Reads, out: IrInstr[]): void => {
    const slot = slots.get(value);
    if (!slot) return;
    const result = fresh.next();
    out.push({ kind: "slot.read", slotIndex: slot.index, result, resultType: { kind: "val", val: slot.type } });
    reads.set(value, result);
  };
  const store = (value: IrValueId, reads: Reads, out: IrInstr[]): void => {
    const slot = slots.get(value);
    if (!slot) return;
    out.push({ kind: "slot.write", slotIndex: slot.index, value, result: null, resultType: null });
    read(value, reads, out);
  };

  const rewriteBranch = (branch: Branch, reads: Reads, out: IrInstr[]): void => {
    const armOf = (holds: boolean): { reads: Reads; instrs: IrInstr[] } => {
      const arm = { reads: new Map(reads), instrs: [] };
      for (const value of testedBy(branch, holds, defs)) read(value, arm.reads, arm.instrs);
      rewrite(holds ? branch.then : branch.else, arm.reads, arm.instrs);
      return arm;
    };
    const [then, otherwise] = [armOf(true), armOf(false)];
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
      if (isLeft(holds ? branch.else : branch.then))
        for (const value of testedBy(branch, holds, defs)) read(value, reads, out);
  };

  const rewrite = (buffer: readonly IrInstr[], reads: Reads, out: IrInstr[]): void => {
    for (const instr of buffer) {
      if (isBranch(instr)) rewriteBranch(instr, reads, out);
      else
        out.push(mapNestedBuffers(renameDirectOperands(instr, reads), (nested) => rewritten(nested, new Map(reads))));
      if (instr.result !== null) store(instr.result, reads, out);
    }
  };
  const rewritten = (buffer: readonly IrInstr[], reads: Reads): readonly IrInstr[] => {
    const out: IrInstr[] = [];
    rewrite(buffer, reads, out);
    return out;
  };

  const entry: IrInstr[] = [];
  const parameters: Reads = new Map();
  for (const { value } of fn.params) store(value, parameters, entry);
  const blocks = fn.blocks.map((block, index) => {
    const reads: Reads = new Map(index === 0 ? parameters : []);
    const instrs = [...(index === 0 ? entry : []), ...rewritten(block.instrs, reads)];
    return { ...block, instrs, terminator: renameTerminatorOperands(block.terminator, reads) };
  });
  return { ...fn, blocks, slots: [...(fn.slots ?? []), ...slots.values()], valueCount: fresh.count };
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
