// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 Ty, Str2) The dynamic-value legalization of `typeof`: its answer as a string, and its comparison with a literal
 * (`typeof-comparisons.ts`), which is a tag test on the operand. (#8039) Both answer for a proxy what its target does, but
 * (#9722) a proxy of the object that emulates `undefined` is a function.
 */
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { whereEmulating } from "./dynamic-undefined-emulation.js";
import { KINDS_OF_TYPEOF } from "./dynamic-value-kinds.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, booleanConst, withSense } from "./dynamic-value-types.js";
import { throughProxies } from "./proxy-target-checks.js";
import type { TypeofComparison } from "./typeof-comparisons.js";

export function typeofAnswer(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId): IrInstr[] {
  const emulating: Arm = (r) => [b.text("undefined", r)];
  const answer: Arm = (r) => {
    const checked = throughProxies(b, instr, value);
    return [...checked.instrs, ...b.typeofText(instr, checked.base, r)];
  };
  return whereEmulating(b, instr, value, emulating, answer, instr.result!, instr.resultType!);
}

/** The comparison into the result of `instr`. A literal no admitted kind answers is constant. */
export function typeofComparison(b: ObjectStaticBuilders, instr: IrInstr, comparison: TypeofComparison): IrInstr[] {
  const { operand, literal, negate } = comparison;
  // (#9635) `typeof` of a proxy asks what the proxy stands for, which can be of every other admitted kind.
  const operandKinds = b.kinds.kindsOf(operand);
  const proxy = operandKinds.includes("proxy");
  const held = proxy ? b.admitted.filter((kind) => kind !== "proxy") : operandKinds;
  const kinds = KINDS_OF_TYPEOF.get(literal);
  const possible = held.filter((kind) => kinds?.includes(kind));
  const answer: Arm = (r) => {
    if (possible.length === 0 || possible.length === held.length)
      return [booleanConst((possible.length !== 0) !== negate, r)];
    const { base, instrs } = throughProxies(b, instr, operand);
    const shapes = !proxy && possible.includes("object") && !forcesMiss() ? b.program.objectCarriers?.() : undefined;
    // Count the realm root and, when possible, null. The general object test excludes all
    // other admitted kinds and tests null a second time when it too can answer "object".
    const direct = shapes && shapes.length + possible.length < held.length;
    const question: Arm = (is) => {
      if (!direct) return b.anyKind(instr, possible, base, is);
      const tests: Arm[] = [(r) => [realmCall("js.object.is-ordinary-carrier", [base], r)]];
      for (const targetShape of shapes)
        tests.push((result) => [{ kind: "class.instanceof", value: base, targetShape, result, resultType: BOOLEAN }]);
      if (possible.includes("null")) tests.push((r) => b.kindTest(instr, "null", base, r));
      return b.disjunction(tests, is).instrs;
    };
    return [...instrs, ...withSense(b.fresh, { ...instr, result: r }, negate, question)];
  };
  const emulating: Arm = (r) => [booleanConst((literal === "undefined") !== negate, r)];
  return whereEmulating(b, instr, operand, emulating, answer, instr.result!, instr.resultType!);
}
