// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 G1, #7561) The realm's built-in methods the dispatcher cannot call, answered where a call may reach one: in
 * OrdinaryToPrimitive (`ordinary-to-primitive.ts`) and in P1's method call (`dynamic-prototype-methods.ts`). Each is a
 * {@link BuiltinMethodTest} on the method the call read: by identity with the realm's function object (an
 * Object.prototype method, Error.prototype.toString), or for the wrappers' `valueOf` and `toString` (§22.1.3.35 /
 * §22.1.3.29, §21.1.3.7 / §21.1.3.6, §20.3.3.3 / §20.3.3.2) through the realm: `js.object.wrapper-data` answers
 * thisXValue(this) where the method is a held prototype's of that name, and `null` for any other method; `toString`
 * then answers ToString of that primitive. A call tests them in turn ({@link builtinMethodChain}), so an override of
 * any of them is a source function the dispatcher calls.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  ERROR_TO_STRING_ID,
  BUILTIN_RUNG_NAMES,
  FUNCTION_CALL_ID,
  FUNCTION_PROTOTYPE_ID,
  FUNCTION_PROTOTYPE_UNHELD_KEYS,
  IS_ARRAY_ID,
  PROTOTYPE_METHOD_IDS,
  OBJECT_PROTOTYPE_ID,
  OBJECT_PROTOTYPE_UNHELD_KEYS,
  WRAPPER_DATA,
  WRAPPER_OF_PRIMITIVE,
  isArrayIndexKey,
  objectPrototypeMethodId,
  objectStaticId,
  wrapperMethodId,
} from "./builtin-prototype-keys.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import {
  IS_OBJECT,
  MEMBER_ACCESS_ARM,
  holdsFamily,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { toObjectOf } from "./dynamic-object-constructors.js";
import { objectTagOf } from "./dynamic-object-tag.js";
import { numberToStringRadix, type RadixArgument } from "./number-to-string-radix.js";

/** A built-in method a call may reach: whether the method read is it (`instrs` into `cond`), and its answer. */
export interface BuiltinMethodTest {
  readonly instrs: IrInstr[];
  readonly cond: IrValueId;
  readonly answer: (result: IrValueId) => IrInstr[];
}
type Arm = (result: IrValueId) => IrInstr[];

/** The legalization's builders the tests are written with: the chains and the program's ToString. */
export type BuiltinMethodBuilders = ChainBuilders & {
  readonly stringOf: (instr: IrInstr, value: IrValueId, result: IrValueId) => IrInstr[];
};

const PRIMITIVES = Object.keys(WRAPPER_OF_PRIMITIVE) as CarrierKind[];

/** Whether `method` is the realm's function object `id` (SameValue), answering `answer`. */
export function identityTest(
  b: ChainBuilders,
  instr: IrInstr,
  id: string,
  method: IrValueId,
  answer: Arm,
): BuiltinMethodTest {
  const [builtin, cond] = [b.fresh(), b.fresh()];
  return {
    instrs: [...b.realmIntrinsic(id, builtin), b.intrinsic(instr, "js.value.strict_eq", [method, builtin], cond)],
    cond,
    answer,
  };
}

/**
 * The wrappers' method `name` called on `receiver` through `method`, read under that name (read under another name it
 * is no such call: the dispatcher's built-in arm aborts). `radix`: the call's argument, which (#7350 B3e)
 * Number.prototype.toString reads as its radix (`number-to-string-radix.ts`; String's and Boolean's `toString` ignore
 * it).
 */
function wrapperMethodTest(
  b: BuiltinMethodBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  name: "valueOf" | "toString",
  method: IrValueId,
  receiver: IrValueId,
  radix: RadixArgument | undefined,
): BuiltinMethodTest {
  const [value, absent, cond, primitive] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  b.kinds.learn(primitive, PRIMITIVES);
  const text: Arm = (r) => {
    const string = b.fresh();
    return [...b.stringOf(instr, primitive, string), carried(string, r)];
  };
  const answer: Arm = (r) =>
    name === "valueOf"
      ? [carried(primitive, r)]
      : radix === undefined
        ? text(r)
        : b.kindChain(
            instr,
            primitive,
            r,
            (kind, s) =>
              kind === "number" ? numberToStringRadix(b, instr, program, primitive, radix, text)(s) : text(s),
            PRIMITIVES,
            CARRIER,
          );
  return {
    instrs: [
      ...b.selectorCall("js.object.wrapper-data", [receiver, method], WRAPPER_DATA[name], value),
      ...b.anyKind(instr, ["null"], value, absent),
      { kind: "unary", op: "i32.eqz", rand: absent, result: cond, resultType: BOOLEAN },
    ],
    cond,
    answer: (r) => [carried(value, primitive), ...answer(r)],
  };
}

