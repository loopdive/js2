// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9218) `eval` and the constructors of functions, called or constructed through a value, in a program that makes
 * realms: the answer is the one its texts' function has for the arguments (`realm/realm-code-text.ts`). That function is
 * the program's code and runs in the realm of the built-in, as the bodies written here do.
 */
import { EVAL_ID, FUNCTION_PROTOTYPE_ID } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Algorithm, BuiltinCall } from "./builtin-method-algorithms.js";
import { FUNCTION_KINDS, realmConstructorId } from "./builtin-prototype-keys.js";
import { argumentArray } from "./dynamic-array-like.js";
import { identityRung, identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { argumentCountOf, ownAllocation, passedArgument, vectorOf, type Allocation } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

export { REALM_CODE } from "../../shared/contracts/realm-code-file.js";
/**
 * Its parameters after the built-in's id: the count of the call's arguments, and those, `undefined` past the last. Of a
 * call with more arguments the first parameter is an Array of all.
 */
export const REALM_CODE_COUNT = "count";
export const REALM_CODE_ARGUMENTS = ["a", "b", "c"] as const;
export const REALM_CODE_PARAMETERS = ["kind", REALM_CODE_COUNT, ...REALM_CODE_ARGUMENTS] as const;
/** The private entry that it calls for arguments that are none of its texts', a stop. */
export const UNKNOWN_REALM_CODE = "__js2wasm_unknown_realm_code";
/** That call in the function's code. */
export const REALM_CODE_STOP = `${UNKNOWN_REALM_CODE}()`;
/** The kind of a call that asks whether the text `a`, one of the function's, is no program. */
export const IS_NO_PROGRAM = "is no program";
/** The private entry that throws the SyntaxError of a text that is no program, of the realm it runs in. */
export const INVALID_REALM_CODE = "__js2wasm_invalid_realm_code";
/** The private entry that answers the [[Prototype]] of a function, which a function made in another realm has not. */
export const FUNCTION_PARENT = "__js2wasm_function_parent";

const FUNCTION_ID = realmConstructorId("Function")!.id;

/** The constructors of functions that `program` holds and calls through values, each with its functions' [[Prototype]]. */
export const realmFunctionConstructors = (
  program: LegalizationProgram,
): readonly { readonly id: string; readonly prototype: string }[] =>
  program.realmCode === undefined || !holdsFamily(program, "function")
    ? []
    : [
        { id: FUNCTION_ID, prototype: FUNCTION_PROTOTYPE_ID },
        ...FUNCTION_KINDS.filter(({ family }) => holdsFamily(program, family)),
      ];

/** A call of one of them, or of `eval`: its `args` are all, or the first of its `argumentVector`. */
type TextCall = Pick<BuiltinCall, "callee" | "args" | "argumentVector"> & { readonly instr: IrInstr };

/** What the built-in `kind` answers for `call`, of which it reads `args`. */
const textAnswer =
  (b: ObjectStaticBuilders, call: TextCall, kind: string, args: readonly IrValueId[]): Arm =>
  (r) => {
    const { instr } = call;
    const [text, id, passed, count] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    const operands = REALM_CODE_ARGUMENTS.map((_, at) => args[at] ?? b.fresh());
    return [
      b.text(kind, text),
      carried(text, id),
      argumentCountOf(call, passed),
      b.intrinsic(instr, "js.number.box", [passed], count),
      ...operands.slice(args.length).map((absent) => b.intrinsic(instr, "js.value.undefined", [], absent)),
      {
        kind: "call",
        target: b.program.realmCode!,
        args: [id, count, ...operands],
        ...(instr.site && { site: instr.site }),
        result: r,
        resultType: CARRIER,
      },
    ];
  };

/** The test of `call`'s callee for the constructor of functions `id`, whose [[Construct]] is its [[Call]]. */
export const realmFunctionTest = (
  b: ObjectStaticBuilders,
  call: TextCall,
  id: string,
  allocate: Allocation = ownAllocation,
): BuiltinMethodTest => identityTest(b, call.instr, id, call.callee, allocate(functionOfTexts(b, call, id)));

/** The function that the constructor `id` makes of all arguments of `call`. */
function functionOfTexts(b: ObjectStaticBuilders, call: TextCall, id: string): Arm {
  const { instr, args, argumentVector } = call;
  const ofFew = textAnswer(b, call, id, args.slice(0, REALM_CODE_ARGUMENTS.length));
  const [vector, list] = [argumentVector ?? b.fresh(), b.fresh()];
  const ofMany: Arm = (r) => [
    ...(argumentVector === undefined ? vectorOf(b, args, vector) : []),
    ...argumentArray(b, vector, undefined, list),
    ...textAnswer(b, call, id, [list])(r),
  ];
  if (argumentVector === undefined) return args.length > REALM_CODE_ARGUMENTS.length ? ofMany : ofFew;
  return (r) => {
    const more = b.fresh();
    const { instrs } = passedArgument(b, call, REALM_CODE_ARGUMENTS.length, more);
    return [...instrs, b.branch(more, ofMany, ofFew, r, CARRIER)];
  };
}

/** The [[Call]] rungs of `eval` and the constructors of functions. */
export const realmCodeRungs = (program: LegalizationProgram): BuiltinRung[] => [
  ...(holdsFamily(program, "globalFunction")
    ? [program.realmCode ? EVAL_RUNG : identityRung(EVAL_ID, evalWithoutTexts, { name: "eval", thisless: true })]
    : []),
  ...realmFunctionConstructors(program).map(
    ({ id }): BuiltinRung => ({ ids: [id], constructible: true, test: (b, call) => realmFunctionTest(b, call, id) }),
  ),
];

const EVAL_RUNG: BuiltinRung = {
  ids: [EVAL_ID],
  // `eval` reads one argument, and the count says so.
  test: (b, { instr, callee, args }) => {
    const call = { instr, callee, args: args.slice(0, 1) };
    return identityTest(b, instr, EVAL_ID, callee, textAnswer(b, call, EVAL_ID, call.args));
  },
};

/** (#9723) `eval` in a program without realm texts (§19.2.1.1 step 2): what is no string is its own answer; a string stops. */
const evalWithoutTexts: Algorithm = (b, { instr, args: [code] }, result) => {
  if (code === undefined) return [b.intrinsic(instr, "js.value.undefined", [], result)];
  const unknown: Arm = (r) => b.abort(instr, "eval of a text through a value", r);
  const itself: Arm = (r) => [carried(code, r)];
  return b.answeringProxies.splitKinds(
    instr,
    code,
    (kind) => kind === "string",
    unknown,
    () => itself,
    result,
    CARRIER,
  );
};
