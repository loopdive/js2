// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 G1, #7561) The realm's built-in methods the dispatcher cannot call, answered where a call may reach one: in
 * OrdinaryToPrimitive (`ordinary-to-primitive.ts`), in P1's method call (`dynamic-prototype-methods.ts`) and in the
 * folded object tag (`dynamic-object-tag-call.ts`). Each is a
 * {@link BuiltinMethodTest} on the method the call read: by identity with the realm's function object (an
 * Object.prototype method, Error.prototype.toString), or for the wrappers' `valueOf` and `toString` (§22.1.3.35 /
 * §22.1.3.29, §21.1.3.7 / §21.1.3.6, §20.3.3.3 / §20.3.3.2) through the realm: `js.object.wrapper-data` answers
 * thisXValue(this) where the method is a held prototype's of that name, and `null` for any other method; `toString`
 * then answers ToString of that primitive. A call tests them in turn ({@link builtinMethodChain}), so an override of
 * any of them is a source function the dispatcher calls.
 */
import { BRANDS_BELOW_PROXY, type RealmBrand } from "../../shared/contracts/realm-brands.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { ToPrimitiveVariant } from "./to-primitive-variants.js";
import { objectToLocaleString, type BuiltinCall } from "./builtin-method-algorithms.js";
import type { BuiltinRung } from "./dynamic-prototype-methods.js";
import { IR_CLOSURE_BOUND } from "../core/closure-invocation-callables.js";
import {
  ARRAY_TO_STRING_ID,
  REGEXP_TO_STRING_ID,
  BUILTIN_RUNG_NAMES,
  ERROR_TO_STRING_ID,
  NATIVE_WRAPPER_CONSTRUCTORS,
  WRAPPER_DATA,
  WRAPPER_OF_PRIMITIVE,
  functionPrototypeMethodId,
  objectPrototypeMethodId,
  realmMethodId,
  wrapperMethodId,
  type FunctionPrototypeMethod,
  primitivePrototypeName,
} from "./builtin-prototype-keys.js";
import { TO_OBJECT, closureCall, hasBrand, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import {
  IS_OBJECT,
  MEMBER_ACCESS_ARM,
  holdsFamily,
  isOrdinaryObject,
  madeObjectKinds,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";
import { errorText } from "./error-text.js";
import { heldObjectOf } from "./dynamic-object-constructors.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { withProxies } from "./proxy-dispatch.js";
import { arrayToString } from "./dynamic-array-join.js";
import { regexpToString } from "./regexp-to-string.js";
import { objectTagOf } from "./dynamic-object-tag.js";
import { numberToStringRadix, type RadixArgument } from "./number-to-string-radix.js";
import { bigintMethodAnswer, bigintToLocaleString } from "./dynamic-bigint.js";
import { symbolMethodAnswer } from "./dynamic-symbol.js";
import { numberDecimalFormat } from "./dynamic-number-format-methods.js";
import { dateMethodAnswer } from "./dynamic-date.js";

/**
 * (#7732, #7934, #8297) A realm family's `valueOf` / `toString` at a call, by the prototype that holds them:
 * thisBigIntValue's, thisSymbolValue's, ThisTimeValue's.
 */
const FAMILY_METHOD_ANSWERS = {
  bigint: { prototype: primitivePrototypeName("bigint"), answer: bigintMethodAnswer },
  symbol: { prototype: primitivePrototypeName("symbol"), answer: symbolMethodAnswer },
  date: { prototype: "Date.prototype", answer: dateMethodAnswer },
} as const;

/** A built-in method a call may reach: whether the method read is it (`instrs` into `cond`), and its answer. */
export interface BuiltinMethodTest {
  readonly instrs: IrInstr[];
  readonly cond: IrValueId;
  readonly answer: Arm;
}

/**
 * The legalization's builders the tests are written with: the chains, the program's conversions and the function's
 * slots, which (§23.1.3.36) Array.prototype.toString's join loops over.
 */
export type BuiltinMethodBuilders = ObjectStaticBuilders;

const PRIMITIVES = Object.keys(WRAPPER_OF_PRIMITIVE) as CarrierKind[];

/** Whether `method` is the realm's function object `id` (SameValue). */
export function isRealmFunction(
  b: ChainBuilders,
  instr: IrInstr,
  id: string,
  method: IrValueId,
): Omit<BuiltinMethodTest, "answer"> {
  const [builtin, cond] = [b.fresh(), b.fresh()];
  const equals = b.intrinsic(instr, "js.value.strict_eq", [method, builtin], cond);
  return { instrs: [...b.realmIntrinsic(id, builtin), equals], cond };
}

/**
 * Whether `method` is the realm's function object `id` (SameValue), or (#8157) any of the function objects `id`,
 * answering `answer`.
 */
export function identityTest(
  b: ChainBuilders,
  instr: IrInstr,
  id: string | readonly string[],
  method: IrValueId,
  answer: Arm,
): BuiltinMethodTest {
  const tests = (typeof id === "string" ? [id] : id).map((each) => isRealmFunction(b, instr, each, method));
  const instrs = tests.flatMap((test) => test.instrs);
  const conds = tests.map((test) => test.cond);
  const cond = conds.reduce((any, next) => {
    const either = b.fresh();
    instrs.push({ kind: "binary", op: "i32.or", lhs: any, rhs: next, result: either, resultType: BOOLEAN });
    return either;
  });
  return { instrs, cond, answer };
}

/** A built-in's algorithm at a call: its answer into `result`. */
export type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];

/** The rung of the one function object `id`, answering `algorithm` where the callee is it. */
export const identityRung = (
  id: string | readonly string[],
  algorithm: Algorithm,
  named: Pick<BuiltinRung, "name" | "thisless" | "realmCalls" | "key" | "ofString">,
): BuiltinRung => ({
  ...named,
  ids: typeof id === "string" ? [id] : id,
  test: (b, call) => identityTest(b, call.instr, id, call.callee, (r) => algorithm(b, call, r)),
});

/** A Number.prototype method's rung, which `numberDecimalFormat` answers. */
export const numberMethodRung = (name: Parameters<typeof numberDecimalFormat>[2]) =>
  identityRung(wrapperMethodId("Number", name), (b, call, r) => numberDecimalFormat(b, call, name, r), { name });

/**
 * (#8590) The held toLocaleString built-ins besides Array.prototype's: an Array or TypedArray toLocaleString's element
 * Invoke tests them in place (`dynamic-array-join.ts`). Not filtered by `prototypeMethodNames`, which never collects
 * `toLocaleString`: that Invoke reaches them whatever the source spells, and the built-in caller keeps them only where
 * `heldAsValue`.
 */
export const localeStringRungs = (program: LegalizationProgram): BuiltinRung[] => [
  ...(program.objects.wrappers.has("Number") ? [numberMethodRung(BUILTIN_RUNG_NAMES.localeString)] : []),
  ...(holdsFamily(program, "bigint")
    ? [
        identityRung(
          realmMethodId(primitivePrototypeName("bigint"), BUILTIN_RUNG_NAMES.localeString),
          (b, call, r) => bigintToLocaleString(b, call, receiverKinds(b, call.receiver, call.detached), r),
          { name: BUILTIN_RUNG_NAMES.localeString },
        ),
      ]
    : []),
  ...(holdsFamily(program, "object")
    ? [
        identityRung(objectPrototypeMethodId(BUILTIN_RUNG_NAMES.localeString), objectToLocaleString, {
          name: BUILTIN_RUNG_NAMES.localeString,
        }),
      ]
    : []),
];

/**
 * The kinds the `this` of a built-in's call may hold: any for a `detached` call (one through a value); else never
 * `undefined` or `null`, since the [[Get]] that read the callee of a method call threw for them and ToPrimitive
 * converts an object.
 */
export const receiverKinds = (b: ChainBuilders, receiver: IrValueId, detached: boolean): readonly CarrierKind[] =>
  b.kinds.kindsOf(receiver).filter((kind) => detached || MEMBER_ACCESS_ARM[kind] !== "type-error");

/** `then` where the object `value` carries the realm brand `brand`, else `otherwise`; both answer a `type`. */
export const branded =
  (b: ChainBuilders, value: IrValueId, brand: RealmBrand, then: Arm, otherwise: Arm, type: IrType = CARRIER): Arm =>
  (r) => {
    const test = b.fresh();
    return [...hasBrand(b, value, brand, test), b.branch(test, then, otherwise, r, type)];
  };

/** {@link branded} of a `value` that may hold a kind without brands (a function): `otherwise` there. */
export const whereBranded =
  (
    b: ChainBuilders,
    instr: IrInstr,
    value: IrValueId,
    brand: RealmBrand,
    then: Arm,
    otherwise: Arm,
    type: IrType = CARRIER,
  ): Arm =>
  (r) =>
    b.answeringProxies.splitKinds(
      instr,
      value,
      isOrdinaryObject,
      branded(b, value, brand, then, otherwise, type),
      () => otherwise,
      r,
      type,
    );

/** The builders of a brand test, which asks the program whether an ordinary object may be of the proxy kind. */
export type BrandBuilders = ChainBuilders & Pick<ObjectStaticBuilders, "program">;

/**
 * {@link branded} of a `value` of the proxy kind: an object made ordinary, whose prototypes end at a proxy, keeps its slots;
 * a proxy has none.
 */
export const brandedRecord = (
  b: BrandBuilders,
  value: IrValueId,
  brand: RealmBrand,
  then: Arm,
  otherwise: Arm,
): Arm => {
  if (!madeObjectKinds(b.program).includes("proxy")) return otherwise;
  return (r) => {
    const own = b.fresh();
    return [
      realmCall("js.object.is-ordinary-carrier", [value], own),
      b.branch(own, branded(b, value, brand, then, otherwise), otherwise, r, CARRIER),
    ];
  };
};

/**
 * `whole` where `value` (of `kinds`) is an object carrying `brand`, else the TypeError `message`: RequireInternalSlot
 * (§10.1.15), into `result`.
 */
export function requireBrand(
  b: BrandBuilders,
  instr: IrInstr,
  value: IrValueId,
  kinds: readonly CarrierKind[],
  brand: RealmBrand,
  message: string,
  whole: Arm,
  result: IrValueId,
): IrInstr[] {
  const mismatch: Arm = (r) => typeErrorAnswer(b, instr, message, r);
  return b.answeringProxies.kindChain(
    instr,
    value,
    result,
    (kind, r) => {
      if (isOrdinaryObject(kind)) return branded(b, value, brand, whole, mismatch)(r);
      const mayBrand = kind === "proxy" && BRANDS_BELOW_PROXY.includes(brand);
      return (mayBrand ? brandedRecord(b, value, brand, whole, mismatch) : mismatch)(r);
    },
    kinds,
    CARRIER,
  );
}

/**
 * {@link requireBrand} of the receiver of `call` to the built-in `<prototype>.<method>`, with its incompatible-receiver
 * TypeError: RequireInternalSlot, and (#8070) ValidateTypedArray's first step (its bounds: `requireInBounds`).
 */
export function requireReceiverBrand(
  b: BrandBuilders,
  { instr, receiver, detached }: Pick<BuiltinCall, "receiver" | "detached"> & { readonly instr: IrInstr },
  brand: RealmBrand,
  prototype: string,
  method: string,
  whole: Arm,
  result: IrValueId,
): IrInstr[] {
  const message = incompatibleReceiver(prototype, method);
  return requireBrand(b, instr, receiver, receiverKinds(b, receiver, detached), brand, message, whole, result);
}

/** `whole` where `value` is callable (IsCallable, §7.2.3), else the TypeError `message`, into `result`. */
export function requireCallable(
  b: ChainBuilders,
  instr: IrInstr,
  value: IrValueId,
  message: string,
  whole: Arm,
  result: IrValueId,
): IrInstr[] {
  const callable = b.callable(instr, value);
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, message, r);
  return [...callable.instrs, b.branch(callable.cond, whole, invalid, result, CARRIER)];
}

