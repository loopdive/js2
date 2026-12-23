// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8142) The realm constructors a value of the program may be, called and constructed through that value
 * (`[].map(String)`, `var N = Number; new N(1)`): by the callee's identity with the realm's function object, each is
 * the construction its family writes for the global's own call or `new` (`dynamic-realm-construction.ts`). Held: the
 * wrapper constructors and Object read as values (`ProgramObjects.methodValues`, `source-plain-objects.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  isTypedArrayFamily,
  NATIVE_WRAPPER_CONSTRUCTORS,
  realmConstructorId,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import type { Construct } from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { passedArgument } from "./dynamic-realm-calls.js";
import { heldElementConstructors } from "./dynamic-typed-array-content.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

/** The realm constructors a value of `program` may be whose call and `new` the realm answers. */
const heldConstructors = (program: LegalizationProgram): readonly RealmConstructor[] =>
  [...NATIVE_WRAPPER_CONSTRUCTORS, "Object"]
    .filter((name) => program.objects.methodValues.has(name))
    .map((name) => realmConstructorId(name)!);

export const holdsConstructors = (program: LegalizationProgram): boolean => heldConstructors(program).length > 0;

/** The [[Call]] rungs of the held constructors: each reads no `this`, and retains its [[Construct]]. */
export const heldConstructorRungs = (program: LegalizationProgram): BuiltinRung[] =>
  [
    ...heldConstructors(program),
    ...(holdsFamily(program, "typedArray")
      ? heldElementConstructors(program).map((name) => realmConstructorId(name)!)
      : []),
  ].map((ctor) => ({
    // TypedArray constructors can arrive via an indexed read or an inherited
    // constructor property. Their [[Construct]] already dispatches by element.
    ...(isTypedArrayFamily(ctor.family) ? {} : { name: ctor.name }),
    thisless: true,
    constructible: true,
    ids: [ctor.id],
    test: (b, call) => identityTest(b, call.instr, ctor.id, call.callee, (r) => calledThroughValue(b, call, ctor, r)),
  }));

/**
 * `ctor(…)` of `call` into `result`. The built-in caller's vector reads `undefined` past the arguments it counts, so
 * where the call passes none the construction sees none (`String()` is "", `String(undefined)` "undefined").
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
  const passed = b.fresh();
  const first = passedArgument(b, call, 0, passed);
  return [...first.instrs, b.branch(passed, called(call.args), called([]), result, CARRIER)];
}

/** `new callee(…)` of `instr` where its callee is a held constructor, else `otherwise`, into its result. */
export function constructHeldThroughValue(b: ObjectStaticBuilders, instr: Construct, otherwise: Arm): IrInstr[] {
  const tests = heldConstructors(b.program).map(
    (ctor) => () =>
      identityTest(b, instr, ctor.id, instr.callee, (r) =>
        dynamicRealmConstruction(b, { ...instr, result: r }, ctor, instr.args),
      ),
  );
  return builtinMethodChain(b, tests, otherwise, CARRIER)(instr.result!);
}
