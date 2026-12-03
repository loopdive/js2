// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7557) The body of the realm's built-in caller (`src/ir/realm-builtin-caller.ts`): the dispatcher's built-in arm
 * calls it with a built-in, the call's `this` (any value) and the call's argument vector. The body is one identity
 * ladder: (#7560) Function.prototype's `call`, `apply` and `bind` and a bound function where the source spells them
 * ({@link functionMethodRungs}), then every built-in a value of the program may be ({@link valueRungs}, the same
 * algorithms a method call writes at its site); any other built-in is the run-time abort, as it was before the caller
 * existed. None of them has a [[Construct]] ({@link heldNonConstructors}).
 */
import {
  realmMethodId,
  STRING_FROM_CHAR_CODE,
  STRING_FROM_CHAR_CODE_ID,
} from "../../runtime/contracts/native-realm-catalog.js";
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import {
  argumentOf,
  functionMethodRungs,
  type CallerCall,
  type FunctionMethodBuilders,
} from "./dynamic-function-methods.js";
import { heldAsValue, heldBuiltinRungs, type BuiltinRung } from "./dynamic-prototype-methods.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { closureCall, realmCall } from "./dynamic-realm-calls.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { CARRIER, F64, carried, numberConst } from "./dynamic-value-types.js";

/** The most arguments a held built-in reads (`Object.defineProperty`'s three). */
const BUILTIN_ARGUMENTS = 3;

/** The rungs of the built-ins a value of `program` may be. */
const valueRungs = (program: LegalizationProgram): BuiltinRung[] =>
  heldBuiltinRungs(program).filter((rung) => heldAsValue(program, rung));

const JSON_PARSE_ID = realmMethodId("JSON", "parse");
const holdsJsonParse = (p: LegalizationProgram): boolean =>
  p.objects.realmFamilies.has("json") && p.objects.methodValues.has("parse");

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
  ...(holdsJsonParse(program) ? [JSON_PARSE_ID] : []),
  ...(holdsFromCharCode(program) ? [STRING_FROM_CHAR_CODE_ID] : []),
];

/** The legalized body `__ir_realm_builtin_call(callee, this, args)`, into the call's result. */
export function dynamicBuiltinCall(b: FunctionMethodBuilders, instr: Call): IrInstr[] {
  const [callee, receiver, vector] = instr.args as [IrValueId, IrValueId, IrValueId];
  const reads = Array.from({ length: BUILTIN_ARGUMENTS }, (_, index) => argumentOf(b, vector, index));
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
  const tests = [...functionMethodRungs(b.program), ...valueRungs(b.program)].map((rung) => () => rung.test(b, call));
  if (holdsJsonParse(b.program)) {
    tests.unshift(() =>
      identityTest(b, instr, JSON_PARSE_ID, callee, (result) => {
        const [text, boxedText, parsed] = [b.fresh(), b.fresh(), b.fresh()];
        return [
          ...b.stringOf(instr, args[0]!, text),
          carried(text, boxedText),
          realmCall("js.object.json-parse", [boxedText], parsed),
          ...b.kindChain(
            instr,
            args[1]!,
            result,
            (kind, r) =>
              kind === "function"
                ? b.abort(instr, "JSON.parse with callable reviver requires InternalizeJSONProperty", r)
                : [carried(parsed, r)],
            b.kinds.kindsOf(args[1]!),
            CARRIER,
          ),
        ];
      }),
    );
  }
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
    [() => identityTest(b, instr, STRING_FROM_CHAR_CODE_ID, callee, (r) => fromCharCode(b, instr, vector, r))],
    fixed,
    CARRIER,
  )(instr.result!);
}

/** Convert the argument vector left to right into one preallocated UTF-16 array. */
function fromCharCode(b: FunctionMethodBuilders, instr: Call, vector: IrValueId, result: IrValueId): IrInstr[] {
  const [count, buffer, zero] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    closureCall(IR_CLOSURE_ARGUMENT_COUNT, [vector], count, F64),
    realmCall("js.object.string-buffer", [count], buffer),
    numberConst(0, zero),
    ...indexLoop(b, "fromCharCode index", zero, count, (index) => {
      const [argument, numeric] = [b.fresh(), b.fresh()];
      return [
        closureCall(IR_CLOSURE_ARGUMENT, [vector, index], argument),
        ...b.toNumber(instr, argument, numeric),
        realmCall("js.object.string-buffer-put", [buffer, index, numeric]),
      ];
    }),
    carried(buffer, result),
  ];
}
