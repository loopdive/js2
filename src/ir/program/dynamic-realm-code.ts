// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8781) `eval` and the constructors of functions, called or constructed through a value, in a program that makes
 * realms: the answer is the one its texts' function has for the arguments (`realm/realm-code.ts`). That function is
 * the program's code and runs in the realm of the built-in, as the bodies written here do.
 */
import { EVAL_ID, FUNCTION_PROTOTYPE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrFuncRef, IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { FUNCTION_KINDS, realmConstructorId } from "./builtin-prototype-keys.js";
import { identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { passedArgument, type Allocation } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

/** The function of the texts, at the end of the Script. */
export const REALM_CODE = "__js2wasm_realm_code";
/** Its parameters after the built-in's id: the arguments it compares with those of its texts, `undefined` past the last. */
export const REALM_CODE_ARGUMENTS = ["a", "b", "c"] as const;
/** The private entry that it calls for arguments that are none of its texts', a stop. */
export const UNKNOWN_REALM_CODE = "__js2wasm_unknown_realm_code";

/** The function of the texts as a call's target, and whether it answers a call of `eval`, which the realm then holds. */
export interface RealmCode {
  readonly target: IrFuncRef;
  readonly evaluates: boolean;
}

const FUNCTION_ID = realmConstructorId("Function")!.id;

/** The constructors of functions that `program` holds and calls through values, each with its functions' [[Prototype]]. */
export const realmFunctionConstructors = (
  program: LegalizationProgram,
): readonly { readonly id: string; readonly prototype: string }[] =>
  program.realmCode === undefined || !holdsFamily(program, "function")
    ? []
    : [
        { id: realmConstructorId("Function")!.id, prototype: FUNCTION_PROTOTYPE_ID },
        ...FUNCTION_KINDS.filter(({ family }) => holdsFamily(program, family)),
      ];

/** A call of one of them, or of `eval`: its `args` are all, or the first of its `argumentVector`. */
type TextCall = Pick<BuiltinCall, "callee" | "args" | "argumentVector"> & { readonly instr: IrInstr };

/** What the built-in `kind` answers for `args`. */
const textAnswer =
  (b: ObjectStaticBuilders, instr: IrInstr, kind: string, args: readonly IrValueId[]): Arm =>
  (r) => {
    const [text, id] = [b.fresh(), b.fresh()];
    const operands = REALM_CODE_ARGUMENTS.map((_, at) => args[at] ?? b.fresh());
    return [
      b.text(kind, text),
      carried(text, id),
      ...operands.slice(args.length).map((absent) => b.intrinsic(instr, "js.value.undefined", [], absent)),
      {
        kind: "call",
        target: b.program.realmCode!.target,
        args: [id, ...operands],
        ...(instr.site && { site: instr.site }),
        result: r,
        resultType: CARRIER,
      },
    ];
  };

/** The test of `call`'s callee for the constructor of functions `id`, whose [[Construct]] is its [[Call]]. */
export function realmFunctionTest(
  b: ObjectStaticBuilders,
  call: TextCall,
  id: string,
  allocate: Allocation = (make) => make,
): BuiltinMethodTest {
  const { instr, callee } = call;
  const args = call.args.slice(0, REALM_CODE_ARGUMENTS.length);
  return identityTest(b, instr, id, callee, (r) => {
    const more = b.fresh();
    const unknown: Arm = (s) => b.abort(instr, `${id} of more arguments than its texts'`, s);
    return [
      ...passedArgument(b, call, REALM_CODE_ARGUMENTS.length, more).instrs,
      b.branch(more, unknown, allocate(textAnswer(b, instr, id, args)), r, CARRIER),
    ];
  });
}

/** The [[Call]] rungs of `eval` and the constructors of functions. */
export const realmCodeRungs = (program: LegalizationProgram): BuiltinRung[] => [
  ...(program.realmCode?.evaluates ? [EVAL_RUNG] : []),
  ...realmFunctionConstructors(program).map(
    ({ id }): BuiltinRung => ({ ids: [id], constructible: true, test: (b, call) => realmFunctionTest(b, call, id) }),
  ),
];

const EVAL_RUNG: BuiltinRung = {
  ids: [EVAL_ID],
  test: (b, { instr, callee, args }) =>
    identityTest(b, instr, EVAL_ID, callee, textAnswer(b, instr, EVAL_ID, args.slice(0, 1))),
};
