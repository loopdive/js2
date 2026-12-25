// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What an f64 that is the key of an element is used for (#9313).
 *
 * An access asks whether its key is an index: `f64(i32(key)) == key && i32(key) < length`. A key that fails the first
 * test may have any i32, because nothing looks at it. And a variable that each pass of a loop moves by a constant can
 * keep its index beside it, so the conversion happens where the loop starts and not at each access.
 */
import { numberComparisonOf } from "../../shared/contracts/number-comparisons.js";
import {
  directUses,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrUnary,
  type IrValueId,
} from "../core/nodes.js";
import type { FunctionUses } from "./function-uses.js";
import { hidesSlotUses } from "./slot-ssa.js";
import { decidedComparisons } from "./slot-tests.js";
import type { IrDefinitions } from "./value-ranges.js";

const isConversion = (def: IrInstr | undefined): def is IrInstrUnary =>
  def?.kind === "unary" && def.op === "i32.trunc_sat_f64_s";

/** The conversion of `f64(i32(key)) == key`, the test that `key` is an int32. */
export function testedConversion({ op, lhs, rhs }: IrInstrBinary, defs: IrDefinitions): IrInstrUnary | undefined {
  const widened = defs.get(lhs);
  if (op !== "f64.eq" || widened?.kind !== "unary" || widened.op !== "f64.convert_i32_s") return undefined;
  const conversion = defs.get(widened.rand);
  return isConversion(conversion) && conversion.rand === rhs ? conversion : undefined;
}

/** The conversions whose i32 only counts where the test holds that the key is that i32. */
export function indexConversionsOf(
  fn: IrFunction,
  defs: IrDefinitions,
  { users, passedOn }: FunctionUses,
): ReadonlySet<IrInstrUnary> {
  const tested = [...defs.values()].flatMap((def) => (def.kind === "binary" && testedConversion(def, defs)) || []);
  const conversions = new Set(tested.filter(({ result }) => !passedOn.has(result!)));
  if (conversions.size === 0) return conversions;
  const isTestOf = (value: IrValueId, conversion: IrInstrUnary): boolean => {
    const def = defs.get(value);
    return def?.kind === "binary" && testedConversion(def, defs) === conversion;
  };
  /** `user` is the test, or a comparison that counts only together with it. Neither does more than answer. */
  const isPartOfTest = (user: IrInstr, conversion: IrInstrUnary): boolean =>
    (user.kind === "unary" || (user.kind === "binary" && numberComparisonOf(user.op) !== undefined)) &&
    !passedOn.has(user.result!) &&
    (users.get(user.result!) ?? []).every(
      (own) =>
        own.kind === "binary" &&
        (isTestOf(own.result!, conversion) ||
          (own.op === "i32.and" && [own.lhs, own.rhs].some((operand) => isTestOf(operand, conversion)))),
    );
  const visit = (buffer: readonly IrInstr[], before: ReadonlySet<IrInstrUnary>): void => {
    let known = before;
    const knownIf = (condition: IrValueId): ReadonlySet<IrInstrUnary> =>
      new Set([...known, ...knownWhere(condition, defs)]);
    for (const instr of buffer) {
      for (const use of directUses(instr)) {
        const def = defs.get(use);
        if (isConversion(def) && !known.has(def) && !isPartOfTest(instr, def)) conversions.delete(def);
      }
      forEachNestedBuffer(instr, (nested) => {
        const isThen = (instr.kind === "if" || instr.kind === "if.stmt") && nested === instr.then;
        visit(nested, isThen ? knownIf(instr.cond) : known);
      });
      // (#9479) Behind a test that the other way jumps away from.
      if (instr.kind === "if.stmt" && instr.else.at(-1)?.kind === "br.label") known = knownIf(instr.cond);
    }
  };
  for (const { instrs } of fn.blocks) visit(instrs, new Set());
  return conversions;
}

/** The conversions that are exact where `condition` holds. */
const knownWhere = (condition: IrValueId, defs: IrDefinitions): readonly IrInstrUnary[] =>
  [...decidedComparisons(condition, true, defs)].flatMap(
    ([comparison, holds]) => (holds && testedConversion(comparison, defs)) || [],
  );

/** `from + by`, which moves an index by `by` too. */
export interface IndexStep {
  readonly from: IrValueId;
  readonly by: number;
}

/**
 * The i64 is the number as long as f64 does not round, which starts at 2^53. With steps this small, no program runs long
 * enough to come there from an int32 and back.
 */
const MAX_STEP = 1 << 10;

export function indexStepOf(def: IrInstr | undefined, defs: IrDefinitions): IndexStep | undefined {
  if (def?.kind !== "binary" || (def.op !== "f64.add" && def.op !== "f64.sub")) return undefined;
  const constantOf = (value: IrValueId): number | undefined => {
    const constant = defs.get(value);
    if (constant?.kind !== "const" || constant.value.kind !== "f64") return undefined;
    const { value: by } = constant.value;
    return Number.isInteger(by) && Math.abs(by) <= MAX_STEP ? by : undefined;
  };
  const right = constantOf(def.rhs);
  if (right !== undefined) return { from: def.lhs, by: def.op === "f64.add" ? right : -right };
  const left = def.op === "f64.add" ? constantOf(def.lhs) : undefined;
  return left === undefined ? undefined : { from: def.rhs, by: left };
}

/** The f64 variables that a key is computed from by steps, and that a loop moves by steps. */
export function indexVariablesOf(
  fn: IrFunction,
  defs: IrDefinitions,
  { slots }: FunctionUses,
  conversions: ReadonlySet<IrInstrUnary>,
): ReadonlySet<number> {
  if (hidesSlotUses(fn)) return new Set();
  /** The variable that `value` is some steps away from. */
  const variableOf = (value: IrValueId): number | undefined => {
    let def = defs.get(value);
    for (let step = indexStepOf(def, defs); step; step = indexStepOf(def, defs)) def = defs.get(step.from);
    return def?.kind === "slot.read" ? def.slotIndex : undefined;
  };
  const moved = new Set<number>();
  const visit = (buffer: readonly IrInstr[], inLoop: boolean): void => {
    for (const instr of buffer) {
      if (inLoop && instr.kind === "slot.write" && variableOf(instr.value) === instr.slotIndex)
        moved.add(instr.slotIndex);
      const isLoop = instr.kind === "while.loop" || instr.kind === "for.loop";
      forEachNestedBuffer(instr, (nested) => visit(nested, inLoop || isLoop));
    }
  };
  for (const { instrs } of fn.blocks) visit(instrs, false);
  const keys = new Set([...conversions].map(({ rand }) => variableOf(rand)));
  return new Set([...moved].filter((slot) => keys.has(slot) && slots.get(slot)!.writes));
}
