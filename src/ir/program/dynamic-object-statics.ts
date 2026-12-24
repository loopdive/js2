// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) The dynamic-value legalization of the recognised `Object` statics (`src/ir/realm/realm-static-call.ts`): the
 * front end emits one helper call per static over its arguments as carriers, already evaluated in source order and
 * padded with `undefined` to the catalog's length; this module writes the specification's steps that precede the
 * realm's descriptor bodies (`object-static-bodies.ts`): each argument's kind test (a TypeError for a primitive) and
 * ToPropertyKey (the program's own ToString, which can call a key's `toString`), in the specification's order.
 * (#7580) The same algorithm answers a call through the realm's static as a value (`objectStaticTest`).
 */
import { wellKnownSymbol } from "./dynamic-symbol.js";
import type { FunctionOperationBuilders } from "./dynamic-function-operations.js";
import type { IrInstr, IrSlotDef, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { IterationSlots } from "./dynamic-iterator-record.js";
import { numberConst } from "./dynamic-value-types.js";
import { heldObjectOf, toObjectOf } from "./dynamic-object-constructors.js";
import type { NativeObjectStatic } from "../../runtime/contracts/native-realm-catalog.js";
import { ordinaryDescriptor, ownPropertyDescriptors } from "./own-key-loop.js";
import { proxyIntegrity } from "./proxy-integrity.js";
import { proxyDescriptor, proxyKeyList } from "./proxy-key-lists.js";
import { ownKeyListOf, type OwnKeyListContract } from "../runtime/contracts/manifest.js";
import type { ObjectTrap } from "../../shared/contracts/proxy.js";
import { NOT_A_PROTOTYPE, objectSetPrototype, withPrototype } from "./dynamic-set-prototype.js";
import { V8_ERROR_KEYS, isRealmCatalogKey, nativeObjectStatic, objectStaticId } from "./builtin-prototype-keys.js";
import { descriptorFlag } from "./dynamic-descriptor-objects.js";
import {
  TO_OBJECT,
  dataObject,
  namedKey,
  realmCall,
  typeErrorAnswer,
  typeErrorThen,
  type RealmConstructionBuilders,
} from "./dynamic-realm-calls.js";
import { objectAssign, objectPropertyList } from "./dynamic-copy-properties.js";
import { objectFromEntries, objectGroupBy } from "./dynamic-iterated-objects.js";
import { arrayBrandOfKind, type BuiltinCall } from "./builtin-method-algorithms.js";
import {
  BOOLEAN,
  CARRIER,
  booleanConst,
  boxedBoolean,
  carried,
  holdsObject,
  type Arm,
  type ChainBuilders,
  type Conversion,
  type conversionBuilders,
} from "./dynamic-value-chains.js";
import { identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { constantIndex, createIndex, hasBy, indexKey, whereIndex } from "./dynamic-index-operations.js";
import { unnamedAccessError } from "./dynamic-property-errors.js";
import { heldPrototype } from "./dynamic-member-reads.js";
import { preventExtensionsOf } from "./dynamic-typed-array-resize.js";
import {
  ownKeyList,
  ownPropertyOfKind,
  unlessStringObject,
  unlessUnheldOwnKey,
  type OwnPropertyKey,
} from "./own-property-guards.js";
import { defineTypedArrayElement, whereTypedArrayElement } from "./typed-array-element-keys.js";
import {
  computedMemberAccess,
  constantArgumentOf,
  constantOperandOf,
  accessSymbolKey,
  unlessUnpinned,
  type MemberAccessBuilders,
  type ProxyArms,
} from "./dynamic-member-access.js";
import {
  IS_OBJECT,
  MEMBER_ACCESS_ARM,
  article,
  holdsFamily,
  isSymbolKind,
  objectKinds,
  type CarrierKind,
  type LegalizationProgram,
} from "./dynamic-value-kinds.js";

const HELPER_PREFIX = "__ir_object_static:";
/** The front end's helper symbol for `Object.<name>`. */
export const objectStaticHelper = (name: NativeObjectStatic): string => HELPER_PREFIX + name;
/** The static a helper symbol names, if it is one. */
export function objectStaticOfHelper(symbol: string): NativeObjectStatic | undefined {
  return symbol.startsWith(HELPER_PREFIX) ? nativeObjectStatic(symbol.slice(HELPER_PREFIX.length))?.name : undefined;
}

/** The legalization's builders, with its ToString (`stringOf`, ToPropertyKey here). */
export type ObjectStaticBuilders = ChainBuilders & {
  /** A fresh slot of the function being legalized, named `name`: a loop's index or accumulator. */
  readonly slot: (name: string, type: IrSlotDef["type"]) => number;
  /** (#8109) The record slots of each iteration a front-end loop runs, by the value that names it. */
  readonly iterations: Map<IrValueId, IterationSlots>;
  /** `held`: the kinds `value` may hold, where fewer than its own (one arm of a kind chain). */
  readonly stringOf: Conversion;
  /** The ToString half of ToPropertyKey: an object whose primitive is a Symbol is the run-time abort. */
  readonly keyTextOf: Conversion;
  readonly primitivesOf: RealmConstructionBuilders["primitivesOf"];
  readonly toNumber: Conversion;
  /** (#8297) ToPrimitive under a hint (`conversionBuilders`' `primitiveOf`): its steps and the primitive carrier. */
  readonly primitiveOf: ReturnType<typeof conversionBuilders>["primitiveOf"];
  /** (#8378) `Number(v)` of a once-evaluated carrier: {@link toNumber}, but a BigInt converts. */
  readonly numberOfNumeric: Conversion;
  /** (#7561) What the program allows its values (the wrapper kinds it can hold). */
  readonly program: LegalizationProgram;
  readonly definitions: ReadonlyMap<IrValueId, IrInstr>;
  /** (#7979) What `new` is written with (`dynamic-function-operations.ts`), which Reflect.construct runs. */
  readonly functionOperations: FunctionOperationBuilders;
  /** (#8005) What a member access is written with (`dynamic-member-access.ts`), which Reflect.get, set and delete run. */
  readonly memberAccess: MemberAccessBuilders;
};
type Call = Extract<IrInstr, { kind: "call" }>;

/** The kinds the kernel's own-property roles serve: an ordinary object and a function object. */
const served = (kind: CarrierKind): boolean =>
  MEMBER_ACCESS_ARM[kind] === "object" || MEMBER_ACCESS_ARM[kind] === "function";

/** `undefined` and `null`, which ToObject refuses. */
const nullish = (kind: CarrierKind): boolean => MEMBER_ACCESS_ARM[kind] === "type-error";

/** `value` as a carrier into `key`: itself where its kind is `kept`, elsewhere its ToString. */
function keyKeeping(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  key: IrValueId,
  kept: (kind: CarrierKind) => boolean,
): IrInstr[] {
  return b.splitKinds(
    instr,
    value,
    kept,
    (r) => [carried(value, r)],
    (others) => (r) => {
      const text = b.fresh();
      return [...b.keyTextOf(instr, value, text, others), carried(text, r)];
    },
    key,
    CARRIER,
  );
}

/**
 * ToPropertyKey (§7.1.19) of `value`, or of the constant `known`, as a carrier into `key`: (#7934) a Symbol is its own
 * key, any other value its ToString. Literal strings stay visible to the realm's own-property requirement analysis.
 */
export function toPropertyKey(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  key: IrValueId,
  known: string | undefined = constantArgumentOf(b.definitions, value),
): IrInstr[] {
  if (known !== undefined) {
    const text = b.fresh();
    return [b.text(known, text), carried(text, key)];
  }
  return keyKeeping(b, instr, value, key, isSymbolKind);
}

/**
 * `PROPERTY_KEY_HELPER(value)`: (#8159) {@link toPropertyKey} of `value` into the call's result, which holds a string
 * or a Symbol.
 */
export function dynamicPropertyKey(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const result = instr.result!;
  b.kinds.learn(
    result,
    b.admitted.filter((kind) => kind === "string" || isSymbolKind(kind)),
  );
  return toPropertyKey(b, instr, instr.args[0]!, result);
}

/**
 * `EVALUATED_KEY_HELPER(value)`: what evaluating a computed key leaves of `value`. An object or a function is its
 * property key ({@link toPropertyKey}), the conversion that calls the program's `toString` and so must run once, where
 * the key is evaluated. A primitive stays itself: its conversion is not observable, and a member read by a number
 * reads an index, which its string would not on a primitive receiver.
 */
export function dynamicEvaluatedKey(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [value, result] = [instr.args[0]!, instr.result!];
  learnEvaluatedKey(b, value, result);
  return evaluatedKey(b, instr, value, result);
}

const evaluatedKey = (b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, key: IrValueId): IrInstr[] =>
  keyKeeping(b, instr, value, key, (kind) => !IS_OBJECT[kind]);

function learnEvaluatedKey(b: ObjectStaticBuilders, value: IrValueId, key: IrValueId): void {
  const held = b.kinds.kindsOf(value);
  const primitives = held.filter((kind) => !IS_OBJECT[kind]);
  b.kinds.learn(key, [
    ...new Set<CarrierKind>([...primitives, ...(primitives.length < held.length ? ["string" as const] : [])]),
  ]);
}

/**
 * `REFERENCE_KEY_HELPER(base, key)`: (#8577) the evaluated key a member reference keeps between its read and its write
 * (§6.2.5.5 step 3.c.i, §6.2.5.6). An object key throws for a base that is no object coercible before its conversion
 * runs (step 3.a); a primitive one leaves that to the read, whose message names it.
 */
export function dynamicReferenceKey(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [base, key] = instr.args as readonly [IrValueId, IrValueId];
  const result = instr.result!;
  learnEvaluatedKey(b, key, result);
  const refused: Arm = (r) =>
    b.kindChain(
      instr,
      base,
      r,
      (kind, s) => typeErrorAnswer(b, instr, unnamedAccessError("read", kind), s),
      b.kinds.kindsOf(base).filter(nullish),
      CARRIER,
    );
  return b.answeringProxies.splitKinds(
    instr,
    base,
    nullish,
    (r) =>
      b.splitKinds(
        instr,
        key,
        (kind) => IS_OBJECT[kind],
        refused,
        () => (s) => [carried(key, s)],
        r,
        CARRIER,
      ),
    () => (r) => evaluatedKey(b, instr, key, r),
    result,
    CARRIER,
  );
}

/**
 * The `in` operator's steps after its operands: a TypeError for a receiver that is no object, else
 * {@link hasProperty}. Neither reads a property or converts the key of a primitive receiver.
 */
export function dynamicHasProperty(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [receiver, operand] = instr.args as readonly [IrValueId, IrValueId];
  const valid = holdsObject(b, instr, receiver);
  const lookup = (r: IrValueId) => hasProperty(b, instr, receiver, operand, r);
  const invalid = (r: IrValueId) =>
    typeErrorThen({ ...b, carrier: CARRIER }, "Cannot use 'in' operator on a non-object", booleanConst(false, r));
  const result = instr.result!;
  if (valid.known !== undefined) return valid.known ? lookup(result) : invalid(result);
  return [...valid.instrs, b.branch(valid.cond, lookup, invalid, result, BOOLEAN)];
}

/** `IS_OBJECT_HELPER(value)`: whether `value` is of an object kind. */
export function dynamicIsObject(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [value] = instr.args as readonly [IrValueId];
  const { known } = holdsObject(b, instr, value);
  if (known !== undefined) return [booleanConst(known, instr.result!)];
  return b.anyKind(instr, objectKinds(b.admitted), value, instr.result!);
}

/** The key a constant `operand` names: a string, or a number's canonical string. */
function knownKeyOf(b: ObjectStaticBuilders, operand: IrValueId): string | undefined {
  const literal = constantOperandOf(b.definitions, operand);
  return literal?.kind === "const" && literal.value.kind === "f64"
    ? String(literal.value.value)
    : constantArgumentOf(b.definitions, operand);
}

/**
 * HasProperty(receiver, ToPropertyKey(operand)) of the object `receiver` into the Boolean `result`: the `in`
 * operator's and (#7979) Reflect.has's lookup; (#8039) a proxy's [[HasProperty]] where the program holds proxies.
 * `known` names the key where the legalization built `operand` itself ((#8108) InstallErrorCause's `cause`).
 */
export function hasProperty(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  operand: IrValueId,
  result: IrValueId,
  known: string | undefined = knownKeyOf(b, operand),
): IrInstr[] {
  return withProxies(
    b,
    instr,
    receiver,
    (proxies, proxy) => (r) => proxies.has(instr, proxy, operand, r),
    (object) => (r) => ordinaryHasProperty(b, instr, object, operand, known, r),
    BOOLEAN,
  )(result);
}

/** The own-key list `contract` of `object` as a realm array; (#8676) a proxy's is by its traps. */
export const ownPropertyKeys = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  contract: OwnKeyListContract,
): Arm =>
  withProxies(
    b,
    instr,
    object,
    (proxies, proxy) => proxyKeyList(b, instr, proxies, proxy, contract),
    (ordinary) => ownKeyList(b, instr, b.program, ordinary, contract),
    CARRIER,
  );

/**
 * (#8158) `proxied` where the program holds proxies (`MemberAccessBuilders.proxies`) and the once-evaluated `value` is
 * one, else `ordinary` with it as a value of its other kinds.
 */
export function withProxies(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  proxied: (proxies: ProxyArms, proxy: IrValueId) => Arm,
  ordinary: (object: IrValueId) => Arm,
  resultType: IrType,
): Arm {
  const { proxies } = b.memberAccess;
  if (proxies === undefined) return ordinary(value);
  return byProxy(b, instr, value, (proxy) => proxied(proxies, proxy), ordinary, resultType);
}

/**
 * (#8158) `proxied` with the once-evaluated `value` as a proxy, else `other` with it as a value of its other kinds:
 * the dispatch of a site that answers a proxy by its internal method.
 */
export function byProxy(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  proxied: (proxy: IrValueId) => Arm,
  other: (object: IrValueId) => Arm,
  resultType: IrType,
): Arm {
  const [proxy, object] = [b.fresh(), b.fresh()];
  b.kinds.learn(proxy, ["proxy"]);
  b.kinds.learn(
    object,
    b.kinds.kindsOf(value).filter((kind) => kind !== "proxy"),
  );
  return (r) =>
    b.answeringProxies.splitKinds(
      instr,
      value,
      (kind) => kind === "proxy",
      (s) => [carried(value, proxy), ...proxied(proxy)(s)],
      () => (s) => [carried(value, object), ...other(object)(s)],
      r,
      resultType,
    );
}

/** {@link hasProperty} of a `receiver` that is no proxy: (#8552) of an element by its index, else {@link hasByKey}. */
function ordinaryHasProperty(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  operand: IrValueId,
  known: string | undefined,
  result: IrValueId,
): IrInstr[] {
  const constant = known === undefined ? undefined : constantIndex(b, known);
  if (constant) return [...constant.instrs, hasBy(receiver, constant, result)];
  const byKey: Arm = (r) => hasByKey(b, instr, receiver, operand, known, r);
  if (known !== undefined) return byKey(result);
  const element =
    (index: IrValueId): Arm =>
    (r) => [hasBy(receiver, { index }, r)];
  return whereIndex(b.memberAccess, instr, operand, element, byKey, result, BOOLEAN);
}

function hasByKey(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  operand: IrValueId,
  known: string | undefined,
  result: IrValueId,
): IrInstr[] {
  const safeMiss =
    known !== undefined &&
    !isRealmCatalogKey(known, (family) => holdsFamily(b.program, family)) &&
    !(b.memberAccess.errors && V8_ERROR_KEYS.has(known));
  const [key, found] = [b.fresh(), b.fresh()];
  const query = [
    ...toPropertyKey(b, instr, operand, key, known),
    realmCall("js.object.has", [receiver, key], safeMiss ? result : found),
  ];
  if (safeMiss) return query;
  const refuse: Arm = (s) => {
    const unread = b.fresh();
    return [
      ...b.abort(instr, "property presence can depend on unpopulated realm properties", unread),
      { kind: "unary", op: "ref.is_null", rand: unread, result: s, resultType: BOOLEAN },
    ];
  };
  const absent: Arm = (s) => [booleanConst(false, s)];
  // A miss is certain unless a member the realm left out would answer the key, as for a read of it.
  const named: Arm = (s) => unlessUnpinned(b.memberAccess, receiver, key, "read", absent, refuse, s, BOOLEAN);
  const miss: Arm = (s) => {
    if (known !== undefined || !b.admitted.includes("symbol")) return named(s);
    // ToPropertyKey has run exactly once. A symbol miss can still hide a well-known protocol property.
    const string = b.fresh();
    const symbol: Arm = (r) =>
      accessSymbolKey(
        b.memberAccess,
        { instr, recv: receiver, key, mode: { kind: "read", receiver } },
        undefined,
        r,
        BOOLEAN,
        absent,
        (_reason, t) => refuse(t),
      );
    return [b.intrinsic(instr, "js.value.is_string", [key], string), b.branch(string, named, symbol, s, BOOLEAN)];
  };
  return [...query, b.branch(found, (s) => [booleanConst(true, s)], miss, result, BOOLEAN)];
}

/**
 * The legalized `Object.<name>(…args)` into the call's result: the static's algorithm, without a read of the static
 * ((#7580) the kernel lets no program change one: `NativeRealmIntrinsic.fixed`).
 */
export const dynamicObjectStatic = (b: ObjectStaticBuilders, instr: Call, name: NativeObjectStatic): IrInstr[] =>
  objectStatic(b, instr, name, instr.args, instr.result!);

/**
 * (#7580) Whether `callee` is the realm's `Object.<name>`, answering its algorithm over `args` (`this` is not
 * read), each argument the call lacks `undefined`: the identity row of a call through a value.
 */
export function objectStaticTest(
  b: ObjectStaticBuilders,
  { instr, callee, args, argumentVector }: BuiltinCall,
  name: NativeObjectStatic,
): BuiltinMethodTest {
  return identityTest(b, instr, objectStaticId(name), callee, (r) => {
    const padded = paddedArguments(b, instr, args, nativeObjectStatic(name)!.length);
    return [...padded.instrs, ...objectStatic(b, instr, name, padded.values, r, argumentVector)];
  });
}

/** Whether `Object.<name>` reads every argument of its call: `assign`'s sources. Any other reads its `length` first. */
export const readsEveryArgument = (name: NativeObjectStatic): boolean => name === "assign";

/** `args` padded with `undefined` to `length` (the arguments a built-in's call lacks): their definitions and the list. */
export function paddedArguments(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  args: readonly IrValueId[],
  length: number,
): { readonly instrs: IrInstr[]; readonly values: readonly IrValueId[] } {
  const missing = Array.from({ length: Math.max(0, length - args.length) }, () => b.fresh());
  missing.forEach((value) => b.kinds.learn(value, ["undefined"]));
  return {
    instrs: missing.map((value) => b.intrinsic(instr, "js.value.undefined", [], value)),
    values: [...args, ...missing],
  };
}

/** (#8158) The `Object` statics that answer a proxy as their first argument ({@link proxyStatic}). */
const PROXY_ANSWERS = [
  "getPrototypeOf",
  "isExtensible",
  "preventExtensions",
  "getOwnPropertyDescriptor",
  "defineProperty",
  "setPrototypeOf",
  "getOwnPropertyDescriptors",
  "getOwnPropertyNames",
  "getOwnPropertySymbols",
  "keys",
  "freeze",
  "seal",
] as const satisfies readonly NativeObjectStatic[];
type ProxyAnswer = (typeof PROXY_ANSWERS)[number];
const answersProxy = (name: NativeObjectStatic): name is ProxyAnswer =>
  (PROXY_ANSWERS as readonly NativeObjectStatic[]).includes(name);

/**
 * The algorithm of `Object.<name>(…args)` into `result`. `args` is as long as the static's `length`; for a static that
 * {@link readsEveryArgument} it holds every argument, or `argumentVector` does in a call through a value. (#8158) A
 * static of {@link PROXY_ANSWERS} runs the internal methods, and so the traps, of a proxy.
 */
export function objectStatic(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: NativeObjectStatic,
  args: readonly IrValueId[],
  result: IrValueId,
  argumentVector?: IrValueId,
): IrInstr[] {
  if (name === "assign") return objectAssign(b, { args, argumentVector }, instr, result);
  if (name === "entries" || name === "values") return objectPropertyList(b, instr, name, args[0]!, result);
  if (!answersProxy(name)) return ordinaryObjectStatic(b, instr, name, args, result);
  const [first, ...operands] = args as [IrValueId, ...IrValueId[]];
  return withProxies(
    b,
    instr,
    first,
    (proxies, proxy) => proxyStatic(b, instr, name, proxy, operands, proxies),
    (object) => (r) => ordinaryObjectStatic(b, instr, name, [object, ...operands], r),
    CARRIER,
  )(result);
}

/** (#8158) `Object.<name>(proxy, …operands)`: the proxy's internal methods, their answer the static's. */
function proxyStatic(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: ProxyAnswer,
  proxy: IrValueId,
  operands: readonly IrValueId[],
  proxies: ProxyArms,
): Arm {
  // §20.1.2.18 step 3 and SetIntegrityLevel step 2: a `false` answer is the TypeError. Then `proxy`.
  const prevented = orThrow(b, instr, falsish("preventExtensions"), proxy, (s) =>
    proxies.internal(instr, "preventExtensions", proxy, [], s),
  );
  switch (name) {
    case "getPrototypeOf":
      return (r) => proxies.internal(instr, name, proxy, [], r);
    case "isExtensible":
      return (r) => boxedBoolean(b, instr, (s) => proxies.internal(instr, name, proxy, [], s), r);
    case "preventExtensions":
      return prevented;
    case "freeze":
    case "seal":
      return (r) => [...prevented(r), ...proxyIntegrity(b, instr, proxies, proxy, name === "freeze")];
    case "getOwnPropertyDescriptor":
      return (r) => {
        // The arguments are padded to the static's `length`, 2.
        const [operand] = operands as readonly [IrValueId];
        const key = b.fresh();
        return [...toPropertyKey(b, instr, operand, key), ...proxies.internal(instr, name, proxy, [key], r)];
      };
    case "defineProperty": {
      // §20.1.2.4: ToPropertyKey, then the proxy's [[DefineOwnProperty]], a `false` answer DefinePropertyOrThrow's
      // TypeError. The arguments are padded to the static's `length`, 3.
      const [operand, attributes] = operands as readonly [IrValueId, IrValueId];
      const key = b.fresh();
      const define = defineOnProxy(b, instr, proxies, proxy, key, attributes);
      return (r) => [...toPropertyKey(b, instr, operand, key), ...define(r)];
    }
    case "setPrototypeOf": {
      const [proto] = operands as readonly [IrValueId];
      const set = orThrow(b, instr, falsish(name), proxy, (s) => proxies.internal(instr, name, proxy, [proto], s));
      return withPrototype(b, instr, proto, set);
    }
    case "getOwnPropertyDescriptors": {
      const list = proxyKeyList(b, instr, proxies, proxy, "js.object.own-keys");
      return (r) => ownPropertyDescriptors(b, instr, list, proxyDescriptor(b, instr, proxies, proxy), r);
    }
    case "getOwnPropertyNames":
    case "getOwnPropertySymbols":
    case "keys":
      return proxyKeyList(b, instr, proxies, proxy, ownKeyListOf("Object", name)!);
  }
}

/** The TypeError message of a proxy whose `trap` answers false. */
const falsish = (trap: ObjectTrap): string => `'${trap}' on proxy: trap returned falsish`;

/** DefinePropertyOrThrow(`proxy`, `key`, ToPropertyDescriptor(`attributes`)) (§7.3.8), then `proxy`. */
export const defineOnProxy = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  proxies: ProxyArms,
  proxy: IrValueId,
  key: IrValueId,
  attributes: IrValueId,
): Arm =>
  orThrow(b, instr, falsish("defineProperty"), proxy, (r) =>
    proxies.internal(instr, "defineProperty", proxy, [key, attributes, "throw"], r),
  );

/**
 * (#8690) CreateDataPropertyOrThrow(`object`, `index`, `value`) (§7.3.7) of an element: a proxy's [[DefineOwnProperty]] of
 * the index's text, else {@link createIndex}, the same step of an object known to be no proxy.
 */
export function createIndexOrThrow(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  index: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const proxied =
    (proxies: ProxyArms, proxy: IrValueId): Arm =>
    (r) => {
      const [key, set, attributes] = [b.fresh(), b.fresh(), b.fresh()];
      const flags = ["writable", "enumerable", "configurable"].map((name) => [name, set] as const);
      return [
        ...indexKey(b, index, key),
        ...boxedBoolean(b, instr, (s) => [booleanConst(true, s)], set),
        ...dataObject(b, [["value", value], ...flags], attributes, "js.object.create-null"),
        ...defineOnProxy(b, instr, proxies, proxy, key, attributes)(r),
      ];
    };
  const ordinary =
    (target: IrValueId): Arm =>
    (r) => [createIndex(target, index, value), carried(target, r)];
  return withProxies(b, instr, object, proxied, ordinary, CARRIER)(b.fresh());
}

/** The Boolean `done` of an internal method of `object`, then `object`, or the TypeError `message` where it is false. */
export const orThrow =
  (b: ObjectStaticBuilders, instr: IrInstr, message: string, object: IrValueId, done: Arm): Arm =>
  (result) => {
    const answer = b.fresh();
    return [
      ...done(answer),
      b.branch(
        answer,
        (s) => [carried(object, s)],
        (s) => typeErrorAnswer(b, instr, message, s),
        result,
        CARRIER,
      ),
    ];
  };

/**
 * (#7561) `then`, but the run-time abort for a key the realm lacks on `object` (`unlessUnheldOwnKey`), or for a
 * String object's virtual index (`unlessStringObject`): a define reads stored entries alone.
 */
function unlessUnheldKey(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  property: OwnPropertyKey | undefined,
  then: Arm,
): Arm {
  const supported = unlessStringObject(b, instr, b.program, object, property, then);
  return unlessUnheldOwnKey(b, instr, b.program, object, property, supported);
}

/**
 * DefinePropertyOrThrow(object, key, ToPropertyDescriptor(attributes)) on an object that is no proxy (the realm's
 * define throws the TypeError where it fails), then `then`. `operand` is the value the key was converted from.
 * (#8166) Attributes that are a proxy are the run-time abort: the realm's ToPropertyDescriptor reads an ordinary
 * object's fields.
 */
export const definePropertyOrThrow = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  key: IrValueId,
  attributes: IrValueId,
  then: Arm,
  operand: IrValueId = key,
): Arm => {
  const property = { key, known: constantArgumentOf(b.definitions, operand) };
  const realmDefine: Arm = (r) => [realmCall("js.object.descriptor-define", [object, key, attributes]), ...then(r)];
  const defineElement: Arm = (r) => {
    const defined = b.fresh();
    const refused: Arm = (s) => typeErrorAnswer(b, instr, "Cannot redefine an element of a typed array", s);
    return [...defineTypedArrayElement(object, key, attributes)(defined), b.branch(defined, then, refused, r, CARRIER)];
  };
  const define = whereTypedArrayElement(b, object, property, () => defineElement, realmDefine, CARRIER);
  const proxy: Arm = (r) => b.abort(instr, "ToPropertyDescriptor of a Proxy", r);
  const described = b.kinds.kindsOf(attributes).includes("proxy")
    ? byProxy(
        b,
        instr,
        attributes,
        () => proxy,
        () => define,
        CARRIER,
      )
    : define;
  return unlessUnheldKey(b, instr, object, property, described);
};

