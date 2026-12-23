// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557) The body of the realm's built-in caller (`src/ir/realm/realm-builtin-caller.ts`): the dispatcher's built-in arm
 * calls it with a built-in, the call's `this` (any value) and the call's argument vector. The body is one identity
 * ladder: (#7560) Function.prototype's `call`, `apply` and `bind` and a bound function where the source spells them
 * ({@link functionMethodRungs}), then every built-in a value of the program may be ({@link valueRungs}); any other
 * built-in is the run-time abort, as it was before the caller existed. None of them has a [[Construct]]
 * ({@link heldNonConstructors}).
 *
 * (#8455) The ladder answers a value's built-in by a call of that built-in's shared function
 * ({@link dynamicBuiltinFunction}, the algorithm a method call writes at its site). One body holding every algorithm
 * grew with the built-ins a program holds until an engine took seconds and gigabytes to compile it. In place stay
 * the function methods, which pass the argument vector on, and `String.fromCharCode` and `String.raw`, loops over the
 * whole vector that are no rungs of the held built-ins.
 */
import {
  STRING_FROM_CHAR_CODE,
  STRING_FROM_CHAR_CODE_ID,
  STRING_RAW,
  STRING_RAW_ID,
} from "../../runtime/contracts/native-realm-catalog.js";
import { irRuntimeFuncRef } from "../core/callable-bindings.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { functionMethodRungs, type CallerCall, type FunctionMethodBuilders } from "./dynamic-function-methods.js";
import { heldAsValue, heldBuiltinRungs, type BuiltinRung } from "./dynamic-prototype-methods.js";
import { stringRaw } from "./dynamic-string-raw.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { argumentCount, argumentOf, builtinFunctionHelper, realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { forEachArgument } from "./dynamic-index-loop.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";

/** The most arguments a built-in of `program` reads: `Object.defineProperty`'s three, (#8540) `Atomics.wait`'s four. */
const builtinArguments = (program: LegalizationProgram): number => (holdsFamily(program, "atomics") ? 4 : 3);

/** The rungs of the built-ins a value of `program` may be. */
const valueRungs = (program: LegalizationProgram): BuiltinRung[] =>
  heldBuiltinRungs(program).filter((rung) => heldAsValue(program, rung));

// Variadic String statics consume the original argument vector.
const stringStatics = [
  { name: STRING_FROM_CHAR_CODE, id: STRING_FROM_CHAR_CODE_ID, emit: fromCharCode },
  { name: STRING_RAW, id: STRING_RAW_ID, emit: stringRaw },
];
const heldStringStatics = (program: LegalizationProgram) =>
  program.objects.realmFamilies.has("wrapper")
    ? stringStatics.filter(({ name }) => program.objects.methodValues.has(name))
    : [];

/**
 * The built-in functions a value of `program` may be that the caller answers: Function.prototype's methods the source
 * reads as values, and {@link valueRungs}' but (#8142) the constructors among them. `new` of one is IsConstructor's
 * TypeError (`dynamicConstruct`), never the caller's [[Call]].
 */
export const heldNonConstructors = (program: LegalizationProgram): readonly string[] => [
  ...[
    ...functionMethodRungs(program).filter((rung) => heldAsValue(program, rung)),
    ...valueRungs(program).filter((rung) => rung.constructible !== true),
  ].flatMap((rung) => rung.ids),
  ...heldStringStatics(program).map(({ id }) => id),
];

/** The call a caller's operands describe, and the reads that define its arguments. */
function callerCall(b: FunctionMethodBuilders, instr: Call): { readonly call: CallerCall; readonly reads: IrInstr[] } {
  const [callee, receiver, vector] = instr.args as [IrValueId, IrValueId, IrValueId];
  const reads = Array.from({ length: builtinArguments(b.program) }, (_, index) => argumentOf(b, vector, index));
  const args = reads.map((read) => read.value);
  const call: CallerCall = {
    instr,
    callee,
    receiver,
    args,
    radix: { value: args[0]! },
    detached: true,
    argumentVector: vector,
  };
  return { call, reads: reads.flatMap((read) => read.instrs) };
}

/** The key of a rung's shared function, the same in every program that holds the rung. */
const rungKey = (rung: BuiltinRung): string => rung.key ?? rung.ids[0]!;

/** (#8455) The legalized body of the shared function of a built-in: its algorithm, for a callee the ladder tested. */
export function dynamicBuiltinFunction(b: FunctionMethodBuilders, instr: Call, key: string): IrInstr[] {
  const { call, reads } = callerCall(b, instr);
  const { instrs, answer } = valueRungs(b.program)
    .find((rung) => rungKey(rung) === key)!
    .test(b, call);
  return [...reads, ...instrs, ...answer(instr.result!)];
}

/** The legalized body `__ir_realm_builtin_call(callee, this, args)`, into the call's result. */
export function dynamicBuiltinCall(b: FunctionMethodBuilders, instr: Call): IrInstr[] {
  const { call, reads } = callerCall(b, instr);
  const { callee, argumentVector: vector } = call;
  const methods = functionMethodRungs(b.program);
  const shared =
    (rung: BuiltinRung): Arm =>
    (result) => [
      { ...instr, target: irRuntimeFuncRef(builtinFunctionHelper(rungKey(rung))), result, resultType: CARRIER },
    ];
  const fixed = (r: IrValueId): IrInstr[] => [
    // Only a function method's answer reads them here: a value rung's test reads the callee alone.
    ...(methods.length === 0 ? [] : reads),
    ...builtinMethodChain(
      b,
      [
        ...methods.map((rung) => () => rung.test(b, call)),
        ...valueRungs(b.program).map((rung) => () => ({ ...rung.test(b, call), answer: shared(rung) })),
      ],
      (answer) => b.abort(instr, "call through a value of a built-in the realm cannot call", answer),
      CARRIER,
    )(r),
  ];
  const statics = heldStringStatics(b.program);
  return builtinMethodChain(
    b,
    statics.map(
      ({ id, emit }) =>
        () =>
          identityTest(b, instr, id, callee, (r) => emit(b, instr, vector, r)),
    ),
    fixed,
    CARRIER,
  )(instr.result!);
}

/** Convert the argument vector left to right into one preallocated UTF-16 array. */
function fromCharCode(b: FunctionMethodBuilders, instr: Call, vector: IrValueId, result: IrValueId): IrInstr[] {
  const [count, buffer, zero] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    argumentCount(vector, count),
    realmCall("js.object.string-buffer", [count], buffer),
    numberConst(0, zero),
    ...forEachArgument(b, "fromCharCode index", vector, zero, count, (argument, index) => {
      const numeric = b.fresh();
      return [
        ...b.toNumber(instr, argument, numeric),
        realmCall("js.object.string-buffer-put", [buffer, index, numeric]),
      ];
    }),
    carried(buffer, result),
  ];
}
