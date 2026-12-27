// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O1) The dynamic-value legalization of the recognised `Object` statics (`src/ir/realm/realm-static-call.ts`): the
 * front end emits one helper call per static over its arguments as carriers, already evaluated in source order and
 * padded with `undefined` to the catalog's length; this module writes the specification's steps that precede the
 * realm's descriptor bodies (`object-static-bodies.ts`): each argument's kind test (a TypeError for a primitive) and
 * ToPropertyKey (the program's own ToString, which can call a key's `toString`), in the specification's order.
 * (#7580) The same algorithm answers a call through the realm's static as a value (`objectStaticTest`).
 */
import { REALM_BRAND } from "../../shared/contracts/realm-brands.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import type { FunctionOperationBuilders } from "./dynamic-function-operations.js";
import type { IrInstr, IrSlotDef, IrValueId } from "../core/nodes.js";
import type { IterationSlots } from "./dynamic-iterator-record.js";
import { numberConst } from "./dynamic-value-types.js";
import { heldObjectOf, toObjectOf } from "./dynamic-object-constructors.js";
import type { NativeObjectStatic } from "../../runtime/contracts/native-realm-catalog.js";
import {
  dataPropertyAttributes,
  defineOnProxy,
  definePropertyOrThrow,
  falsish,
  orThrow,
} from "./dynamic-define-property.js";
import { defineProperties } from "./dynamic-define-properties.js";
import { ordinaryDescriptor, ownPropertyDescriptors } from "./own-key-loop.js";
import { byLinkHolder, withProxies } from "./proxy-dispatch.js";
import { proxyHasIntegrity, proxyIntegrity } from "./proxy-integrity.js";
import { proxyDescriptor, proxyKeyList, proxyOwnsProperty } from "./proxy-key-lists.js";
import { mayBeProxy } from "./proxy-target-checks.js";
import { sharedCall } from "./shared-function-family.js";
import { CREATE_INDEX_HELPER } from "./to-primitive-variants.js";
import { ownKeyListOf, type OwnKeyListContract } from "../runtime/contracts/manifest.js";
import { NOT_A_PROTOTYPE, objectSetPrototype, withPrototype } from "./dynamic-set-prototype.js";
import { V8_ERROR_KEYS, isRealmCatalogKey, nativeObjectStatic, objectStaticId } from "./builtin-prototype-keys.js";
import {
  TO_OBJECT,
  hasBrand,
  namedKey,
  realmCall,
  typeErrorAnswer,
  typeErrorThen,
  type RealmConstructionBuilders,
} from "./dynamic-realm-calls.js";
import { objectAssign, objectPropertyList } from "./dynamic-copy-properties.js";
import { objectFromEntries, objectGroupBy } from "./dynamic-iterated-objects.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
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
import { bindsFunctions, identityTest, type BuiltinMethodTest } from "./dynamic-builtin-methods.js";
import { constantIndex, createIndex, hasBy, indexKey, whereIndex } from "./dynamic-index-operations.js";
import { unnamedAccessError } from "./dynamic-property-errors.js";
import { heldPrototype, whereProxyAbove } from "./dynamic-member-reads.js";
import { preventExtensionsOrThrow } from "./dynamic-typed-array-resize.js";
import { linkedObject, linksByProxy } from "./prototype-chain-links.js";
import {
  byKernelObject,
  ownKeyList,
  ownPropertyOfKind,
  unlessStringObject,
  unlessUnheldOwnKey,
  type OwnPropertyKey,
} from "./own-property-guards.js";
import {
  computedMemberAccess,
  constantArgumentOf,
  constantOperandOf,
  accessSymbolKey,
  type MemberAccessBuilders,
  type ProxyArms,
} from "./dynamic-member-access.js";
import { whereTypedArrayElement } from "./typed-array-element-keys.js";
import { unlessUnpinned } from "./unmodelled-keys.js";
import {
  IS_OBJECT,
  isOrdinaryObject,
  MEMBER_ACCESS_ARM,
  article,
  holdsFamily,
  isKernelObject,
  isSymbolKind,
  isUncoercible,
  propertyKeyKinds,
  objectKinds,
  sharesConverting,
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
  /** ToPropertyKey, a carrier: a Symbol, or a string. */
  readonly propertyKeyOf: Conversion;
  readonly primitivesOf: RealmConstructionBuilders["primitivesOf"];
  readonly toNumber: Conversion;
  /** (#8297) ToPrimitive under a hint (`conversionBuilders`' `primitiveOf`): its steps and the primitive carrier. */
  readonly primitiveOf: ReturnType<typeof conversionBuilders>["primitiveOf"];
  /** (#8903) OrdinaryToPrimitive of an object under a variant: {@link primitiveOf} without its @@toPrimitive. */
  readonly ordinaryPrimitive: ReturnType<typeof conversionBuilders>["ordinaryPrimitive"];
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

/** `value` as a carrier into `key`: itself where its kind is `kept`, elsewhere its property key. */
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
    (others) => (r) => b.propertyKeyOf(instr, value, r, others),
    key,
    CARRIER,
  );
}

