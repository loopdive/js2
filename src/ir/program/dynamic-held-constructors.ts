// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8142) The realm constructors a value of the program may be, called and constructed through that value
 * (`[].map(String)`, `var N = Number; new N(1)`): by the callee's identity with the realm's function object, each is
 * the construction its family writes for the global's own call or `new` (`dynamic-realm-construction.ts`). Held: those
 * of {@link HELD_CONSTRUCTOR_NAMES} the source uses as values (`ProgramObjects.methodValues`,
 * `source-plain-objects.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import {
  HELD_CONSTRUCTOR_NAMES,
  TYPED_ARRAY_CONSTRUCTORS,
  realmConstructorId,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import type { BuiltinConstruct, Construct } from "./dynamic-function-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { constructOverList, constructionAt, dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { passedArgument } from "./dynamic-realm-calls.js";
import { constructTypedArrayThroughValue } from "./dynamic-typed-array.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";

/** The realm constructors a value of `program` may be whose call and `new` the realm answers. */
const heldConstructors = (program: LegalizationProgram): readonly RealmConstructor[] =>
  HELD_CONSTRUCTOR_NAMES.filter((name) => program.objects.methodValues.has(name)).map(
    (name) => realmConstructorId(name)!,
  );

/** The [[Call]] rungs of the held constructors: each reads no `this`, and retains its [[Construct]]. */
export const heldConstructorRungs = (program: LegalizationProgram): BuiltinRung[] =>
  [
    ...heldConstructors(program),
    ...(holdsFamily(program, "typedArray") ? TYPED_ARRAY_CONSTRUCTORS.map((name) => realmConstructorId(name)!) : []),
  ].map((ctor) => ({
    // TypedArray constructors can arrive via an indexed read or an inherited
    // constructor property. Their [[Construct]] already dispatches by element.
    ...(ctor.family === "typedArray" ? {} : { name: ctor.name }),
    thisless: true,
    constructible: true,
    ids: [ctor.id],
    test: (b, call) => identityTest(b, call.instr, ctor.id, call.callee, (r) => calledThroughValue(b, call, ctor, r)),
  }));

/**
 * `ctor(…)` of `call` into `result`. The built-in caller's vector reads `undefined` past the arguments it counts. Only a
 * wrapper constructor tells that from no argument (`String()` is "", `String(undefined)` "undefined").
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
  if (call.argumentVector === undefined || ctor.family !== "wrapper") return called(call.args)(result);
  const passed = b.fresh();
  const first = passedArgument(b, call, 0, passed);
  return [...first.instrs, b.branch(passed, called(call.args), called([]), result, CARRIER)];
}

/** Construct(`callee`, `args`) at `instr` where `callee` is a held constructor, else `otherwise`. */
export const constructHeldThroughValue = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callee: IrValueId,
  args: readonly IrValueId[],
  otherwise: Arm,
): Arm =>
  builtinMethodChain(
    b,
    heldConstructors(b.program).map(
      (ctor) => () =>
        identityTest(b, instr, ctor.id, callee, (r) =>
          dynamicRealmConstruction(b, constructionAt(instr, callee, r), ctor, args),
        ),
    ),
    otherwise,
    CARRIER,
  );

/**
 * `new callee(…)` of `instr`: (#7978) a TypedArray constructor reached through a value is constructed as one named in the
 * source, and so is a held constructor; `ordinary` constructs any other callee.
 */
export function constructThroughValue(b: ObjectStaticBuilders, instr: Construct, ordinary: Arm): IrInstr[] {
  const { callee, args } = instr;
  const mayBeTypedArray = holdsFamily(b.program, "typedArray") && b.kinds.kindsOf(callee).includes("function");
  const unheld: Arm = mayBeTypedArray
    ? (r) => constructTypedArrayThroughValue(b, { ...instr, result: r }, ordinary)
    : ordinary;
  return constructHeldThroughValue(b, instr, callee, args, unheld)(instr.result!);
}

/** (#8689) `new` of a bound function whose target is a held constructor, over its target's arguments. */
export const constructBoundHeld =
  (b: ObjectStaticBuilders, instr: IrInstr): BuiltinConstruct =>
  (target, list) =>
    builtinMethodChain(
      b,
      heldConstructors(b.program).map(
        (ctor) => () => identityTest(b, instr, ctor.id, target, constructOverList(b, instr, target, ctor, list)),
      ),
      (r) => b.abort(instr, "new on a bound built-in function", r),
      CARRIER,
    );
