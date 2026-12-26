// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8142) The realm constructors a value of the program may be, called and constructed through that value
 * (`[].map(String)`, `var N = Number; new N(1)`): by the callee's identity with the realm's function object, each is
 * the construction its family writes for the global's own call or `new` (`dynamic-realm-construction.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { isTypedArrayFamily, VALUE_CONSTRUCTORS, type RealmConstructor } from "./builtin-prototype-keys.js";
import { arrayOfArguments } from "./dynamic-array-constructors.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import type { Construct } from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { realmFunctionConstructors, realmFunctionTest } from "./dynamic-realm-code.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { passedArgument } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

/**
 * The realm constructors a value of `program` may be whose call and `new` the realm answers: those the source reads as
 * values, and every TypedArray's, which an indexed read or an inherited `constructor` reaches unspelled.
 */
const heldConstructors = (program: LegalizationProgram): readonly RealmConstructor[] =>
  VALUE_CONSTRUCTORS.filter(({ family, name }) =>
    isTypedArrayFamily(family) ? holdsFamily(program, family) : program.objects.methodValues.has(name),
  );

/** Those `new` finds by identity: a TypedArray's construction dispatches by its element (`dynamic-typed-array.ts`). */
const constructedByIdentity = (program: LegalizationProgram): readonly RealmConstructor[] =>
  heldConstructors(program).filter(({ family }) => !isTypedArrayFamily(family));

export const constructsByIdentity = (program: LegalizationProgram): boolean =>
  constructedByIdentity(program).length > 0;

/** Whether a value of `program` may be a built-in constructor whose `new` the realm answers. */
export const holdsConstructors = (program: LegalizationProgram): boolean => heldConstructors(program).length > 0;

/** The [[Call]] rungs of the held constructors: each reads no `this`, and retains its [[Construct]]. */
export const heldConstructorRungs = (program: LegalizationProgram): BuiltinRung[] =>
  heldConstructors(program).map((ctor) => ({
    ...(isTypedArrayFamily(ctor.family) ? {} : { name: ctor.name }),
    thisless: true,
    constructible: true,
    ids: [ctor.id],
    test: (b, call) => identityTest(b, call.instr, ctor.id, call.callee, (r) => calledThroughValue(b, call, ctor, r)),
  }));

/**
 * `ctor(…)` of `call` into `result`. The built-in caller's vector reads `undefined` past the arguments it counts, so
 * where the call passes none the construction sees none (`String()` is "", `String(undefined)` "undefined"), and Array
 * takes the vector itself where it holds two or more.
 */
function calledThroughValue(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  ctor: RealmConstructor,
  result: IrValueId,
): IrInstr[] {
  const called =
    (args: readonly IrValueId[]): Arm =>
    (r) =>
      dynamicRealmConstruction(b, { ...call.instr, result: r }, ctor, args);
  if (call.argumentVector === undefined) return called(call.args)(result);
  const whenPassed =
    (position: number, then: Arm, otherwise: Arm): Arm =>
    (r) => {
      const passed = b.fresh();
      return [...passedArgument(b, call, position, passed).instrs, b.branch(passed, then, otherwise, r, CARRIER)];
    };
  const some =
    ctor.family === "array"
      ? whenPassed(1, (r) => arrayOfArguments(b, call, r), called(call.args.slice(0, 1)))
      : called(call.args);
  return whenPassed(0, some, called([]))(result);
}

/** `new callee(…)` of `instr` where its callee is a held constructor, else `otherwise`, into its result. */
export function constructHeldThroughValue(b: ObjectStaticBuilders, instr: Construct, otherwise: Arm): IrInstr[] {
  const tests = constructedByIdentity(b.program).map(
    (ctor) => () =>
      identityTest(b, instr, ctor.id, instr.callee, (r) =>
        dynamicRealmConstruction(b, { ...instr, result: r }, ctor, instr.args),
      ),
  );
  const { callee, args } = instr;
  const ofFunctions = realmFunctionConstructors(b.program).map(
    ({ id }) =>
      () =>
        realmFunctionTest(b, { instr, callee, args }, id),
  );
  return builtinMethodChain(b, [...tests, ...ofFunctions], otherwise, CARRIER)(instr.result!);
}