/**
 * (§20.5.3.4) Error.prototype.toString of `receiver`: the realm's for an object; a TypeError for a primitive, which
 * reaches it only where a program can write it to a wrapper prototype or (#7557) call it with any `this` (`primitives`).
 */
function errorToString(b: ChainBuilders, instr: IrInstr, receiver: IrValueId, primitives: boolean): Arm {
  const object: Arm = (r) => [realmCall("js.object.error-to-string", [receiver], r)];
  if (!primitives) return object;
  return (r) =>
    b.kindChain(
      instr,
      receiver,
      r,
      (kind, s) =>
        IS_OBJECT[kind]
          ? object(s)
          : typeErrorThen(
              { ...b, carrier: CARRIER },
              "Error.prototype.toString requires that 'this' be an Object",
              b.intrinsic(instr, "js.value.undefined", [], s),
            ),
      b.kinds.kindsOf(receiver),
      CARRIER,
    );
}

/** §20.1.3.6 Object.prototype.toString's answer: the tag of `receiver`. */
const tagAnswer =
  (b: ChainBuilders, program: LegalizationProgram, instr: IrInstr, receiver: IrValueId): Arm =>
  (r) => {
    const tag = b.fresh();
    return [...objectTagOf(b, program, instr, receiver, tag), carried(tag, r)];
  };

/**
 * (#7574) Object.prototype's `toString` (§20.1.3.6, the tag of `receiver`) and `valueOf` (§20.1.3.7: ToObject of
 * `receiver`, the Object constructor's own (`toObjectOf`): its TypeError for `undefined` and `null`, a primitive's
 * wrapper where the realm holds its prototype, else the run-time abort) called on `receiver` through `method`.
 */
function objectPrototypeMethodTest(
  b: BuiltinMethodBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  name: "valueOf" | "toString",
  method: IrValueId,
  receiver: IrValueId,
): BuiltinMethodTest {
  const answer: Arm =
    name === "toString"
      ? tagAnswer(b, program, instr, receiver)
      : (r) =>
          b.kindChain(
            instr,
            receiver,
            r,
            (kind, s) => {
              if (MEMBER_ACCESS_ARM[kind] === "type-error")
                return typeErrorThen(
                  { ...b, carrier: CARRIER },
                  "Cannot convert undefined or null to object",
                  b.intrinsic(instr, "js.value.undefined", [], s),
                );
              const object = toObjectOf(b, receiver, kind, s);
              return object && (object.wrapper === undefined || program.objects.wrappers.has(object.wrapper))
                ? object.instrs
                : b.abort(instr, "Object.prototype.valueOf of a primitive whose wrapper the realm does not hold", s);
            },
            b.kinds.kindsOf(receiver),
            CARRIER,
          );
  return identityTest(b, instr, objectPrototypeMethodId(name), method, answer);
}

/**
 * The realm's conversion methods a method read under `name` may be, in the order a call tests them:
 * Error.prototype.toString where a value may be an error, a wrapper prototype's `valueOf` / `toString` where a value
 * may be a wrapper, (#7574) Object.prototype's where the program can obtain the root. The one list OrdinaryToPrimitive,
 * P1's call and the object tag share. (#7557) `detached`: the receiver may be any value (the built-in caller's `this`).
 */
export function conversionMethodTests(
  b: BuiltinMethodBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  name: string,
  method: IrValueId,
  receiver: IrValueId,
  radix?: RadixArgument,
  detached = false,
): (() => BuiltinMethodTest)[] {
  const wrappers = program.objects.wrappers.size > 0;
  return [
    ...(name === "toString" && holdsFamily(program, "error")
      ? [
          () =>
            identityTest(b, instr, ERROR_TO_STRING_ID, method, errorToString(b, instr, receiver, detached || wrappers)),
        ]
      : []),
    ...((name === "valueOf" || name === "toString") && wrappers
      ? [() => wrapperMethodTest(b, instr, program, name, method, receiver, radix)]
      : []),
    ...((name === "valueOf" || name === "toString") && holdsFamily(program, "object")
      ? [() => objectPrototypeMethodTest(b, instr, program, name, method, receiver)]
      : []),
  ];
}