/** Whether `key` is the string "length", into `result`. */
function isLengthKey(b: ObjectStaticBuilders, key: IrValueId, result: IrValueId): IrInstr[] {
  const length = namedKey(b, "length");
  return [...length.instrs, realmCall("js.object.same-value", [key, length.key], result)];
}

/** An array defines a key that is not `length` while its `length` is writable (§10.4.2.1). */
const arrayTakesKey =
  (b: ObjectStaticBuilders, instr: IrInstr, array: IrValueId, key: IrValueId): Arm =>
  (result) => {
    const [length, isLength, own] = [namedKey(b, "length"), b.fresh(), b.fresh()];
    const writable: Arm = (r) => [
      ...length.instrs,
      realmCall("js.object.own-descriptor", [array, length.key], own),
      ...descriptorFlag(b, instr, own, "writable", r),
    ];
    return [
      ...isLengthKey(b, key, isLength),
      b.branch(isLength, (r) => [booleanConst(false, r)], writable, result, BOOLEAN),
    ];
  };

/**
 * [[DefineOwnProperty]](key, ToPropertyDescriptor(attributes)) of an object that is no proxy, its Boolean boxed. The
 * realm's define throws where the operation fails. (#8902) A new property of an object that is not extensible is `false`
 * once ToPropertyDescriptor ran, a TypedArray's element has its own steps; where else the define could answer `false`
 * (an own property that is not configurable, a read-only array `length`'s array) it is the run-time abort, but for
 * (#8559) an array's `length` itself, whose define answers. `operand` is the value the key was converted from.
 */
