// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The global functions `parseInt`, `parseFloat`, `isNaN` and `isFinite` (§19.2.2-5) called through a value
 * (`var f = parseInt; f(s)`, `strings.map(parseFloat)`) or a member (`Number.parseInt(s)`). A direct call of the
 * unshadowed name is lowered at its site (`realm/realm-static-call.ts`), from the same realm contracts. `eval` has no
 * rung: a call of it through a value is the run-time abort.
 */
import {
  CALLED_GLOBAL_FUNCTIONS,
  GLOBAL_FUNCTION_IDS,
  NUMBER_PARSERS,
} from "../../runtime/contracts/native-realm-catalog.js";
import type { Algorithm } from "./builtin-method-algorithms.js";
import { identityRung } from "./dynamic-builtin-methods.js";
import { finiteOrNaNTest } from "./dynamic-number-predicates.js";
import { toInt32 } from "./dynamic-number-steps.js";
import { paddedArguments } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { boxedBoolean } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { carried } from "./dynamic-value-types.js";

/** ToString of the text, then ToInt32 of the radix (both `undefined` where absent), then the realm's parser. */
const parse =
  (feature: "js.object.parse-int" | "js.object.parse-float"): Algorithm =>
  (b, { instr, args }, result) => {
    const hasRadix = feature === "js.object.parse-int";
    const { instrs, values } = paddedArguments(b, instr, args, hasRadix ? 2 : 1);
    const [string, text, answer] = [b.fresh(), b.fresh(), b.fresh()];
    const steps = [...instrs, ...b.stringOf(instr, values[0]!, string), carried(string, text)];
    const operands = [text];
    if (hasRadix) {
      const [number, radix] = [b.fresh(), b.fresh()];
      steps.push(...b.toNumber(instr, values[1]!, number), ...toInt32(b, number, radix));
      operands.push(radix);
    }
    return [...steps, realmCall(feature, operands, answer), b.intrinsic(instr, "js.number.box", [answer], result)];
  };

/** ToNumber of the argument, then the test `Number`'s predicate of the name makes of a Number. */
const convertedPredicate =
  (name: "isNaN" | "isFinite"): Algorithm =>
  (b, { instr, args }, result) => {
    const { instrs, values } = paddedArguments(b, instr, args, 1);
    const number = b.fresh();
    return [
      ...instrs,
      ...b.toNumber(instr, values[0]!, number),
      ...boxedBoolean(b, instr, (r) => finiteOrNaNTest(b, name, number, r), result),
    ];
  };

const ALGORITHMS: Readonly<Record<(typeof CALLED_GLOBAL_FUNCTIONS)[number], Algorithm>> = {
  parseInt: parse("js.object.parse-int"),
  parseFloat: parse("js.object.parse-float"),
  isNaN: convertedPredicate("isNaN"),
  isFinite: convertedPredicate("isFinite"),
};

/**
 * The rungs of the global functions a value of `program` may be: those the source reads as values, every one where a
 * member of the global object may be called, and the parsers where `Number`, which holds them too, is.
 */
export const globalFunctionRungs = (program: LegalizationProgram): BuiltinRung[] =>
  CALLED_GLOBAL_FUNCTIONS.filter(
    (name) =>
      program.objects.methodValues.has(name) ||
      program.objects.globalObject ||
      (NUMBER_PARSERS.some((parser) => parser === name) && holdsFamily(program, "wrapper")),
  ).map((name) => identityRung(GLOBAL_FUNCTION_IDS.get(name)!, ALGORITHMS[name], { name, thisless: true }));
