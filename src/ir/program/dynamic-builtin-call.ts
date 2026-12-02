// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557) The body of the realm's built-in caller (`src/ir/realm-builtin-caller.ts`): the dispatcher's built-in arm
 * calls it with a built-in, the call's `this` (any value) and the call's argument vector. The body is one identity
 * ladder: (#7560) Function.prototype's `call`, `apply` and `bind` and a bound function where the source spells them
 * ({@link functionMethodRungs}), then every built-in a value of the program may be ({@link valueRungs}, the same
 * algorithms a method call writes at its site); any other built-in is the run-time abort, as it was before the caller
 * existed. None of them has a [[Construct]] ({@link heldNonConstructors}).
 */
import { STRING_FROM_CHAR_CODE, STRING_FROM_CHAR_CODE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import {
  CALL_ARGUMENTS,
  argumentOf,
  closureCall,
  functionMethodRungs,
  type CallerCall,
  type FunctionMethodBuilders,
} from "./dynamic-function-methods.js";
import { heldAsValue, heldBuiltinRungs, type BuiltinRung } from "./dynamic-prototype-methods.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";

/** The most arguments a held built-in reads (`Object.defineProperty`'s three). */
const BUILTIN_ARGUMENTS = 3;

/** The rungs of the built-ins a value of `program` may be. */
const valueRungs = (program: LegalizationProgram): BuiltinRung[] =>
  heldBuiltinRungs(program).filter((rung) => heldAsValue(program, rung));

const holdsFromCharCode = (program: LegalizationProgram): boolean =>
  program.objects.realmFamilies.has("wrapper") && program.objects.methodValues.has(STRING_FROM_CHAR_CODE);

/**
 * The built-in functions a value of `program` may be that the caller answers: Function.prototype's methods the source
 * reads as values, and {@link valueRungs}'. `new` of one is IsConstructor's TypeError (`dynamicConstruct`), never the
 * caller's [[Call]].
 */
export const heldNonConstructors = (program: LegalizationProgram): readonly string[] => [
  ...[...functionMethodRungs(program).filter((rung) => heldAsValue(program, rung)), ...valueRungs(program)].flatMap(
    (rung) => rung.ids,
  ),
  ...(holdsFromCharCode(program) ? [STRING_FROM_CHAR_CODE_ID] : []),
];

/** The legalized body `__ir_realm_builtin_call(callee, this, args)`, into the call's result. */
export function dynamicBuiltinCall(b: FunctionMethodBuilders, instr: Call, argumentIndexSlot: () => number): IrInstr[] {
  const [callee, receiver, vector] = instr.args as [IrValueId, IrValueId, IrValueId];
  const calls = b.program.objects.prototypeMethodNames.has("call");
  const reads = Array.from({ length: calls ? 1 + CALL_ARGUMENTS : BUILTIN_ARGUMENTS }, (_, index) =>
    argumentOf(b, vector, index),
  );
  const values = reads.map((read) => read.value);
  const call: CallerCall = {
    instr,
    callee,
    receiver,
    args: values.slice(0, BUILTIN_ARGUMENTS),
    radix: { value: values[0]! },
    detached: true,
    argumentVector: vector,
    values,
    vector,
  };
  const tests = [...functionMethodRungs(b.program), ...valueRungs(b.program)].map((rung) => () => rung.test(b, call));
  const fixed = (r: IrValueId): IrInstr[] => [
    ...(tests.length === 0 ? [] : reads.flatMap((read) => read.instrs)),
    ...builtinMethodChain(
      b,
      tests,
      (answer) => b.abort(instr, "call through a value of a built-in the realm cannot call", answer),
      CARRIER,
    )(r),
  ];
  if (!holdsFromCharCode(b.program)) return fixed(instr.result!);
  return builtinMethodChain(
    b,
    [
      () =>
        identityTest(b, instr, STRING_FROM_CHAR_CODE_ID, callee, (r) =>
          fromCharCode(b, instr, vector, r, argumentIndexSlot()),
        ),
    ],
    fixed,
    CARRIER,
  )(instr.result!);
}

/** Convert the argument vector left to right into one preallocated UTF-16 array. */
function fromCharCode(
  b: FunctionMethodBuilders,
  instr: Call,
  vector: IrValueId,
  result: IrValueId,
  indexSlot: number,
): IrInstr[] {
  const [count, buffer, zero, one] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const [checkIndex, inRange, index, argument, numeric, next] = [
    b.fresh(),
    b.fresh(),
    b.fresh(),
    b.fresh(),
    b.fresh(),
    b.fresh(),
  ];
  const number = (value: number, target: IrValueId): IrInstr => ({
    kind: "const",
    value: { kind: "f64", value },
    result: target,
    resultType: F64,
  });
  const load = (result: IrValueId): IrInstr => ({
    kind: "slot.read",
    slotIndex: indexSlot,
    result,
    resultType: F64,
  });
  const store = (value: IrValueId): IrInstr => ({
    kind: "slot.write",
    slotIndex: indexSlot,
    value,
    result: null,
    resultType: null,
  });
  return [
    closureCall(IR_CLOSURE_ARGUMENT_COUNT, [vector], count, F64),
    realmCall("js.object.string-buffer", [count], buffer),
    number(0, zero),
    number(1, one),
    store(zero),
    {
      kind: "while.loop",
      cond: [
        load(checkIndex),
        { kind: "binary", op: "f64.lt", lhs: checkIndex, rhs: count, result: inRange, resultType: BOOLEAN },
      ],
      condValue: inRange,
      body: [
        load(index),
        closureCall(IR_CLOSURE_ARGUMENT, [vector, index], argument),
        ...b.toNumber(instr, argument, numeric),
        realmCall("js.object.string-buffer-put", [buffer, index, numeric]),
        { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: next, resultType: F64 },
        store(next),
      ],
      result: null,
      resultType: null,
    },
    carried(buffer, result),
  ];
}