export const ordinaryDefine = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  key: IrValueId,
  attributes: IrValueId,
  operand: IrValueId = key,
): Arm => {
  const boxed =
    (done: Arm): Arm =>
    (r) =>
      boxedBoolean(b, instr, done, r);
  const property = { key, known: constantArgumentOf(b.definitions, operand) };
  const define: Arm = (r) => {
    const [extensible, fixed, descriptor, absent, refused] = Array.from({ length: 5 }, b.fresh);
    const refuse = boxed((s) => {
      const fields = b.fresh();
      return [
        realmCall("js.object.create-null", [], fields),
        realmCall("js.object.descriptor-fields", [fields, attributes]),
        booleanConst(false, s),
      ];
    });
    return [
      realmCall("js.object.is-extensible", [object], extensible),
      { kind: "unary", op: "i32.eqz", rand: extensible, result: fixed, resultType: BOOLEAN },
      realmCall("js.object.own-descriptor", [object, key], descriptor),
      ...b.kindTest(instr, "undefined", descriptor, absent),
      { kind: "binary", op: "i32.and", lhs: absent, rhs: fixed, result: refused, resultType: BOOLEAN },
      b.branch(
        refused,
        refuse,
        definePossible(b, instr, [object, key, attributes], { descriptor, absent }),
        r,
        CARRIER,
      ),
    ];
  };
  const element = boxed(defineTypedArrayElement(object, key, attributes));
  const defined = whereTypedArrayElement(b, object, property, () => element, define, CARRIER);
  return unlessUnheldOwnKey(b, instr, b.program, object, property, defined);
};

