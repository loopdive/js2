// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which conversions of a number to an i32 only make an index (#8964): each user either tests that the i32 is below a
 * constant length, or runs only where such a test holds. What the conversion answers for a number outside is never seen.
 */
import type { IrFunction, IrInstrBinary, IrValueId } from "../core/nodes.js";
import { Kind, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import { decidedComparisons, type DefinitionOf } from "./slot-tests.js";

/** `length` of the test `index < length`, which reads the index without its sign. */
export function testedLength({ op, rhs }: IrInstrBinary, defs: DefinitionOf): number | undefined {
  const bound = defs.get(rhs);
  if ((op !== "i32.lt_u" && op !== "i64.lt_u") || bound?.kind !== "const" || !("value" in bound.value))
    return undefined;
  const length = Number(bound.value.value);
  return length > 0 ? length : undefined;
}

/** The same for the comparison that answers `value`. */
function lengthTestedBy(value: IrValueId, defs: Definitions): number | undefined {
  const operator = defs.operatorOf(value);
  if (operator !== Op["i32.lt_u"] && operator !== Op["i64.lt_u"]) return undefined;
  return testedLength(defs.get(value) as IrInstrBinary, defs);
}

export interface IndexTest {
  readonly number: IrValueId;
  readonly length: number;
}

/**
 * The number that `value` tells to be an index below `length`. A number that may be a fraction or NaN is asked to be an
 * integer first: `trunc(x) == x && i32(x) < length`. Only the access of an element asks so, and its test does nothing else.
 */
export function indexTestOf(value: IrValueId, defs: Definitions): IndexTest | undefined {
  const kind = defs.kindOf(value);
  if (kind === Kind.binary) {
    const length = lengthTestedBy(value, defs);
    if (length === undefined) return undefined;
    const number = defs.operandUnder(Op["i32.trunc_sat_f64_s"], defs.operandOf(value, 0));
    return number === undefined ? undefined : { number, length };
  }
  if (kind !== Kind.if) return undefined;
  const [isInteger, isBelow] = [defs.operandOf(value, 0), defs.operandOf(value, 1)];
  if (isInteger !== defs.operandOf(value, 2) || defs.operatorOf(isInteger) !== Op["f64.eq"]) return undefined;
  const test = indexTestOf(isBelow, defs);
  if (!test || defs.operandOf(isInteger, 1) !== test.number) return undefined;
  return defs.operandUnder(Op["f64.trunc"], defs.operandOf(isInteger, 0)) === test.number ? test : undefined;
}

/** 1 for the i32 of each such conversion. */
export function indexConversionsOf(fn: IrFunction, defs: Definitions): Uint8Array {
  const packed = readingOf(fn);
  const isIndex = new Uint8Array(defs.range);
  let found = false;
  for (const value of defs.order as Iterable<IrValueId>) {
    if (defs.operatorOf(value) !== Op["i32.trunc_sat_f64_s"]) continue;
    isIndex[value] = 1;
    found = true;
  }
  if (!found) return isIndex;
  const search = new OtherUses(packed, defs, isIndex);
  for (let block = 0; block < packed.blockCount; block++) search.visit(packed.blockFirst[block]!);
  packed.forEachTerminatorUse((value) => (isIndex[value] = 0));
  return isIndex;
}

/** Takes the mark in `isIndex` from each value that something else is done with. */
class OtherUses {
  /** How many of the branches around the place that is visited test that a value is below a length. */
  private readonly tests: Uint16Array;

  constructor(
    private readonly packed: PackedFunction,
    private readonly defs: Definitions,
    private readonly isIndex: Uint8Array,
  ) {
    this.tests = new Uint16Array(defs.range);
  }

  visit(first: number): void {
    const { packed } = this;
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      if (!this.isTest(instr)) this.unmarkOperands(instr);
      const start = packed.buffers[instr]!;
      const end = start + packed.bufferCount[instr]!;
      for (let buffer = start; buffer < end; buffer++)
        if (buffer === start && packed.flagsOf(instr) & Part.isBranch)
          this.visitThen(packed.operandOf(instr, 0), packed.firsts[buffer]!);
        else this.visit(packed.firsts[buffer]!);
    }
  }

  private isTest(instr: number): boolean {
    const { packed, defs } = this;
    return (
      packed.kindOf(instr) === Kind.binary && lengthTestedBy(packed.result[instr]! as IrValueId, defs) !== undefined
    );
  }

  private unmarkOperands(instr: number): void {
    const { packed, isIndex, tests } = this;
    const start = packed.uses[instr]!;
    const end = start + packed.useCount[instr]!;
    for (let use = start; use < end; use++) {
      const value = packed.operands[use]!;
      if (!tests[value]) isIndex[value] = 0;
    }
  }

  /** The buffer from `first` on runs only where `condition` holds. */
  private visitThen(condition: IrValueId, first: number): void {
    const tested = testedWhere(condition, this.defs);
    for (const value of tested) this.tests[value]!++;
    this.visit(first);
    for (const value of tested) this.tests[value]!--;
  }
}

/** The i32 that are below a length where `condition` holds. */
function testedWhere(condition: IrValueId, defs: Definitions): readonly IrValueId[] {
  return decidedComparisons(condition, true, defs).flatMap(([comparison, holds]) =>
    holds && testedLength(comparison, defs) !== undefined ? [comparison.lhs] : [],
  );
}
