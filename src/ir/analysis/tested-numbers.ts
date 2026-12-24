// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  collectTerminatorUses,
  directUses,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrIntrinsic,
  type IrValueId,
} from "../core/nodes.js";

/** A number test or an unbox. */
export const isNumberReader = (instr: IrInstr): instr is IrInstrIntrinsic =>
  instr.kind === "intrinsic" && !instr.provider && ["js.value.is_number", "js.number.unbox"].includes(instr.id);

export interface NumberTests {
  /** The candidates that need no box but where a test failed. */
  readonly passed: ReadonlySet<IrValueId>;
  /** The values that a condition tests, itself or as part of a conjunction. */
  readonly of: ReadonlyMap<IrValueId, readonly IrValueId[]>;
}

/**
 * (#9048) Those of `candidates` that a number test, an unbox or an instruction that `isCopy` reads, and that every
 * other instruction reads only where such a test failed: there alone the number needs its box. It gets one per use, so a use in a
 * loop that the value is not computed in rules the value out.
 */
export function testedAsNumbers(
  fn: IrFunction,
  candidates: ReadonlySet<IrValueId>,
  isCopy: (instr: IrInstr) => boolean = () => false,
): NumberTests {
  const testsOf = new Map<IrValueId, readonly IrValueId[]>();
  const tested = new Set<IrValueId>();
  const boxed = new Set<IrValueId>();
  const failed: IrValueId[] = [];
  /** The block, loop or other region that arms alone lead up to, here and at each candidate. */
  let region: object = {};
  const homes = new Map<IrValueId, object>();
  const use = (value: IrValueId) => {
    if (!failed.includes(value) || homes.get(value) !== region) boxed.add(value);
  };
  const visitRegion = (ops: readonly IrInstr[]): void => {
    const outer = region;
    region = {};
    ops.forEach(visit);
    region = outer;
  };
  const visit = (instr: IrInstr): void => {
    if (isNumberReader(instr)) {
      const value = instr.args[0]!;
      if (candidates.has(value)) tested.add(value);
      testsOf.set(instr.result!, [value]);
    } else if (instr.kind === "if" || instr.kind === "if.stmt") {
      instr.then.forEach(visit);
      if (instr.kind === "if") use(instr.thenValue);
      const depth = failed.length;
      failed.push(...(testsOf.get(instr.cond) ?? []));
      instr.else.forEach(visit);
      if (instr.kind === "if") use(instr.elseValue);
      failed.length = depth;
    } else {
      if (instr.kind === "binary" && instr.op === "i32.and")
        testsOf.set(instr.result!, [...(testsOf.get(instr.lhs) ?? []), ...(testsOf.get(instr.rhs) ?? [])]);
      const uses = directUses(instr);
      if (isCopy(instr)) uses.forEach((value) => candidates.has(value) && tested.add(value));
      else uses.forEach(use);
      forEachNestedBuffer(instr, visitRegion);
    }
    if (instr.result !== null && candidates.has(instr.result)) homes.set(instr.result, region);
  };
  for (const block of fn.blocks) {
    visitRegion(block.instrs);
    collectTerminatorUses(block).forEach(use);
  }
  for (const value of boxed) tested.delete(value);
  return { passed: tested, of: testsOf };
}