/**
 * The define of {@link ordinaryDefine} where the object's own property `key`, whose descriptor object is `descriptor`,
 * exists or may be added: the realm's, but for the array and the property it could refuse.
 */
const definePossible =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    [object, key, attributes]: readonly [IrValueId, IrValueId, IrValueId],
    { descriptor, absent }: { readonly descriptor: IrValueId; readonly absent: IrValueId },
  ): Arm =>
  (r) => {
    const [array, accepts, open, certain, isLength] = Array.from({ length: 5 }, b.fresh);
    const isArray = (kind: CarrierKind, s: IrValueId) => arrayBrandOfKind(b, object, kind)(s);
    const unsupported: Arm = (s) =>
      b.abort(instr, "Reflect.defineProperty where [[DefineOwnProperty]] may answer false", s);
    const define: Arm = (s) => [
      realmCall("js.object.descriptor-define", [object, key, attributes]),
      ...boxedBoolean(b, instr, (t) => [booleanConst(true, t)], s),
    ];
    const defineLength: Arm = (s) =>
      boxedBoolean(b, instr, (t) => [realmCall("js.object.reflect-array-length", [object, key, attributes], t)], s);
    const ofArray: Arm = (s) => [
      ...isLengthKey(b, key, isLength),
      b.branch(isLength, defineLength, unsupported, s, CARRIER),
    ];
    return [
      ...b.kindChain(instr, object, array, isArray, b.kinds.kindsOf(object), BOOLEAN),
      b.branch(array, arrayTakesKey(b, instr, object, key), (s) => [booleanConst(true, s)], accepts, BOOLEAN),
      b.branch(
        absent,
        (s) => [booleanConst(true, s)],
        (s) => descriptorFlag(b, instr, descriptor, "configurable", s),
        open,
        BOOLEAN,
      ),
      { kind: "binary", op: "i32.and", lhs: accepts, rhs: open, result: certain, resultType: BOOLEAN },
      b.branch(certain, define, (s) => [b.branch(array, ofArray, unsupported, s, CARRIER)], r, CARRIER),
    ];
  };