/** (#7557) Whether `callee` is the realm's `Function.prototype.call` (§20.2.3.3), answering `answer`. */
export const realmCallTest = (b: ChainBuilders, instr: IrInstr, callee: IrValueId, answer: Arm): BuiltinMethodTest =>
  identityTest(b, instr, FUNCTION_CALL_ID, callee, answer);

/**
 * (#7557) `answer` where the `call` that `holder` holds is the realm's (§20.2.3.3, read through [[Get]]: an own `call`
 * of a method counts as much as a replaced `Function.prototype.call`); any other is the run-time abort.
 */
function throughRealmCall(b: ChainBuilders, instr: IrInstr, holder: IrValueId, answer: Arm): Arm {
  const [text, key, callee] = [b.fresh(), b.fresh(), b.fresh()];
  const realms = () => realmCallTest(b, instr, callee, answer);
  return (r) => [
    b.text("call", text),
    carried(text, key),
    realmCall("js.object.get", [holder, key, holder], callee),
    ...builtinMethodChain(
      b,
      [realms],
      (s) => b.abort(instr, "a `call` that is not Function.prototype.call", s),
      CARRIER,
    )(r),
  ];
}

/**
 * `Object.prototype.toString.call(v)` (`dyn.object_tag`) into its result, by identity. (#7574) Where the program can
 * obtain the root, the method is the one the root holds as `toString`, answered by the table above, called through the
 * `call` that method holds ({@link throughRealmCall}); any other method is the run-time abort. Elsewhere no program
 * value is the method: it is the realm's, and its `call` is the one Function.prototype holds.
 */
