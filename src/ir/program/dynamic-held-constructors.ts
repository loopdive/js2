// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8142) The realm constructors a value of the program may be, called and constructed through that value
 * (`[].map(String)`, `var N = Number; new N(1)`): by the callee's identity with the realm's function object, each is
 * the construction its family writes for the global's own call or `new` (`dynamic-realm-construction.ts`). Held: those of
 * `VALUE_CONSTRUCTORS` in `ProgramObjects.methodValues` (`source-held-constructors.ts` says which those are).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall, Call } from "./builtin-method-algorithms.js";
import {
  TYPED_ARRAY_CONSTRUCTORS,
  VALUE_CONSTRUCTORS,
  realmConstructorId,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import { builtinMethodChain, identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { createErrorOf, errorOf } from "./dynamic-error-constructors.js";
import type { BuiltinConstruct, Construct, HeldConstruct } from "./dynamic-function-operations.js";
import { constructionOfList } from "./dynamic-list-construction.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { dynamicRealmConstruction } from "./dynamic-realm-construction.js";
import { argumentOf, operand, passedArgument, vectorOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { DynamicValueGap } from "./dynamic-value-gap.js";
import { holdsFamily, type LegalizationProgram, type ProgramObjects } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import { HELD_CONSTRUCT_HELPER, sharedConversionCall } from "./to-primitive-variants.js";

/** The realm constructors a value of a program with `objects` may be whose call and `new` the realm answers. */
const heldConstructors = (objects: ProgramObjects): readonly RealmConstructor[] =>
  VALUE_CONSTRUCTORS.filter(({ name }) => objects.methodValues.has(name));

/** Whether a site writes `ctor`'s construction itself: ToString, ToNumber, ToBoolean or ToObject of one argument. */
const isShort = ({ family }: RealmConstructor): boolean => family === "wrapper" || family === "object";

/** Whether a `new` in `program` tests its callee for a constructor before it tests for a source function. */
export const holdsShortConstructors = (program: LegalizationProgram): boolean =>
  heldConstructors(program.objects).some(isShort);

/** (#8654) Whether the program holds a constructor whose `new` is the shared function's (`HELD_CONSTRUCT_HELPER`). */
const sharesHeldConstruct = (objects: ProgramObjects): boolean =>
  heldConstructors(objects).some((ctor) => !isShort(ctor));

/**
 * `construct` of the held constructor `name`, behind the test of its identity. A program that reaches it with operands the realm has
 * no intrinsic for ends there by name; its function is not refused for a callee it may never meet.
 */
const orAbort =
  (b: ObjectStaticBuilders, instr: IrInstr, name: string, construct: Arm): Arm =>
  (r) => {
    try {
      return construct(r);
    } catch (error) {
      if (!(error instanceof DynamicValueGap)) throw error;
      return b.abort(instr, `${name} through a value: ${error.message}`, r);
    }
  };

/** The [[Call]] rungs of the held constructors: each reads no `this`, and retains its [[Construct]]. */
export const heldConstructorRungs = (program: LegalizationProgram): BuiltinRung[] =>
  [
    ...heldConstructors(program.objects),
    ...(holdsFamily(program, "typedArray") ? TYPED_ARRAY_CONSTRUCTORS.map((name) => realmConstructorId(name)!) : []),
  ].map((ctor) => ({
    // TypedArray constructors can arrive via an indexed read or an inherited
    // constructor property. Their [[Construct]] already dispatches by element.
    ...(ctor.family === "typedArray" ? {} : { name: ctor.name }),
    // A site that answers a detached call itself leaves a long construction to the built-in caller.
    thisless: isShort(ctor) || ctor.family === "typedArray",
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
  const called = (args: readonly IrValueId[]): Arm =>
    orAbort(b, call.instr, ctor.name, (r) => dynamicRealmConstruction(b, { ...call.instr, result: r }, ctor, args));
  // A call of these constructs (§20.5.1.1, §23.1.1.1 step 1).
  if (ctor.family === "error" || ctor.family === "array") return sharedConstruct(b, call, result);
  if (call.argumentVector === undefined) return called(call.args)(result);
  const passed = b.fresh();
  const first = passedArgument(b, call, 0, passed);
  return [...first.instrs, b.branch(passed, called(call.args), called([]), result, CARRIER)];
}

/** The identity test of `callee` for each of `ctors`, answered by `construct` of it. */
const identityTests = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  ctors: readonly RealmConstructor[],
  callee: IrValueId,
  construct: (ctor: RealmConstructor) => Arm,
) => ctors.map((ctor) => () => identityTest(b, instr, ctor.id, callee, orAbort(b, instr, ctor.name, construct(ctor))));

/** `ask`'s object, or `otherwise` where it is the null carrier. */
const answeredOr =
  (b: ObjectStaticBuilders, ask: Arm, otherwise: Arm): Arm =>
  (r) => {
    const [object, absent] = [b.fresh(), b.fresh()];
    return [
      ...ask(object),
      { kind: "unary", op: "ref.is_null", rand: object, result: absent, resultType: BOOLEAN },
      b.branch(absent, otherwise, (s) => [carried(object, s)], r, CARRIER),
    ];
  };

/**
 * `new callee(…)` of `instr` where its callee is a held constructor of a short construction, else `otherwise`, into its
 * result. The others are {@link heldConstructOf}'s.
 */
export function constructHeldThroughValue(b: ObjectStaticBuilders, instr: Construct, otherwise: Arm): IrInstr[] {
  const { callee, args } = instr;
  const short = heldConstructors(b.program.objects).filter(isShort);
  const construct =
    (ctor: RealmConstructor): Arm =>
    (r) =>
      dynamicRealmConstruction(b, { ...instr, result: r }, ctor, args);
  return builtinMethodChain(b, identityTests(b, instr, short, callee, construct), otherwise, CARRIER)(instr.result!);
}

/**
 * (#8654) `new`'s arm for a callee that is no source constructor, where the program holds a constructor with a long
 * construction: the program writes those once, as a shared function.
 */
export const heldConstructOf = (b: ObjectStaticBuilders, instr: Construct): HeldConstruct | undefined =>
  sharesHeldConstruct(b.program.objects)
    ? (otherwise) =>
        answeredOr(b, (r) => sharedConstruct(b, { instr, callee: instr.callee, args: instr.args }, r), otherwise)
    : undefined;

/** (#8654) Construct(callee, list) where the callee is a held constructor, else `otherwise` (`Reflect.construct`). */
export const constructHeldOfList =
  (b: ObjectStaticBuilders, instr: IrInstr, otherwise: Arm): BuiltinConstruct =>
  (callee, list) =>
    sharesHeldConstruct(b.program.objects)
      ? answeredOr(b, (r) => sharedConstruct(b, { instr, callee, args: [], argumentVector: list }, r), otherwise)
      : otherwise;

/** The shared function's call for `callee` over the call's argument vector, or one of its `args`. */
function sharedConstruct(
  b: ObjectStaticBuilders,
  {
    instr,
    callee,
    args,
    argumentVector,
  }: Pick<BuiltinCall, "callee" | "args" | "argumentVector"> & { readonly instr: IrInstr },
  result: IrValueId,
): IrInstr[] {
  const ask = (list: IrValueId): IrInstr =>
    sharedConversionCall(instr, HELD_CONSTRUCT_HELPER, [callee, list], result, CARRIER);
  if (argumentVector !== undefined) return [ask(argumentVector)];
  const list = b.fresh();
  const first = operand(b, instr, args[0]);
  return [...first.instrs, ...vectorOf(b, [first.value, ...args.slice(1)], list, args.length), ask(list)];
}

/** The null carrier: `callee` is no held constructor. */
const noObject: Arm = (result) => [
  { kind: "const", value: { kind: "null", ty: CARRIER }, result, resultType: CARRIER },
];

/** Whether `ctor` constructs as `Error` does, but for the prototype of its object (§20.5.6.1.1). */
const isPlainError = (ctor: RealmConstructor): ctor is RealmConstructor<"error"> =>
  ctor.family === "error" && ctor.name !== "AggregateError" && ctor.name !== "SuppressedError";

/** The test for any of the plain errors `ctors`: they share ToString of the message and InstallErrorCause. */
function plainErrorTest(
  b: ObjectStaticBuilders,
  instr: Call,
  ctors: readonly RealmConstructor<"error">[],
): BuiltinMethodTest {
  const [callee, list] = instr.args as [IrValueId, IrValueId];
  const [first, ...others] = ctors as [RealmConstructor<"error">, ...RealmConstructor<"error">[]];
  const create = (message: IrValueId): Arm =>
    builtinMethodChain(
      b,
      others.map((ctor) => () => identityTest(b, instr, ctor.id, callee, createErrorOf(b, ctor)(message))),
      createErrorOf(b, first)(message),
      CARRIER,
    );
  return identityTest(
    b,
    instr,
    ctors.map(({ id }) => id),
    callee,
    orAbort(b, instr, "Error", (result) => {
      const [message, options] = [argumentOf(b, list, 0), argumentOf(b, list, 1)];
      const error = errorOf(b, { ...instr, result }, create, message.value, options.value);
      return [...message.instrs, ...options.instrs, ...error];
    }),
  );
}

/** `HELD_CONSTRUCT_HELPER(callee, list)`, the shared function's body: the new object, or null for another callee. */
export function sharedHeldConstruct(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [callee, list] = instr.args as [IrValueId, IrValueId];
  const held = heldConstructors(b.program.objects);
  const errors = held.filter(isPlainError);
  const others = held.filter((ctor) => !isPlainError(ctor));
  const tests = identityTests(b, instr, others, callee, (ctor) => constructionOfList(b, instr, callee, ctor, list));
  if (errors.length > 0) tests.unshift(() => plainErrorTest(b, instr, errors));
  return builtinMethodChain(b, tests, noObject, CARRIER)(instr.result!);
}