/** ToPropertyDescriptor's TypeError message for a value that is no object. */
const TO_PROPERTY_DESCRIPTOR = "Property description must be an object";

/**
 * (#8166) ToPropertyDescriptor's check of `attributes` before `then`: the TypeError where it is no object (the kind
 * chain's abort where it is a proxy).
 */
export const describedBy =
  (b: ObjectStaticBuilders, instr: IrInstr, attributes: IrValueId, then: Arm): Arm =>
  (result) =>
    b.splitKinds(
      instr,
      attributes,
      (kind) => IS_OBJECT[kind],
      then,
      () => (r) => typeErrorAnswer(b, instr, TO_PROPERTY_DESCRIPTOR, r),
      result,
      CARRIER,
    );

/** {@link objectStatic} of a first argument that is no proxy. */
function ordinaryObjectStatic(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: Exclude<NativeObjectStatic, "assign" | "entries" | "values">,
  args: readonly IrValueId[],
  result: IrValueId,
): IrInstr[] {
  const [first, second, third] = args as [IrValueId, IrValueId, IrValueId | undefined];
  const undefinedValue = (r: IrValueId) => b.intrinsic(instr, "js.value.undefined", [], r);
  /** The kernel uses one operation for objects and functions; emit that arm once. */
  const byKind = (value: IrValueId, object: Arm, other: (kind: CarrierKind, r: IrValueId) => IrInstr[], r: IrValueId) =>
    b.splitKinds(
      instr,
      value,
      served,
      object,
      (others) => (s) => b.kindChain(instr, value, s, other, others, CARRIER),
      r,
      CARRIER,
    );
  /** ToPropertyKey of `value`, then `then` with the key's carrier. */
  const withKey = (value: IrValueId, then: (key: IrValueId) => IrInstr[]): IrInstr[] => {
    const key = b.fresh();
    return [...toPropertyKey(b, instr, value, key), ...then(key)];
  };
  /**
   * (#8399) {@link byKind} after ToObject (§7.1.18) of a string: `object` over its String object, whose indices and
   * `length` the kernel's own-property operations serve, where the program may hold one or `value` is always a string
   * (a literal); the run-time abort otherwise: a String object reserved for every value that may be a string would cost
   * every program that calls `Object.keys(x)`. The object never leaves the operation, so no program obtains
   * String.prototype through it. A number or a Boolean stays with `other`: its wrapper owns nothing.
   */
  const byConverted = (
    value: IrValueId,
    object: (object: IrValueId) => Arm,
    other: (kind: CarrierKind, r: IrValueId) => IrInstr[],
    r: IrValueId,
  ) => {
    const string = (s: IrValueId): IrInstr[] => {
      const wrapper = b.fresh();
      const converted =
        b.kinds.kindsOf(value).length === 1
          ? toObjectOf(b, value, "string", wrapper)?.instrs
          : heldObjectOf(b, b.program.objects, value, "string", wrapper);
      return converted
        ? [...converted, ...object(wrapper)(s)]
        : b.abort(instr, `Object.${name} of a string: needs an unheld String object`, s);
    };
    return byKind(value, object(value), (kind, s) => (kind === "string" ? string(s) : other(kind, s)), r);
  };
  /**
   * ObjectDefineProperties(object, properties) after ToObject(properties), answering `object`. A number or a Boolean
   * becomes a wrapper without own properties. (#8399) A string or a String object with characters is a TypeError before
   * any define: its first own key is the enumerable index 0, whose value is a string and no descriptor; the empty
   * string's object owns no enumerable property. `undefinedMap`: what an `undefined` map is: `Object.defineProperties`
   * throws ToObject's TypeError, `Object.create` takes it as no properties at all.
   */
  const defineAll = (object: IrValueId, properties: IrValueId, r: IrValueId, undefinedMap: "TypeError" | "none") => {
    const unchanged: Arm = (s) => [carried(object, s)];
    const indexed: Arm = (s) => typeErrorAnswer(b, instr, TO_PROPERTY_DESCRIPTOR, s);
    const define: Arm = (s) => [realmCall("js.object.descriptors-define", [object, properties]), ...unchanged(s)];
    const described = unlessStringObject(b, instr, b.program, properties, undefined, define, indexed);
    return byKind(
      properties,
      unlessUnheldOwnKey(b, instr, b.program, properties, undefined, described),
      (kind, s) => {
        if (kind === "string") {
          const characters = b.fresh();
          return [
            b.intrinsic(instr, "js.value.to_boolean", [properties], characters),
            b.branch(characters, indexed, unchanged, s, CARRIER),
          ];
        }
        return nullish(kind) && !(undefinedMap === "none" && kind === "undefined")
          ? typeErrorAnswer(b, instr, TO_OBJECT, s)
          : unchanged(s);
      },
      r,
    );
  };
  const onObject = (object: Arm) =>
    byKind(first, object, (_kind, r) => typeErrorAnswer(b, instr, `Object.${name} called on non-object`, r), result);
  switch (name) {
    case "defineProperty":
      return onObject((r) =>
        withKey(second, (key) =>
          definePropertyOrThrow(b, instr, first, key, third!, (s) => [carried(first, s)], second)(r),
        ),
      );
    case "defineProperties":
      return onObject(unlessUnheldKey(b, instr, first, undefined, (r) => defineAll(first, second, r, "TypeError")));
    case "fromEntries":
      return objectFromEntries(b, instr, first)(result);
    case "getOwnPropertyDescriptor":
      return byConverted(
        first,
        (object) => (r) =>
          withKey(second, (key) =>
            unlessUnheldOwnKey(
              b,
              instr,
              b.program,
              object,
              { key, known: constantArgumentOf(b.definitions, second) },
              (s) => [realmCall("js.object.own-descriptor", [object, key], s)],
            )(r),
          ),
        (kind, r) =>
          nullish(kind) ? typeErrorAnswer(b, instr, TO_OBJECT, r) : withKey(second, () => [undefinedValue(r)]),
        result,
      );
    case "getOwnPropertyNames":
    case "getOwnPropertySymbols":
    case "keys":
      return byConverted(
        first,
        (object) => ownKeyList(b, instr, b.program, object, ownKeyListOf("Object", name)!),
        (kind, r) => {
          if (nullish(kind)) return typeErrorAnswer(b, instr, TO_OBJECT, r);
          const length = b.fresh();
          return [numberConst(0, length), realmCall("js.object.create-array", [length], r)];
        },
        result,
      );
    case "setPrototypeOf":
      return objectSetPrototype(b, instr, first, second, result);
    case "getOwnPropertyDescriptors":
      return byConverted(
        first,
        (object) => (r) => {
          const list = ownKeyList(b, instr, b.program, object, "js.object.own-keys");
          return ownPropertyDescriptors(b, instr, list, ordinaryDescriptor(b, object), r);
        },
        (kind, r) =>
          nullish(kind) ? typeErrorAnswer(b, instr, TO_OBJECT, r) : [realmCall("js.object.create-default", [], r)],
        result,
      );
    case "groupBy":
      return objectGroupBy(b, instr, [first, second!])(result);
    case "getPrototypeOf":
      // §20.1.2.12: ToObject(O).[[GetPrototypeOf]](); a primitive's wrapper links to the realm's wrapper prototype.
      return byKind(
        first,
        (r) => [realmCall("js.object.get-prototype-of", [first], r)],
        (kind, r) => {
          if (nullish(kind)) return typeErrorAnswer(b, instr, TO_OBJECT, r);
          const prototype = heldPrototype(b.program, kind);
          return prototype
            ? b.realmIntrinsic(prototype, r)
            : b.abort(instr, `Object.getPrototypeOf of ${article(kind)}: the realm lacks its wrapper prototype`, r);
        },
        result,
      );
    case "hasOwn":
      // §20.1.2.13: ToObject(O) throws for `undefined` and `null` before ToPropertyKey(P) converts the key.
      return b.splitKinds(
        instr,
        first,
        nullish,
        (r) => typeErrorAnswer(b, instr, TO_OBJECT, r),
        (kinds) => (r) =>
          withKey(second, (key) => {
            const known = constantArgumentOf(b.definitions, second);
            const query = { object: first, key, known, enumerable: false };
            return b.kindChain(instr, first, r, ownPropertyOfKind(b, instr, b.program, query), kinds, CARRIER);
          }),
        result,
        CARRIER,
      );
    case "is":
      // §20.1.2.14: SameValue(O1, O2), which converts neither operand.
      return boxedBoolean(b, instr, (r) => [realmCall("js.object.same-value", [first, second], r)], result);
    case "freeze":
    case "seal":
    case "preventExtensions": {
      // PreventExtensions and SetIntegrityLevel of an ordinary object always succeed; the call answers `first`. (#8692)
      // PreventExtensions of a view on a resizable buffer does not, which is the TypeError (§20.1.2.18 step 3).
      // ES2015+: a primitive argument is returned as is, never a TypeError.
      const prevents = name === "preventExtensions";
      const set: Arm = prevents
        ? preventExtensionsOf(b, first)
        : (r) => b.selectorCall("js.object.set-integrity", [first], Number(name === "freeze"), r);
      return byKind(
        first,
        prevents && b.program.objects.resizableBuffers
          ? orThrow(b, instr, "Cannot prevent extensions of a view on a resizable buffer", first, set)
          : (r) => [...set(b.fresh()), carried(first, r)],
        (_kind, r) => [carried(first, r)],
        result,
      );
    }
    case "isExtensible":
    case "isFrozen":
    case "isSealed": {
      const extensible = name === "isExtensible";
      const test = (r: IrValueId) =>
        extensible
          ? [realmCall("js.object.is-extensible", [first], r)]
          : b.selectorCall("js.object.test-integrity", [first], Number(name === "isFrozen"), r);
      return boxedBoolean(
        b,
        instr,
        (predicate) =>
          b.kindChain(
            instr,
            first,
            predicate,
            (kind, r) => (served(kind) ? test(r) : [booleanConst(!extensible, r)]),
            b.kinds.kindsOf(first),
            BOOLEAN,
          ),
        result,
      );
    }
    case "create":
      // The prototype must be an object or null: an ordinary object links (a function is no ordinary object, which the
      // realm's creation takes: the abort), `null` ends the chain, (#8596) a proxy links by the proxy carrier.
      return b.answeringProxies.kindChain(
        instr,
        first,
        result,
        (kind, r) => {
          const object = b.fresh();
          const create =
            MEMBER_ACCESS_ARM[kind] === "object"
              ? realmCall("js.object.create-with-prototype", [first], object)
              : kind === "null"
                ? realmCall("js.object.create-null", [], object)
                : undefined;
          if (create) return [create, ...defineAll(object, second, r, "none")];
          if (kind === "proxy") {
            const [target, handler] = [b.fresh(), b.fresh()];
            return [
              realmCall("js.object.create-null", [], object),
              ...defineAll(object, second, target, "none"),
              realmCall("js.object.create-null", [], handler),
              realmCall("js.object.create-linked", [target, handler, first], r),
            ];
          }
          return served(kind)
            ? b.abort(instr, `Object.create with ${article(kind)} prototype`, r)
            : typeErrorAnswer(b, instr, NOT_A_PROTOTYPE, r);
        },
        b.kinds.kindsOf(first),
        CARRIER,
      );
  }
}

