// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { numberBoxes, numberJoins, numberSlots } from "../analysis/number-homes.js";
import { isNumberReader } from "../analysis/tested-numbers.js";
import { irValueTypes } from "../analysis/value-types.js";
import { endsInLabeledExit, forEachBodyInstruction, isPlainCarrier, suspendsFunction } from "../core/node-questions.js";
import {
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";

/**
 * V8 compiles a function with thousands of locals and branches in time and memory that grow with their product. A
 * function with more such `if`s than this keeps the rest.
 */
const MAX_JOINS = 32;

/**
 * (#9114) `x >= 0 ? x : x + 1` hands a local variable on, whose number `split-numbers.ts` keeps apart, or the value of
 * another such `if`. As a value of its own it needs a box. As a variable that both arms assign it is one that the pass
 * can split. Only an `if` whose variable it would split becomes one.
 */
export function joinsInSlots(fn: IrFunction): IrFunction {
  if (suspendsFunction(fn)) return fn;
  const candidates = handingOn(fn);
  if (candidates.size === 0) return fn;
  const { fn: tried, slotOf } = inSlots(fn, candidates);
  const boxes = numberBoxes(tried);
  const joins = numberJoins(tried, boxes);
  const split = numberSlots(tried, (value) => boxes.has(value) || joins.has(value));
  const chosen = new Set([...candidates].filter((value) => split.has(slotOf.get(value)!)));
  if (chosen.size === candidates.size) return tried;
  return chosen.size === 0 ? fn : inSlots(fn, chosen).fn;
}

/** The `if`s of unknown type, by their values, that something reads as a number and that hand on a value in parts. */
function handingOn(fn: IrFunction): Set<IrValueId> {
  const types = irValueTypes(fn);
  const read = new Set<IrValueId>();
  /** The values that `split-numbers.ts` may keep in parts. */
  const apart = new Set(numberJoins(fn, numberBoxes(fn)).keys());
  const joins: IrInstrIf[] = [];
  forEachBodyInstruction(fn, (instr) => {
    if (isNumberReader(instr)) read.add(instr.args[0]!);
    else if (instr.kind === "slot.read") apart.add(instr.result!);
    else if (instr.kind === "if") joins.push(instr);
  });
  const candidates = new Set<IrValueId>();
  for (const join of joins) {
    if (candidates.size === MAX_JOINS) break;
    const { result, thenValue, elseValue, alloc } = join;
    if (alloc !== undefined || endsInLabeledExit(join) || !read.has(result!)) continue;
    if (![result!, thenValue, elseValue].every((value) => isPlainCarrier(types.get(value)))) continue;
    if ([thenValue, elseValue].some((value) => apart.has(value))) candidates.add(result!);
  }
  return candidates;
}

/** `fn` with each `if` that gives one of `values` as an assignment in both arms and a read behind it. */
function inSlots(fn: IrFunction, values: ReadonlySet<IrValueId>) {
  const slots: IrSlotDef[] = [...(fn.slots ?? [])];
  const slotOf = new Map<IrValueId, number>();
  const rewrite = (ops: readonly IrInstr[]): IrInstr[] =>
    ops.flatMap((op): IrInstr[] => {
      const instr = mapNestedBuffers(op, rewrite);
      if (instr.kind !== "if" || !values.has(instr.result!)) return [instr];
      const { cond, rare, result, resultType, site } = instr;
      const slotIndex = slots.length;
      slots.push({ index: slotIndex, name: `join${slotIndex}`, type: { kind: "externref" } });
      slotOf.set(result!, slotIndex);
      const arm = (body: readonly IrInstr[], value: IrValueId): IrInstr[] => [
        ...body,
        { kind: "slot.write", slotIndex, value, result: null, resultType: null, site },
      ];
      const then = arm(instr.then, instr.thenValue);
      const otherwise = arm(instr.else, instr.elseValue);
      return [
        { kind: "if.stmt", cond, then, else: otherwise, ...(rare && { rare }), result: null, resultType: null, site },
        { kind: "slot.read", slotIndex, result, resultType, site },
      ];
    });
  const blocks = fn.blocks.map((block) => ({ ...block, instrs: rewrite(block.instrs) }));
  return { fn: { ...fn, blocks, slots }, slotOf };
}
