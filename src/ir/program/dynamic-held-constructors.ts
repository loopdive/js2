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
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { passedArgument, type RealmConstruction } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { DynamicValueGap } from "./dynamic-value-gap.js";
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
 * The construction of the held `ctor` into the result of `instr`, or the run-time abort by the reason the program
 * refuses it for: holding a constructor as a value never refuses a program.
 */
function heldConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor,
  args: readonly IrValueId[],
): IrInstr[] {
  try {
    return dynamicRealmConstruction(b, instr, ctor, args);
  } catch (error) {
    if (!(error instanceof DynamicValueGap)) throw error;
    return b.abort(instr, error.message, instr.result!);
  }
}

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
      heldConstruction(b, { ...call.instr, result: r }, ctor, args);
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
        heldConstruction(b, { ...instr, result: r }, ctor, instr.args),
      ),
  );
  return builtinMethodChain(b, tests, otherwise, CARRIER)(instr.result!);
}