/** §9.1.1.2.1 HasBinding for a with environment. Only a present name consults @@unscopables. */
export function dynamicWithBinding(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [receiver, key] = instr.args as readonly [IrValueId, IrValueId];
  const result = instr.result!;
  if (!b.admitted.includes("symbol") && !b.memberAccess.proxies) return hasProperty(b, instr, receiver, key, result);
  const [found, symbol, mask, blocked, truth] = Array.from({ length: 5 }, b.fresh);
  b.kinds.learn(symbol, ["symbol"]);
  const get = (recv: IrValueId, property: IrValueId, r: IrValueId) =>
    computedMemberAccess(b.memberAccess, { instr, recv, key: property, mode: { kind: "read", receiver: recv } }, r);
  const visible = (r: IrValueId): IrInstr[] => [
    ...wellKnownSymbol(b, "unscopables", symbol),
    ...get(receiver, symbol, mask),
    ...b.answeringProxies.splitKinds(
      instr,
      mask,
      (kind) => IS_OBJECT[kind],
      (s) => [
        ...get(mask, key, blocked),
        b.intrinsic(instr, "js.value.to_boolean", [blocked], truth),
        { kind: "unary", op: "i32.eqz", rand: truth, result: s, resultType: BOOLEAN },
      ],
      () => (s) => [booleanConst(true, s)],
      r,
      BOOLEAN,
    ),
  ];
  return [
    ...hasProperty(b, instr, receiver, key, found),
    b.branch(found, visible, (r) => [booleanConst(false, r)], result, BOOLEAN),
  ];
}