export function dynamicObjectTag(
  b: BuiltinMethodBuilders,
  program: LegalizationProgram,
  instr: Extract<IrInstr, { kind: "dyn.object_tag" }>,
): IrInstr[] {
  const [holder, text, key, method, tag] = [b.fresh(), b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  // Every method of the table answers a string.
  b.kinds.learn(tag, ["string"]);
  const tagged = (read: IrInstr[], call: Arm): IrInstr[] => [
    ...read,
    ...call(tag),
    ...b.stringOf(instr, tag, instr.result!),
  ];
  if (!holdsFamily(program, "object"))
    return tagged(
      b.realmIntrinsic(FUNCTION_PROTOTYPE_ID, holder),
      throughRealmCall(b, instr, holder, tagAnswer(b, program, instr, instr.value)),
    );
  const tests = conversionMethodTests(b, instr, program, "toString", method, instr.value).map((test) => () => {
    const held = test();
    return { ...held, answer: throughRealmCall(b, instr, method, held.answer) };
  });
  return tagged(
    [
      ...b.realmIntrinsic(OBJECT_PROTOTYPE_ID, holder),
      b.text("toString", text),
      carried(text, key),
      realmCall("js.object.get", [holder, key, holder], method),
    ],
    builtinMethodChain(
      b,
      tests,
      (r) => b.abort(instr, "Object.prototype.toString replaced by a method the realm cannot call", r),
      CARRIER,
    ),
  );
}

/** (#7486) The reasons of the run-time aborts below. */
const ROOT_OWN = "an own-property operation on Object.prototype with a key the realm's root may lack";
const FUNCTION_PROTOTYPE_OWN = "an own-property operation on Function.prototype with a key the realm's may lack";
const STRING_OBJECT_OWN = "an own-property operation on a String object with a key that may be an index";

/**
 * An own-property query of `object` with `key` (when it is a constant) that the realm could answer "absent" for a
 * property it lacks is the run-time abort; `then` otherwise: (#7574) where `object` is the root and `key` may be one
 * the root lacks (`OBJECT_PROTOTYPE_UNHELD_KEYS`), (#7557) where it is Function.prototype and `key` may be one that
 * lacks (`FUNCTION_PROTOTYPE_UNHELD_KEYS`), and where `object` is a String object ({@link unlessStringObject}).
 */
export function unlessUnheldOwnKey(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  key: string | undefined,
  then: Arm,
): Arm {
  const partial = (
    [
      ["object", OBJECT_PROTOTYPE_ID, OBJECT_PROTOTYPE_UNHELD_KEYS, ROOT_OWN],
      ["function", FUNCTION_PROTOTYPE_ID, FUNCTION_PROTOTYPE_UNHELD_KEYS, FUNCTION_PROTOTYPE_OWN],
    ] as const
  ).flatMap(([family, id, unheld, reason]) =>
    holdsFamily(program, family) && (key === undefined || unheld.has(key))
      ? [() => identityTest(b, instr, id, object, (r) => b.abort(instr, reason, r))]
      : [],
  );
  return builtinMethodChain(b, partial, unlessStringObject(b, instr, program, object, key, then), CARRIER);
}

/**
 * (#7561) #7350 B3b-1's interim abort: a String object's index properties are virtual and the realm lacks them (B3c),
 * so an own-property query of `object` with a key that may be an array index is the run-time abort where `object` is a
 * String object; `then` otherwise, and wherever no String object can exist.
 */
function unlessStringObject(
  b: ChainBuilders,
  instr: IrInstr,
  program: LegalizationProgram,
  object: IrValueId,
  key: string | undefined,
  then: Arm,
): Arm {
  if (!program.objects.wrappers.has("String") || (key !== undefined && !isArrayIndexKey(key))) return then;
  // Only a non-empty string has index properties (String.prototype's is "").
  return (r) => {
    const [absent, data, string, characters, indexed] = [b.fresh(), b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    return [
      { kind: "const", value: { kind: "null", ty: CARRIER }, result: absent, resultType: CARRIER },
      ...b.selectorCall("js.object.wrapper-data", [object, absent], WRAPPER_DATA.slot, data),
      b.intrinsic(instr, "js.value.is_string", [data], string),
      b.intrinsic(instr, "js.value.to_boolean", [data], characters),
      { kind: "binary", op: "i32.and", lhs: string, rhs: characters, result: indexed, resultType: BOOLEAN },
      b.branch(indexed, (s) => b.abort(instr, STRING_OBJECT_OWN, s), then, r, CARRIER),
    ];
  };
}

/**
 * (#7557) The built-in functions a value of the program may be (the source reads the name as a value,
 * `ProgramObjects.methodValues`) that the realm's built-in caller answers and that have no [[Construct]]: the methods
 * held by name, `Array.isArray`, the statics, `Function.prototype`, and the conversion methods and `trim` of the
 * families the program holds. `new` of one is IsConstructor's TypeError (`dynamicConstruct`), never the caller's
 * [[Call]].
 */
export function heldNonConstructors(program: LegalizationProgram): readonly string[] {
  const { objects } = program;
  const read = (name: string): boolean => objects.methodValues.has(name);
  const conversions = BUILTIN_RUNG_NAMES.conversions.filter(read);
  return [
    ...[...objects.prototypeMethodNames].filter(read).map((name) => PROTOTYPE_METHOD_IDS.get(name)!),
    ...(holdsFamily(program, "array") && read(BUILTIN_RUNG_NAMES.isArray) ? [IS_ARRAY_ID] : []),
    ...[...objects.staticValues].map(objectStaticId),
    ...(holdsFamily(program, "function") ? [FUNCTION_PROTOTYPE_ID] : []),
    ...(holdsFamily(program, "error") && read("toString") ? [ERROR_TO_STRING_ID] : []),
    ...(holdsFamily(program, "object") ? conversions.map(objectPrototypeMethodId) : []),
    ...[...objects.wrappers].flatMap((wrapper) => conversions.map((name) => wrapperMethodId(wrapper, name))),
    ...(objects.wrappers.has("String") && read(BUILTIN_RUNG_NAMES.trim)
      ? [wrapperMethodId("String", BUILTIN_RUNG_NAMES.trim)]
      : []),
  ];
}

/** The tests in turn, each answering where it holds, else `otherwise`; into the arm's result, of `resultType`. */
export function builtinMethodChain(
  b: { readonly branch: (cond: IrValueId, then: Arm, else_: Arm, result: IrValueId, resultType: IrType) => IrInstr },
  tests: readonly (() => BuiltinMethodTest)[],
  otherwise: Arm,
  resultType: IrType,
): Arm {
  return tests.reduceRight(
    (next: Arm, test) =>
      (r: IrValueId): IrInstr[] => {
        const { instrs, cond, answer } = test();
        return [...instrs, b.branch(cond, answer, next, r, resultType)];
      },
    otherwise,
  );
}