/**
 * ToPropertyKey (§7.1.19) of `value`, or of the constant `known`, as a carrier into `key`: (#7934) a Symbol is its own
 * key, any other value its ToString or the Symbol it converts to. Literal strings stay visible to the realm's
 * own-property requirement analysis.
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

/** Whether the property key `key` is one of `names`, which are property keys too. */
export const isOneOfKeys = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  key: IrValueId,
  names: readonly IrValueId[],
): Arm =>
  names.reduce<Arm>(
    (rest, name) => (r) => {
      const same = b.fresh();
      return [
        b.intrinsic(instr, "js.value.strict_eq", [key, name], same),
        b.branch(same, (s) => [booleanConst(true, s)], rest, r, BOOLEAN),
      ];
    },
    (r) => [booleanConst(false, r)],
  );

/**
 * `PROPERTY_KEY_HELPER(value)`: (#8159) {@link toPropertyKey} of `value` into the call's result, which holds a string
 * or a Symbol.
 */
export function dynamicPropertyKey(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const result = instr.result!;
  b.kinds.learn(result, propertyKeyKinds(b.admitted));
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
  const converted = primitives.length < held.length ? propertyKeyKinds(b.admitted) : [];
  b.kinds.learn(key, [...new Set([...primitives, ...converted])]);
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
      b.kinds.kindsOf(base).filter(isUncoercible),
      CARRIER,
    );
  return b.answeringProxies.splitKinds(
    instr,
    base,
    isUncoercible,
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
  const key = b.fresh();
  const converted = toPropertyKey(b, instr, operand, key, known);
  const has = (r: IrValueId) => realmCall("js.object.has", [receiver, key], r);
  const answered = (byRealm: Arm) => [
    ...converted,
    ...hasAboveTypedArray(b, instr, receiver, { key, known }, byRealm)(result),
  ];
  if (safeMiss) return answered((r) => [has(r)]);
  const refuse: Arm = (s) => {
    const unread = b.fresh();
    return [
      ...b.abort(instr, "property presence can depend on unpopulated realm properties", unread),
      { kind: "unary", op: "ref.is_null", rand: unread, result: s, resultType: BOOLEAN },
    ];
  };
  const present: Arm = (s) => [booleanConst(true, s)];
  const absent: Arm = (s) => [booleanConst(false, s)];
  // A member that the realm left out answers the key too, where a read would find it. Of the Error constructor's own
  // keys the realm does not know whether a bound function inherits them (`unheldKeysOf`).
  const unlessOfError: Arm = (s) => {
    const names = [...V8_ERROR_KEYS].map((name) => namedKey(b, name));
    const ofError = b.fresh();
    return [
      ...names.flatMap(({ instrs }) => instrs),
      ...isOneOfKeys(
        b,
        instr,
        key,
        names.map((name) => name.key),
      )(ofError),
      b.branch(ofError, refuse, present, s, BOOLEAN),
    ];
  };
  const mayBeOfError =
    b.memberAccess.errors && bindsFunctions(b.program) && (known === undefined || V8_ERROR_KEYS.has(known));
  const unheld = mayBeOfError ? unlessOfError : present;
  const named: Arm = (s) => unlessUnpinned(b.memberAccess, receiver, key, "read", absent, unheld, s, BOOLEAN);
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
  return answered((r) => {
    const found = b.fresh();
    return [has(found), b.branch(found, present, miss, r, BOOLEAN)];
  });
}