/** The TypeError message of `<prototype>.prototype.<method>` called on a receiver without its internal slots. */
export const incompatibleReceiver = (prototype: string, method: string): string =>
  `Method ${prototype}.prototype.${method} called on incompatible receiver`;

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
 * (§20.5.3.4) Error.prototype.toString of `call`'s receiver: its text for an object; a TypeError for a primitive,
 * which reaches it only where a program can write it to a wrapper prototype (`wrappers`) or (#7557) call it with any
 * `this` (a `detached` call).
 */
function errorToString(b: BuiltinMethodBuilders, call: ConversionCall, wrappers: boolean): Arm {
  const { instr, receiver } = call;
  const object: Arm = (r) => errorText(b, instr, receiver, r);
  if (!wrappers && call.detached !== true && !thisKinds(b, call).includes("proxy")) return object;
  return (r) =>
    b.kindChain(
      instr,
      receiver,
      r,
      (kind, s) =>
        IS_OBJECT[kind]
          ? object(s)
          : typeErrorAnswer(b, instr, "Error.prototype.toString requires that 'this' be an Object", s),
      thisKinds(b, call),
      CARRIER,
    );
}

/** §20.1.3.6 Object.prototype.toString's answer: the tag of `receiver`, read as one of `kinds` where they are given. */
export const tagAnswer =
  (
    b: ChainBuilders,
    program: LegalizationProgram,
    instr: IrInstr,
    receiver: IrValueId,
    kinds?: readonly CarrierKind[],
  ): Arm =>
  (r) => {
    const tag = b.fresh();
    return [...objectTagOf(b, program, instr, receiver, tag, kinds), carried(tag, r)];
  };

/** (#8376) {@link tagAnswer} of a receiver that may be a proxy, which answers it through its internal methods. */
export const receiverTagAnswer = (
  b: BuiltinMethodBuilders,
  program: LegalizationProgram,
  instr: IrInstr,
  receiver: IrValueId,
  kinds: readonly CarrierKind[] = b.kinds.kindsOf(receiver),
): Arm =>
  kinds.includes("proxy")
    ? withProxies(
        b,
        instr,
        receiver,
        (proxies, proxy) => (r) => proxies.tag(instr, proxy, r),
        (object) => tagAnswer(b, program, instr, object),
        CARRIER,
      )
    : tagAnswer(b, program, instr, receiver, kinds);

/**
 * (#7574) Object.prototype's `toString` (§20.1.3.6, the tag of `receiver`) and `valueOf` (§20.1.3.7: ToObject of
 * `receiver`, the Object constructor's own (`heldObjectOf`): its TypeError for `undefined` and `null`, which only a
 * `detached` call's `this` can be ({@link receiverKinds}), a primitive's wrapper where the realm holds its prototype,
 * else the run-time abort) called on `call`'s receiver through its method.
 */
function objectPrototypeMethodTest(
  b: BuiltinMethodBuilders,
  call: ConversionCall,
  program: LegalizationProgram,
  name: "valueOf" | "toString",
): BuiltinMethodTest {
  const { instr, method, receiver } = call;
  const answer: Arm =
    name === "toString"
      ? receiverTagAnswer(b, program, instr, receiver, thisKinds(b, call))
      : (r) =>
          b.answeringProxies.kindChain(
            instr,
            receiver,
            r,
            (kind, s) => {
              if (MEMBER_ACCESS_ARM[kind] === "type-error") return typeErrorAnswer(b, instr, TO_OBJECT, s);
              return (
                heldObjectOf(b, program.objects, receiver, kind, s) ??
                b.abort(instr, "Object.prototype.valueOf of a primitive whose wrapper the realm does not hold", s)
              );
            },
            thisValueKinds(b, call),
            CARRIER,
          );
  return identityTest(b, instr, objectPrototypeMethodId(name), method, answer);
}

/**
 * A call of a conversion method read as `method`: its `this`, the argument Number.prototype.toString reads as its
 * radix, and (#7557) whether `this` may be any value (`detached`: the call is through a value).
 */
export interface ConversionCall {
  readonly instr: IrInstr;
  readonly method: IrValueId;
  readonly receiver: IrValueId;
  readonly radix?: RadixArgument;
  readonly detached?: boolean;
  /** (#7746) OrdinaryToPrimitive's call: `this` is the object it converts, of this kind alone. */
  readonly converting?: ToPrimitiveVariant["receiver"];
}
/**
 * The kinds a method test reads `call`'s receiver as. By default that is every kind the receiver's value may hold
 * (`kinds`). (#7746) In OrdinaryToPrimitive the receiver is the object being converted, so it is that one kind.
 */
const thisKinds = (
  b: ChainBuilders,
  call: ConversionCall,
  kinds: readonly CarrierKind[] = b.kinds.kindsOf(call.receiver),
): readonly CarrierKind[] => (call.converting === undefined ? kinds : [call.converting]);
/** {@link thisKinds} of a method that reads its `this` as a value ({@link receiverKinds}). */
const thisValueKinds = (b: ChainBuilders, call: ConversionCall): readonly CarrierKind[] =>
  thisKinds(b, call, receiverKinds(b, call.receiver, call.detached === true));
/** A conversion method the realm holds: the catalog ids of its function objects, and its test at a call. */
export interface ConversionMethod {
  readonly ids: readonly string[];
  /** (#8455) Its name where `ids` varies with the program (`BuiltinRung.key`). */
  readonly key?: string;
  readonly test: (b: BuiltinMethodBuilders, call: ConversionCall) => BuiltinMethodTest;
}

/**
 * Whether the realm holds its root with the conversion methods: the program names `Object`, or derives a class, whose
 * `super(…)` tests its parent for `Object` (`builtinSuperTests`).
 */
const holdsRealmRoot = (program: LegalizationProgram): boolean =>
  holdsFamily(program, "object") || program.objects.derivedClasses === true;

/**
 * The realm's conversion methods a method read under `name` may be, in the order a call tests them:
 * Error.prototype.toString where a value may be an error, a wrapper prototype's `valueOf` / `toString` where a value
 * may be a wrapper, (#7732, #7934, #8297) a family's prototype's where a value may be a BigInt, a Symbol or a Date,
 * (#7574) Object.prototype's where the root may hold them, (#8424) RegExp.prototype.toString where a value may
 * be a RegExp. The one list OrdinaryToPrimitive, P1's call, the object tag and (#7557) the built-in caller share.
 */
export function conversionMethods(program: LegalizationProgram, name: string): ConversionMethod[] {
  if (name !== "valueOf" && name !== "toString") return [];
  const wrappers = NATIVE_WRAPPER_CONSTRUCTORS.filter((name) => program.objects.wrappers.has(name));
  return [
    ...(name === "toString" && holdsFamily(program, "error")
      ? [
          {
            ids: [ERROR_TO_STRING_ID],
            test: (b: BuiltinMethodBuilders, call: ConversionCall) =>
              identityTest(b, call.instr, ERROR_TO_STRING_ID, call.method, errorToString(b, call, wrappers.length > 0)),
          },
        ]
      : []),
    ...(wrappers.length > 0
      ? [
          {
            ids: wrappers.map((wrapper) => wrapperMethodId(wrapper, name)),
            key: `wrapper.${name}`,
            test: (b: BuiltinMethodBuilders, { instr, method, receiver, radix }: ConversionCall) =>
              wrapperMethodTest(b, instr, program, name, method, receiver, radix),
          },
        ]
      : []),
    ...(Object.keys(FAMILY_METHOD_ANSWERS) as (keyof typeof FAMILY_METHOD_ANSWERS)[])
      .filter((family) => holdsFamily(program, family))
      .map((family) => {
        const { prototype, answer } = FAMILY_METHOD_ANSWERS[family];
        const id = realmMethodId(prototype, name);
        return {
          ids: [id],
          test: (b: BuiltinMethodBuilders, call: ConversionCall) => {
            const { instr, receiver, radix } = call;
            return identityTest(
              b,
              instr,
              id,
              call.method,
              answer(b, instr, name, receiver, thisValueKinds(b, call), radix),
            );
          },
        };
      }),
    ...(name === "toString" && holdsFamily(program, "array")
      ? [
          {
            ids: [ARRAY_TO_STRING_ID],
            test: (b: BuiltinMethodBuilders, call: ConversionCall) =>
              identityTest(b, call.instr, ARRAY_TO_STRING_ID, call.method, (r) =>
                arrayToString(b, call.instr, call.receiver, thisValueKinds(b, call), r),
              ),
          },
        ]
      : []),
    ...(name === "toString" && holdsFamily(program, "regexp")
      ? [
          {
            ids: [REGEXP_TO_STRING_ID],
            test: (b: BuiltinMethodBuilders, call: ConversionCall) =>
              identityTest(
                b,
                call.instr,
                REGEXP_TO_STRING_ID,
                call.method,
                regexpToString(b, call.instr, call.receiver, thisValueKinds(b, call)),
              ),
          },
        ]
      : []),
    ...(holdsRealmRoot(program)
      ? [
          {
            ids: [objectPrototypeMethodId(name)],
            test: (b: BuiltinMethodBuilders, call: ConversionCall) => objectPrototypeMethodTest(b, call, program, name),
          },
        ]
      : []),
  ];
}

/** {@link conversionMethods}' tests at `call`. */
export const conversionMethodTests = (
  b: BuiltinMethodBuilders,
  program: LegalizationProgram,
  name: string,
  call: ConversionCall,
): (() => BuiltinMethodTest)[] =>
  conversionMethods(program, name).map(
    ({ test }) =>
      () =>
        test(b, call),
  );

/** (#7557, #7560) Whether `callee` is the realm's `Function.prototype.<name>` (§20.2.3), answering `answer`. */
export const functionMethodTest = (
  b: ChainBuilders,
  instr: IrInstr,
  name: FunctionPrototypeMethod,
  callee: IrValueId,
  answer: Arm,
): BuiltinMethodTest => identityTest(b, instr, functionPrototypeMethodId(name), callee, answer);

/**
 * (#7560) Whether `value` is a bound function (§10.4.1), answering `answer` over its record
 * `[target, boundThis, ...boundArgs]` (`js.closure.bound`, null for any other value). Only a program that spells
 * `bind` can hold one ({@link bindsFunctions}).
 */
export function boundFunctionTest(
  b: ChainBuilders,
  value: IrValueId,
  answer: (record: IrValueId) => Arm,
): BuiltinMethodTest {
  const [record, unbound, cond] = [b.fresh(), b.fresh(), b.fresh()];
  return {
    instrs: [
      closureCall(IR_CLOSURE_BOUND, [value], record),
      { kind: "unary", op: "ref.is_null", rand: record, result: unbound, resultType: BOOLEAN },
      { kind: "unary", op: "i32.eqz", rand: unbound, result: cond, resultType: BOOLEAN },
    ],
    cond,
    answer: answer(record),
  };
}
/**
 * (#7560) Whether a value of the program may be a bound function: the source spells `bind`, or (#8071) it holds the
 * Promise or Proxy family, whose resolving functions and revokers use bound functions.
 */
export const bindsFunctions = (program: LegalizationProgram): boolean =>
  program.objects.prototypeMethodNames.has("bind") ||
  program.objects.realmFamilies.has("promise") ||
  program.objects.realmFamilies.has("proxy");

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
