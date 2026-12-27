// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which conversions of a number to an i32 only make an index (#8964): each user either tests that the i32 is below a
 * length, or runs only where such a test holds. What the conversion answers for a number outside is never seen.
 */
import {
  collectTerminatorUses,
  directUses,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrUnary,
  type IrValueId,
} from "../core/nodes.js";
import { decidedComparisons } from "./slot-tests.js";
import type { IrDefinitions } from "./value-ranges.js";

/** An i32 that is never negative, or a constant of either size. */
export interface TestedLength {
  readonly value: IrValueId;
  readonly constant?: number;
}

/** `length` of the test `index < length`, which reads the index without its sign. */
export function testedLength({ op, rhs }: IrInstrBinary, defs: IrDefinitions): TestedLength | undefined {
  const bound = defs.get(rhs);
  // (#10028) What a vector has is below 2^31.
  if (op === "i32.lt_u" && bound?.kind === "vec.len") return { value: rhs };
  if ((op !== "i32.lt_u" && op !== "i64.lt_u") || bound?.kind !== "const" || !("value" in bound.value))
    return undefined;
  const constant = Number(bound.value.value);
  return constant > 0 ? { value: rhs, constant } : undefined;
}

export interface IndexTest {
  readonly number: IrValueId;
  readonly length: TestedLength;
}

/**
 * The number that `instr` asks to be an index below `length`. A number that may be a fraction or NaN is asked to be an
 * integer first: `trunc(x) == x && i32(x) < length`. Only the access of an element asks so, and its test does nothing else.
 */
export function indexTestOf(instr: IrInstr, defs: IrDefinitions): IndexTest | undefined {
  if (instr.kind === "binary") {
    const length = testedLength(instr, defs);
    const index = defs.get(instr.lhs);
    const isConverted = index?.kind === "unary" && index.op === "i32.trunc_sat_f64_s";
    return length && isConverted ? { number: index.rand, length } : undefined;
  }
  if (instr.kind !== "if" || instr.cond !== instr.elseValue) return undefined;
  const [isInteger, isBelow] = [defs.get(instr.cond), defs.get(instr.thenValue)];
  const test = isBelow && indexTestOf(isBelow, defs);
  // The length of a vector is computed within the branch, and what takes the place of the whole test cannot use it.
  if (test?.length.constant === undefined || isInteger?.kind !== "binary" || isInteger.op !== "f64.eq")
    return undefined;
  const whole = defs.get(isInteger.lhs);
  const isSame = whole?.kind === "unary" && whole.op === "f64.trunc" && whole.rand === test.number;
  return isSame && isInteger.rhs === test.number ? test : undefined;
}

export function indexConversionsOf(fn: IrFunction, defs: IrDefinitions): ReadonlySet<IrInstrUnary> {
  const conversionOf = (value: IrValueId): IrInstrUnary | undefined => {
    const def = defs.get(value);
    return def?.kind === "unary" && def.op === "i32.trunc_sat_f64_s" ? def : undefined;
  };
  const conversions = new Set([...defs.keys()].flatMap((value) => conversionOf(value) ?? []));
  const visit = (buffer: readonly IrInstr[], inside: ReadonlySet<IrValueId>): void => {
    for (const instr of buffer) {
      const isTest = instr.kind === "binary" && testedLength(instr, defs) !== undefined;
      for (const use of isTest ? [] : directUses(instr)) {
        if (!inside.has(use)) conversions.delete(conversionOf(use)!);
      }
      forEachNestedBuffer(instr, (nested) => {
        const isThen = (instr.kind === "if" || instr.kind === "if.stmt") && nested === instr.then;
        visit(nested, isThen ? new Set([...inside, ...testedWhere(instr.cond, defs)]) : inside);
      });
    }
  };
  for (const block of fn.blocks) {
    visit(block.instrs, new Set());
    for (const use of collectTerminatorUses(block)) conversions.delete(conversionOf(use)!);
  }
  return conversions;
}

/** The i32 that are below a length where `condition` holds. */
function testedWhere(condition: IrValueId, defs: IrDefinitions): readonly IrValueId[] {
  return decidedComparisons(condition, true, defs).flatMap(([comparison, holds]) =>
    holds && testedLength(comparison, defs) !== undefined ? [comparison.lhs] : [],
  );
}
