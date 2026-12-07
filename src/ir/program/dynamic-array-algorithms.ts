// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7914) The Array.prototype algorithms the realm answers (`NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`), one table, and the
 * form a rung answers with. Where the program shares them (`LegalizationProgram.sharedBuiltinAlgorithms`), each is one
 * function of the program, `(this, args) -> value` over an argument vector, lifted like OrdinaryToPrimitive's
 * (`src/ir/shared-helpers.ts`): a rung calls the algorithm's helper symbol, whose function's body the
 * legalization writes as the algorithm ({@link sharedArrayAlgorithmBody}). A method call's site passes its arguments as
 * a new vector; the realm's built-in caller passes its own. Elsewhere a rung writes the algorithm in place.
 */
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import { IR_CLOSURE_ARGUMENTS, IR_CLOSURE_VECTOR_OF } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { NATIVE_ARRAY_PROTOTYPE_ALGORITHMS } from "../../runtime/contracts/native-realm-catalog.js";
import type { ReceiverCall, Call } from "./builtin-method-algorithms.js";
import { arrayCallback } from "./dynamic-array-callback.js";
import { arrayConcat } from "./dynamic-array-concat.js";
import { arraySlice, arraySplice } from "./dynamic-array-copy.js";
import { arraySearch } from "./dynamic-array-index-of.js";
import { arrayJoin, arrayToLocaleString, arrayToString } from "./dynamic-array-join.js";
import { arrayPop } from "./dynamic-array-pop.js";
import { arrayPush } from "./dynamic-array-push.js";
import { argumentOf } from "./dynamic-function-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { closureCall } from "./dynamic-realm-calls.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, numberConst } from "./dynamic-value-types.js";

type Algorithm = (b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId) => IrInstr[];
export type ArrayAlgorithm = (typeof NATIVE_ARRAY_PROTOTYPE_ALGORITHMS)[number];

const ARRAY_ALGORITHMS: Readonly<Record<ArrayAlgorithm, Algorithm>> = {
  concat: arrayConcat,
  pop: arrayPop,
  push: arrayPush,
  indexOf: arraySearch("up"),
  lastIndexOf: arraySearch("down"),
  join: arrayJoin,
  forEach: arrayCallback("forEach"),
  every: arrayCallback("every"),
  some: arrayCallback("some"),
  filter: arrayCallback("filter"),
  map: arrayCallback("map"),
  reduce: arrayCallback("reduce"),
  reduceRight: arrayCallback("reduceRight"),
  slice: arraySlice,
  splice: arraySplice,
  // The realm's join is the form the program's rungs answer with: the shared function where the program shares it.
  toString: (b, call, result) => arrayToString(b, call, arrayRungAlgorithm(b.program, "join"), result),
  toLocaleString: arrayToLocaleString,
};

/** The most leading arguments an algorithm reads by position (indexOf's, the callbacks', slice's, splice's two). */
const FIXED_ARGUMENTS = 2;
/**
 * The operands of one `vector-of`: one fixed-arity callable rather than one per call arity, as wide as the most
 * arguments a site of these methods ordinarily passes (`splice(start, count, item)`). A wider call (push, concat or
 * splice with more items) splices further vectors on, each copying the vector so far, which only such rare sites pay.
 */
const VECTOR_OF_WIDTH = 3;
const HELPER_PREFIX = "__ir_array_algorithm:";

/** The front end's helper symbol of the shared algorithm `name`: a call of it on `(this, args)` runs the algorithm. */
const arrayAlgorithmHelper = (name: ArrayAlgorithm): string => HELPER_PREFIX + name;

/** The algorithm a helper symbol runs, if it is one. */
export function arrayAlgorithmOfHelper(symbol: string): ArrayAlgorithm | undefined {
  if (!symbol.startsWith(HELPER_PREFIX)) return undefined;
  const name = symbol.slice(HELPER_PREFIX.length);
  return Object.hasOwn(ARRAY_ALGORITHMS, name) ? (name as ArrayAlgorithm) : undefined;
}

/** The name of the shared algorithm's function. */
export const arrayAlgorithmName = (name: ArrayAlgorithm): string => `__array_${name}`;

/** The algorithm a rung of `name` answers with in `program`: the shared function's call, or the algorithm in place. */
export const arrayRungAlgorithm = (program: LegalizationProgram, name: ArrayAlgorithm): Algorithm =>
  program.sharedBuiltinAlgorithms ? sharedCall(name) : ARRAY_ALGORITHMS[name];

/** The call of `name`'s function on the call's `this` and its arguments as a vector (the caller's own, else a new one). */
const sharedCall =
  (name: ArrayAlgorithm): Algorithm =>
  (b, call, result) => {
    const vector =
      call.argumentVector === undefined
        ? vectorOf(b, call.instr, call.args)
        : { instrs: [], value: call.argumentVector };
    const target = irRuntimeFuncRef(arrayAlgorithmHelper(name));
    return [
      ...vector.instrs,
      { kind: "call", target, args: [call.receiver, vector.value], result, resultType: CARRIER },
    ];
  };

/**
 * A new argument vector of `values`: a `vector-of` per three (no arguments: one empty), each after the first spliced
 * onto the vector so far (`arguments`).
 */
function vectorOf(b: ObjectStaticBuilders, instr: IrInstr, values: readonly IrValueId[]) {
  const filler = b.fresh();
  const instrs: IrInstr[] = [b.intrinsic(instr, "js.value.undefined", [], filler)];
  const chunks = Math.max(1, Math.ceil(values.length / VECTOR_OF_WIDTH));
  let vector: IrValueId | undefined;
  for (let chunk = 0; chunk < chunks; chunk++) {
    const part = values.slice(chunk * VECTOR_OF_WIDTH, (chunk + 1) * VECTOR_OF_WIDTH);
    const [count, made] = [b.fresh(), b.fresh()];
    const operands = Array.from({ length: VECTOR_OF_WIDTH }, (_, index) => part[index] ?? filler);
    instrs.push(numberConst(part.length, count), closureCall(IR_CLOSURE_VECTOR_OF, [...operands, count], made));
    if (vector === undefined) {
      vector = made;
      continue;
    }
    const [zero, joined] = [b.fresh(), b.fresh()];
    instrs.push(numberConst(0, zero), closureCall(IR_CLOSURE_ARGUMENTS, [vector, zero, made], joined));
    vector = joined;
  }
  return { instrs, value: vector! };
}

/**
 * The legalized body of the call `instr` of `name`'s helper, `(this, args)`: the algorithm over `this` as any value
 * and the vector's leading arguments, the vector itself for the rest and their count.
 */
export function sharedArrayAlgorithmBody(b: ObjectStaticBuilders, instr: Call, name: ArrayAlgorithm): IrInstr[] {
  const [receiver, vector] = instr.args as [IrValueId, IrValueId];
  const reads = Array.from({ length: FIXED_ARGUMENTS }, (_, index) => argumentOf(b, vector, index));
  const call: ReceiverCall = {
    instr,
    receiver,
    args: reads.map((read) => read.value),
    argumentVector: vector,
    detached: true,
  };
  return [...reads.flatMap((read) => read.instrs), ...ARRAY_ALGORITHMS[name](b, call, instr.result!)];
}