/**
 * (#9757) `ordinary`, but where `object` is a TypedArray that a program gave a proxy for its prototype: the proxy answers a
 * key that `object` lacks and that names no element (§10.4.5.2).
 */
function hasAboveTypedArray(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  name: OwnPropertyKey,
  ordinary: Arm,
): Arm {
  const { proxies, objects } = b.memberAccess;
  if (proxies === undefined || !objects.setsPrototypeOf || !holdsFamily(b.program, "typedArray")) return ordinary;
  const absent: Arm = (r) => [booleanConst(false, r)];
  const proxied = (proxy: IrValueId): Arm =>
    whereTypedArrayElement(
      b,
      object,
      name,
      () => absent,
      (r) => proxies.has(instr, proxy, name.key, r),
      BOOLEAN,
    );
  // A function or a proxy, which `in` also takes, has no brand.
  const branded: Arm = (r) => hasBrand(b, object, REALM_BRAND.typedArray, r);
  const isTypedArray: Arm = (r) => b.splitKinds(instr, object, isOrdinaryObject, branded, () => absent, r, BOOLEAN);
  return whereProxyAbove(b.memberAccess, instr, object, name.key, proxied, ordinary, BOOLEAN, isTypedArray);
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
  "defineProperties",
  "setPrototypeOf",
  "getOwnPropertyDescriptors",
  "getOwnPropertyNames",
  "getOwnPropertySymbols",
  "keys",
  "hasOwn",
  "freeze",
  "seal",
  "isFrozen",
  "isSealed",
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
  const dispatch = name === "setPrototypeOf" ? byLinkHolder : withProxies;
  return dispatch(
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
    case "isFrozen":
    case "isSealed":
      return (r) => boxedBoolean(b, instr, proxyHasIntegrity(b, instr, proxies, proxy, name === "isFrozen"), r);
    case "hasOwn":
      return (r) => {
        const [operand] = operands as readonly [IrValueId];
        const key = b.fresh();
        return [
          ...toPropertyKey(b, instr, operand, key),
          ...proxyOwnsProperty(b, instr, proxies, proxy, key, false)(r),
        ];
      };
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
    case "defineProperties":
      return defineProperties(b, instr, name, proxy, operands[0]!, proxies);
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

/**
 * (#8690) CreateDataPropertyOrThrow(`object`, `index`, `value`) (§7.3.7) of an element: (#9073) where no kind `object`
 * may hold is a proxy, {@link createIndex}; else the call of the program's shared function of it, where it has one
 * (`CREATE_INDEX_HELPER`), or {@link proxyOrOrdinaryIndex} in place.
 */
export function createIndexOrThrow(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  index: IrValueId,
  value: IrValueId,
): IrInstr[] {
  if (!mayBeProxy(b, object)) return [createIndex(object, index, value)];
  if (!sharesConverting(b.program)) return proxyOrOrdinaryIndex(b, instr, object, index, value, b.fresh());
  return [sharedCall(instr, CREATE_INDEX_HELPER, [object, index, value], b.fresh(), CARRIER)];
}

/** The body of the shared function of {@link createIndexOrThrow}, whose result is the object. */
export const sharedCreateIndex = (b: ObjectStaticBuilders, call: Extract<IrInstr, { kind: "call" }>): IrInstr[] => {
  const [object, index, value] = call.args as [IrValueId, IrValueId, IrValueId];
  return proxyOrOrdinaryIndex(b, call, object, index, value, call.result!);
};

/**
 * CreateDataPropertyOrThrow of an element, then `object` into `result`: a proxy's [[DefineOwnProperty]] of the index's
 * text, else {@link createIndex}, the same step of an object known to be no proxy.
 */
function proxyOrOrdinaryIndex(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  index: IrValueId,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const proxied =
    (proxies: ProxyArms, proxy: IrValueId): Arm =>
    (r) => {
      const [key, attributes] = [b.fresh(), b.fresh()];
      return [
        ...indexKey(b, index, key),
        ...dataPropertyAttributes(b, instr, value, attributes),
        ...defineOnProxy(b, instr, proxies, proxy, key, attributes)(r),
      ];
    };
  const ordinary =
    (target: IrValueId): Arm =>
    (r) => [createIndex(target, index, value), carried(target, r)];
  return withProxies(b, instr, object, proxied, ordinary, CARRIER)(result);
}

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
  const byKind = byKernelObject(b, instr);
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
  const onObject = (object: Arm) =>
    byKind(first, object, (_kind, r) => typeErrorAnswer(b, instr, `Object.${name} called on non-object`, r), result);
  switch (name) {
    case "defineProperty":
      return onObject((r) =>
        withKey(second, (key) =>
          definePropertyOrThrow(b, instr, first, key, third!, (s) => [carried(first, s)], second)(r),
        ),
      );
    case "defineProperties": {
      // The realm defines the whole map: it stores entries alone.
      const define = defineProperties(b, instr, "defineProperties", first, second);
      const supported = unlessStringObject(b, instr, b.program, first, undefined, define);
      return onObject(unlessUnheldOwnKey(b, instr, b.program, first, "any", supported));
    }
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
          isUncoercible(kind) ? typeErrorAnswer(b, instr, TO_OBJECT, r) : withKey(second, () => [undefinedValue(r)]),
        result,
      );
    case "getOwnPropertyNames":
    case "getOwnPropertySymbols":
    case "keys":
      return byConverted(
        first,
        (object) => ownKeyList(b, instr, b.program, object, ownKeyListOf("Object", name)!),
        (kind, r) => {
          if (isUncoercible(kind)) return typeErrorAnswer(b, instr, TO_OBJECT, r);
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
          isUncoercible(kind)
            ? typeErrorAnswer(b, instr, TO_OBJECT, r)
            : [realmCall("js.object.create-default", [], r)],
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
          if (isUncoercible(kind)) return typeErrorAnswer(b, instr, TO_OBJECT, r);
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
        isUncoercible,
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
    // ES2015+: a primitive argument of these three is returned as is, never a TypeError.
    case "preventExtensions":
      return byKind(first, preventExtensionsOrThrow(b, instr, first, name), (_kind, r) => [carried(first, r)], result);
    case "freeze":
    case "seal": {
      // (#9253) SetIntegrityLevel (§7.3.15): the realm's own [[PreventExtensions]] is enough where none answers `false`.
      const refuses = b.program.objects.resizableBuffers;
      const set: Arm = (r) => [
        ...(refuses ? preventExtensionsOrThrow(b, instr, first, name)(b.fresh()) : []),
        ...b.selectorCall("js.object.set-integrity", [first], Number(name === "freeze"), b.fresh()),
        carried(first, r),
      ];
      return byKind(first, set, (_kind, r) => [carried(first, r)], result);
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
            (kind, r) => (isKernelObject(kind) ? test(r) : [booleanConst(!extensible, r)]),
            b.kinds.kindsOf(first),
            BOOLEAN,
          ),
        result,
      );
    }
    case "create":
      // The prototype must be an object or null: an ordinary object links, `null` ends the chain, (#8596) a proxy and
      // (#9007) a function link by the proxy carrier.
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
          if (create) return [create, ...defineProperties(b, instr, "create", object, second)(r)];
          if (linksByProxy(kind, b.memberAccess.proxies)) {
            const own = b.fresh();
            return [
              realmCall("js.object.create-null", [], object),
              ...defineProperties(b, instr, "create", object, second)(own),
              ...linkedObject(b, own, first)(r),
            ];
          }
          return isKernelObject(kind)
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
