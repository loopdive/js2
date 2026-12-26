// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 O4, O3, M1) A member read, write or (#7471) delete of the dynamic value with a constant key, as one chain over
 * the receiver's kinds (`MEMBER_ACCESS_ARM`): a TypeError for `undefined` / `null`, the realm's [[Get]], [[Set]] or
 * [[Delete]] for an object ((#7354 G1) an error included), and for a primitive what its pristine wrapper answers. A key
 * a built-in prototype holds (the realm's prototypes do not hold it yet) refuses by name. (#7579) A read's or a write's
 * computed key is {@link computedAccess}; a delete's refuses by name.
 *
 * (#7561) Where the program can obtain a wrapper prototype (`ProgramObjects.wrappers`) it can change it, so a
 * primitive of that kind reads through the realm's prototype (§7.3.2 GetV: [[Get]] with the primitive as receiver),
 * and a write calls a setter on it, or fails (§10.1.9.2 step 2.b). A
 * String object's index keys are virtual: the realm's own-property lookup answers them (#7350 B3c).
 */
import type { IntrinsicId } from "../core/intrinsics.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  BUILTIN_REACHABLE_KEYS,
  functionPrototypeHolds,
  FUNCTION_INHERITED_ROOT_KEYS,
  FUNCTION_PROTOTYPE_METHODS,
  identityOnlyKeyRefusal,
  OBJECT_PROTOTYPE_ID,
  nativeObjectPrototypeMethod,
  NATIVE_STRING_METHOD_NAMES,
  V8_ERROR_KEYS,
  isFamilyPrimitive,
  primitivePrototypeName,
} from "./builtin-prototype-keys.js";
import type { IrFuncRef } from "../core/value-references.js";
import { readsOwnProgram, writesOwnProgram } from "./dynamic-guarded-keys.js";
import {
  throwPropertyError,
  unnamedAccessError,
  type PropertyError,
  type PropertyErrorBuilders,
} from "./dynamic-property-errors.js";
import { ordinaryOrShared, sharesNamed, type NamedAccess } from "./dynamic-shared-named-access.js";
import { callPropertyReadBase } from "./dynamic-property-read-base.js";
import {
  MEMBER_ACCESS_ARM,
  IS_OBJECT,
  article,
  isSymbolKind,
  objectKinds,
  propertyKeyKinds,
  type CarrierKind,
  type ProgramObjects,
} from "./dynamic-value-kinds.js";
import {
  symbolDescriptiveString,
  unheldSymbolKeyOwners,
  heldSpelledValues,
  readSpelledValues,
  wellKnownSymbol,
  wellKnownSymbolOf,
} from "./dynamic-symbol.js";
import { wellKnownSymbolNamed, type WellKnownSymbolName } from "../../runtime/contracts/well-known-symbols.js";
import type { ObjectTrap } from "../../shared/contracts/proxy.js";
import { BOOLEAN, booleanConst, I32, i32Const } from "./dynamic-value-chains.js";
import {
  TO_OBJECT,
  accessFunctionArguments,
  namedKey,
  realmCall,
  realmConstructorOf,
  typeErrorThen,
} from "./dynamic-realm-calls.js";
import { sharedObjectOperation } from "./dynamic-object-operations.js";
import { gap } from "./dynamic-value-gap.js";
import { SHARED_MEMBER_ACCESS, type SharedMemberAccess } from "./dynamic-shared-member-access.js";
import { sharedCall } from "./shared-function-family.js";
import { UNPINNED_KEY, keyPathReaches, unlessUnpinned, unmodelledKeyPath } from "./unmodelled-keys.js";
import {
  constantIndex,
  convertingSet,
  deleteBy,
  getBy,
  setBy,
  whereIndex,
  type PropertyName,
} from "./dynamic-index-operations.js";
import { typedElementOr } from "./dynamic-typed-element-sites.js";
import type { OwnPropertyKey } from "./own-property-guards.js";
import { carried } from "./dynamic-value-types.js";
import type { Arm, ChainBuilders, Conversion, KnownKinds } from "./dynamic-value-chains.js";
import {
  isStringOwnKey,
  stringConstantDelete,
  stringIndexWrite,
  stringConstantRead,
  stringKeyRead,
  stringKeyWrite,
  stringNumberRead,
} from "./string-own-properties.js";
import { byLiteral } from "./string-operands.js";
import {
  objectRead,
  readOwnBeforeInherited,
  heldPrototype,
  primitiveBase,
  primitiveRead,
  readsWithoutPrototype,
  sharedReadBase,
  sharesRead,
  type Abort,
} from "./dynamic-member-reads.js";

/** The legalization builders a member access is written with. */
export interface MemberAccessBuilders
  extends PropertyErrorBuilders, Pick<ChainBuilders, "anyKind" | "splitKinds" | "answeringProxies" | "selectorCall"> {
  readonly propertyReadBase?: () => IrFuncRef;
  /** (#8863) Whether a site calls the shared function of an access by a computed key. */
  readonly sharesComputedAccess: boolean;
  /** (#9600) The names whose accesses have shared functions. */
  readonly sharedNames?: ReadonlySet<string>;
  /** (#9190) Whether the source's accesses by a computed key are {@link MemberSite.guarded}. */
  readonly guardsKeys: boolean;
  /** (#9262) Whether the program's start freezes the built-ins. */
  readonly freezesBuiltIns: boolean;
  readonly definitions: ReadonlyMap<IrValueId, IrInstr>;
  readonly intrinsic: (
    instr: IrInstr,
    id: IntrinsicId,
    args: readonly IrValueId[],
    result?: IrValueId | null,
  ) => IrInstr;
  /** (#7354 C2) The run-time abort with its (#7486) reason, a carrier answer. */
  readonly abort: (instr: IrInstr, reason: string, result: IrValueId) => IrInstr[];
  readonly kindsOf: (value: IrValueId) => readonly CarrierKind[];
  readonly admitted: readonly CarrierKind[];
  /** (#7354 P1, G1) The realm's built-in function object `id` into `result`. */
  readonly realmIntrinsic: (id: string, result: IrValueId) => IrInstr[];
  /** (#7354 G1) A value may be an error: the program holds the Error family (`holdsFamily`). */
  readonly errors: boolean;
  /**
   * What the program's source allows its objects: (#7561) the wrapper prototypes it can obtain, and (#7693) whether it
   * may hold a String object.
   */
  readonly objects: ProgramObjects;
  /** (#7579) The program's ToString, and the kinds a computed key's arm narrows. */
  readonly stringOf: Conversion;
  /** (#7934) A computed key's ToPropertyKey (`conversionBuilders`). */
  readonly propertyKeyOf: Conversion;
  readonly kinds: Pick<KnownKinds, "learn">;
  readonly concat: (lhs: IrValueId, rhs: IrValueId, result: IrValueId) => IrInstr;
  /** (#7574) The program can obtain the realm's root, `Object.prototype` (it holds the Object family). */
  readonly root: boolean;
  /** (#7557) The program can obtain `Function.prototype` (it holds the Function family). */
  readonly functionPrototype: boolean;
  /** Held prototype objects whose built-in iterator descriptor the realm omits. */
  readonly unheldSymbolKeys: ReturnType<typeof unheldSymbolKeyOwners>;
  /** (#8589) The values under a key the source spells whose owner the realm holds (`heldSpelledValues`). */
  readonly spelledValues: ReturnType<typeof heldSpelledValues>;
  readonly branch: (cond: IrValueId, then: Arm, else_: Arm, result: IrValueId, resultType?: IrType) => IrInstr;
  readonly kindChain: (
    instr: IrInstr,
    value: IrValueId,
    result: IrValueId,
    arm: (kind: CarrierKind, result: IrValueId) => IrInstr[],
    kinds: readonly CarrierKind[],
    resultType: IrType,
  ) => IrInstr[];
  /**
   * (#7978) Where the program holds TypedArrays: the [[Set]], which converts the value where the object is a TypedArray
   * and the key names an element (`typedArrayElementWrite`).
   */
  readonly typedArrayWrite?: (
    instr: IrInstr,
    object: IrValueId,
    name: PropertyName,
    value: IrValueId,
    ordinary: Arm,
    result: IrValueId,
  ) => IrInstr[];
  /** (#8039) Where the program holds proxies: what a proxy answers (`dynamic-proxy.ts`). */
  readonly proxies?: ProxyArms;
}

/**
 * (#8039) A proxy receiver's member access and its HasProperty (the `in` operator's and Reflect.has's); (#8158) the
 * internal method of an `Object` static's or a Reflect function's trap over its operands (a property key for
 * [[GetOwnProperty]]), into its answer: a carrier, or the Boolean of [[IsExtensible]] and [[PreventExtensions]];
 * (#8376) Object.prototype.toString's answer.
 */
export interface ProxyArms {
  readonly access: (site: MemberSite, result: IrValueId, throwTypeError: ThrowTypeError) => IrInstr[];
  readonly tag: (instr: IrInstr, proxy: IrValueId, result: IrValueId) => IrInstr[];
  readonly has: (instr: IrInstr, proxy: IrValueId, operand: IrValueId, result: IrValueId) => IrInstr[];
  readonly internal: <T extends ObjectTrap>(
    instr: IrInstr,
    trap: T,
    proxy: IrValueId,
    operands: ObjectTrapOperands[T],
    result: IrValueId,
  ) => IrInstr[];
}

/**
 * (#8158) The operands of an `Object` trap's internal method after the proxy: [[GetOwnProperty]]'s property key;
 * (#8166) [[DefineOwnProperty]]'s key and the attributes object of its descriptor, and what a `false` answer of the
 * target's own [[DefineOwnProperty]] is: the TypeError (`Object.defineProperty`) or the answer (Reflect's); (#8211) [[SetPrototypeOf]]'s new prototype.
 */
interface TrapOperands {
  readonly getOwnPropertyDescriptor: readonly [key: IrValueId];
  readonly defineProperty: readonly [key: IrValueId, attributes: IrValueId, failure: DefineFailure];
  readonly setPrototypeOf: readonly [prototype: IrValueId];
}
export type ObjectTrapOperands = {
  readonly [T in ObjectTrap]: T extends keyof TrapOperands ? TrapOperands[T] : readonly [];
};

/** (#8166) A [[DefineOwnProperty]]'s `false`: DefinePropertyOrThrow's TypeError, or Reflect.defineProperty's answer. */
export type DefineFailure = "throw" | "answer";

type MemberGet = Extract<IrInstr, { kind: "dyn.member_get" }>;
type MemberSet = Extract<IrInstr, { kind: "dyn.member_set" }>;
type Call = Extract<IrInstr, { kind: "call" }>;

/**
 * What an access does with its key: a read, with (#8005) its [[Get]] Receiver where it is not the object read
 * (Reflect.get's third argument); a write of `value`, its OrdinarySet failure ignored (sloppy PutValue), a TypeError
 * (strict PutValue) or (#8005) the answer (Reflect.set), with (#8559) its Receiver where it may not be the object
 * written; or a delete, a `false` answer a TypeError in strict code.
 */
type AccessMode =
  | { readonly kind: "read"; readonly receiver?: IrValueId }
  | {
      readonly kind: "write";
      readonly value: IrValueId;
      readonly failure: "ignore" | "throw" | "answer";
      readonly receiver?: IrValueId;
    }
  | { readonly kind: "delete"; readonly strict: boolean };
/** The access an instruction makes: the instruction (its run-time abort and chain are its), the once-evaluated receiver and key, and its mode. */
export interface MemberSite {
  readonly instr: IrInstr;
  readonly recv: IrValueId;
  readonly key: IrValueId;
  /** The well-known symbol `key` is, where a built-in's own step reads it; else the key's definition says. */
  readonly wellKnown?: WellKnownSymbolName;
  /** (#9190) A computed key finds only what the program stored (`dynamic-guarded-keys.ts`). */
  readonly guarded?: boolean;
  readonly mode: AccessMode;
}
/** A site whose mode is `kind`. */
type SiteOf<K extends AccessMode["kind"]> = MemberSite & { readonly mode: Extract<AccessMode, { kind: K }> };
const writeSite = ({ guardsKeys }: MemberAccessBuilders, instr: MemberSet): SiteOf<"write"> => ({
  instr,
  guarded: guardsKeys,
  recv: instr.recv,
  key: instr.key,
  mode: { kind: "write", value: instr.value, failure: instr.sloppy === true ? "ignore" : "throw" },
});
const readSite = ({ guardsKeys }: MemberAccessBuilders, instr: MemberGet): SiteOf<"read"> => ({
  instr,
  guarded: guardsKeys,
  recv: instr.recv,
  key: instr.key,
  mode: { kind: "read" },
});

/** A thrown TypeError, the arm's unread answer into `result`. */
export type ThrowTypeError = (error: AccessError, result: IrValueId) => IrInstr[];
/** An access's TypeError: its whole message, or (#8853) the sentence around the property's name. */
type AccessError = string | PropertyError;

/** The TypeError `error` of the access `instr`, then `answer`: the value of an arm that ends in the throw. */
const accessErrorThen = (b: MemberAccessBuilders, instr: IrInstr, error: AccessError, answer: IrInstr): IrInstr[] =>
  typeof error === "string" ? typeErrorThen(b, error, answer) : [...throwPropertyError(b, instr, error), answer];

/** What sets a read, a write and a delete apart past the receiver chain they share. */
interface Access {
  /** The access as a refusal names it ("member read 'k'"). */
  readonly operation: string;
  readonly resultType: IrType;
  /** What the realm lacks to answer the access for a receiver of `kind`, if it lacks something. */
  readonly missing: (kind: CarrierKind) => string | undefined;
  /** A nullish receiver of `kind`: V8's TypeError. */
  readonly nullish: (kind: CarrierKind, result: IrValueId, throwTypeError: ThrowTypeError) => IrInstr[];
  /** The answer of an arm whose value no code reads (after a throw or the abort, or a sloppy write's ignored failure). */
  readonly unread: (result: IrValueId) => IrInstr;
  /** (#7354 C2) `abort`: the run-time abort, for an answer only a built-in prototype the realm lacks holds. */
  readonly object: (result: IrValueId, abort: Abort, throwTypeError: ThrowTypeError) => IrInstr[];
  /** (#7354 F1b) A function value: the object's access, but its own `length` and `name` are read only. */
  readonly function: (result: IrValueId, throwTypeError: ThrowTypeError, abort: Abort) => IrInstr[];
  readonly primitive: (kind: CarrierKind, result: IrValueId, throwTypeError: ThrowTypeError) => IrInstr[];
}

/**
 * (#7350 B3e) The constant a call argument `value` carries, through its coercion: the definition a once-boxed
 * constant boxes, or the `undefined` carrier itself.
 */
export function constantOperandOf(definitions: ReadonlyMap<IrValueId, IrInstr>, value: IrValueId): IrInstr | undefined {
  const coercion = definitions.get(value);
  const carrier = coercion?.kind === "coerce.to_externref" ? coercion.value : value;
  const definition = definitions.get(carrier);
  return definition?.kind === "dyn.undefined" ? definition : boxedOperandOf(definitions, carrier);
}

/** (#7561) The string a constant call argument converts to where it is one, or where the call passes none. */
export function constantArgumentOf(
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  value: IrValueId | undefined,
): string | undefined {
  if (value === undefined) return "undefined";
  const text = constantOperandOf(definitions, value);
  return text?.kind === "string.const" ? text.value : undefined;
}

/** The string a once-boxed constant `key` holds, if it is one. */
export function constantKeyOf(definitions: ReadonlyMap<IrValueId, IrInstr>, key: IrValueId): string | undefined {
  const text = boxedOperandOf(definitions, key);
  return text?.kind === "string.const" ? text.value : undefined;
}

/** (#7350 B3e) The definition of the value the box `value` boxes, if `value` is a box. */
function boxedOperandOf(definitions: ReadonlyMap<IrValueId, IrInstr>, value: IrValueId): IrInstr | undefined {
  const box = definitions.get(value);
  return box?.kind === "box" ? definitions.get(box.value) : undefined;
}

/** A constant key: its text, the key as a value, and what writes that. */
interface ConstantKey {
  readonly name: string;
  readonly prelude: IrInstr[];
  readonly key: IrValueId;
}

/**
 * The access's constant key, if it has one: a once-boxed string, or (#7352) a once-boxed number constant as its
 * canonical string (Number::toString, the compiler's own, as the program's ToString of a computed number key), which
 * is then the key the access reads. (#7350 B3a) A key the receiver, a pristine realm constructor the catalog models
 * only as an identity, may own without modelling it refuses by name.
 */
function constantKey(b: MemberAccessBuilders, site: MemberSite): ConstantKey | undefined {
  const box = b.definitions.get(site.key);
  const number = box?.kind === "box" ? b.definitions.get(box.value) : undefined;
  const canonical = number?.kind === "const" && number.value.kind === "f64" ? String(number.value.value) : undefined;
  const name = constantKeyOf(b.definitions, site.key) ?? canonical;
  if (name === undefined) return undefined;
  const ctor = realmConstructorOf(site.recv, b.definitions);
  const refused = ctor && identityOnlyKeyRefusal(ctor, name);
  if (refused !== undefined) gap(refused);
  if (canonical === undefined) return { name, prelude: [], key: site.key };
  const [text, key] = [b.fresh(), b.fresh()];
  return { name, prelude: [b.text(name, text), carried(text, key)], key };
}

/** (#8552) What names the property of a constant key, and what writes it: an integer index, else the key itself. */
function constantProperty(
  b: MemberAccessBuilders,
  { name, prelude, key }: ConstantKey,
): { readonly property: PropertyName; readonly instrs: IrInstr[] } {
  const element = constantIndex(b, name);
  return element
    ? { property: { index: element.index }, instrs: element.instrs }
    : { property: { key, known: name }, instrs: prelude };
}

/**
 * The access a receiver of one of `kinds` cannot have, and what the realm lacks for it: "member read 'toFixed' of a
 * value that may be a number or a string needs Number.prototype's properties and String.prototype's properties".
 */
function refusal(access: Access, kinds: readonly CarrierKind[]): string {
  const receiver = kinds.length === 1 ? article(kinds[0]!) : `a value that may be ${kinds.map(article).join(" or ")}`;
  const missing = [...new Set(kinds.map((kind) => access.missing(kind)!))].join(" and ");
  return `${access.operation} of ${receiver} needs ${missing}`;
}

/**
 * The chain both accesses take over the once-evaluated receiver, into `result`. (#7354 C2, C2-D1) An access the realm
 * cannot answer is the run-time abort `js.value.unsupported`, which ends the program uncatchably rather than answer
 * wrong: per kind, or (#8474) at once where no kind the receiver may hold has an answer. It names the access, the
 * receiver (its kind, or the kinds it may be) and what is missing, e.g. "member read 'toFixed' of a value that may be a
 * number needs Number.prototype's properties". A function that never reaches the access keeps its other answers.
 */
function memberAccess(
  b: MemberAccessBuilders,
  site: MemberSite,
  access: Access,
  result: IrValueId,
  kinds = b.kindsOf(site.recv),
): IrInstr[] {
  const refused = kinds.filter((kind) => access.missing(kind) !== undefined);
  // Neither the TypeError nor the abort completes; the access's unread answer only gives the arm its value.
  const throwTypeError: ThrowTypeError = (error, r) => accessErrorThen(b, site.instr, error, access.unread(r));
  const abort: Abort = (reason, r) => [...b.abort(site.instr, reason, b.fresh()), access.unread(r)];
  if (refused.length === kinds.length) return abort(refusal(access, kinds), result);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (refused.includes(kind)) return abort(refusal(access, [kind]), r);
    switch (MEMBER_ACCESS_ARM[kind]) {
      case "type-error":
        return access.nullish(kind, r, throwTypeError);
      case "object":
        return access.object(r, abort, throwTypeError);
      case "function":
        return access.function(r, throwTypeError, abort);
      // Only this arm assumes a built-in prototype the program cannot obtain is the specification's (the object arm is
      // the realm's own [[Get]] / [[Set]]); one it can obtain, it reads through (`primitiveBase`).
      case "primitive":
        return access.primitive(kind, r, throwTypeError);
      // A proxy is admitted only where the program holds proxies, and so `proxies` is set.
      case "proxy":
        return b.proxies!.access(site, r, throwTypeError);
    }
  };
  return b.answeringProxies.kindChain(site.instr, site.recv, result, arm, kinds, access.resultType);
}

/** The read of the instruction's key off its once-evaluated receiver into `result`. */
export function dynamicMemberRead(b: MemberAccessBuilders, member: MemberGet, result: IrValueId): IrInstr[] {
  const site = readSite(b, member);
  const constant = constantKey(b, site);
  if (constant === undefined) return computedMemberAccess(b, site, result);
  if (sharesNamed(b, member.recv, constant.name))
    return ordinaryOrShared(b, member, { access: "read", name: constant.name }, [member.recv], result, (r) => [
      ...constant.prelude,
      ...constantRead(b, { ...member, key: constant.key }, constant.name, r, ["object"]),
    ]);
  return namedRead(b, member, constant, result);
}

/** The read of a constant key off a receiver of any kind. */
function namedRead(b: MemberAccessBuilders, member: MemberGet, constant: ConstantKey, result: IrValueId): IrInstr[] {
  const { key, name, prelude } = constant;
  const ordinary: Arm = (r) => constantRead(b, { ...member, key }, name, r);
  const kinds = b.kindsOf(member.recv);
  let probe: Parameters<typeof realmCall>[0];
  if (NATIVE_STRING_METHOD_NAMES.has(name) && kinds.includes("string") && heldPrototype(b, "string") !== undefined) {
    probe = "js.object.try-read-string-prototype-data";
  } else if (FUNCTION_PROTOTYPE_METHODS.some((method) => method === name) && kinds.includes("function")) {
    probe = "js.object.try-read-function-prototype-data";
  } else {
    return [...prelude, ...ordinary(result)];
  }
  const [own, miss] = [b.fresh(), b.fresh()];
  return [
    ...prelude,
    realmCall(probe, [member.recv, key], own),
    { kind: "unary", op: "ref.is_null", rand: own, result: miss, resultType: BOOLEAN },
    b.branch(miss, ordinary, (r) => [carried(own, r)], result, b.carrier),
  ];
}

/** (#9600) The body of the shared function of a named read or write, whose call is `instr`. */
export function namedAccessFunction(b: MemberAccessBuilders, instr: Call, { access, name }: NamedAccess): IrInstr[] {
  const [recv, value] = instr.args as [IrValueId, IrValueId];
  const [text, key] = [b.fresh(), b.fresh()];
  const spelled = [b.text(name, text), carried(text, key)];
  const constant: ConstantKey = { name, prelude: [], key };
  if (access === "read") {
    const read: MemberGet = { kind: "dyn.member_get", recv, key, result: instr.result, resultType: b.carrier };
    return [...spelled, ...namedRead(b, read, constant, instr.result!)];
  }
  const sloppy = access === "write_ignore" ? { sloppy: true as const } : {};
  const write: MemberSet = { kind: "dyn.member_set", recv, key, value, ...sloppy, result: null, resultType: null };
  return [...spelled, ...namedWrite(b, write, constant), b.intrinsic(instr, "js.value.undefined", [], instr.result!)];
}

/** The read of the constant key `name` off a receiver of one of `receiverKinds`. */
function constantRead(
  b: MemberAccessBuilders,
  instr: MemberGet,
  name: string,
  result: IrValueId,
  receiverKinds = b.kindsOf(instr.recv),
): IrInstr[] {
  // (#7561) A wrapper constructor's, (#7352) Array's, (#7574) Object's or (#7557) Function's `prototype` is read only
  // and non-configurable: the realm's prototype object.
  const ctor = realmConstructorOf(instr.recv, b.definitions);
  const heldFamilyPrototype =
    ctor?.family === "array" ||
    ctor?.family === "date" ||
    ctor?.family === "object" ||
    ctor?.family === "function" ||
    (ctor !== undefined && isFamilyPrimitive(ctor.family)) ||
    ctor?.family === "collection" ||
    ctor?.family === "weakHolder" ||
    ctor?.family === "promise" ||
    ctor?.family === "disposableStack" ||
    ctor?.family === "asyncDisposableStack" ||
    (ctor?.family === "wrapper" && b.objects.wrappers.has(ctor.name));
  if (name === "prototype" && heldFamilyPrototype) return b.realmIntrinsic(`%${ctor.name}.prototype%`, result);
  // (#7934) A well-known symbol is read only and non-configurable on the unchanged `Symbol`: the realm's interned one.
  const wellKnown = ctor?.family === "symbol" ? wellKnownSymbolNamed(name) : undefined;
  if (wellKnown !== undefined) {
    b.kinds.learn(result, ["symbol"]);
    return wellKnownSymbol(b, wellKnown, result);
  }
  // (#7354 P1) A method the realm's Object.prototype holds: an object's or a function's read finds it through the
  // realm's [[Get]]; a primitive's wrapper prototype lacks it, and no program can change one (M1), so its read answers
  // Object.prototype's own. The value is a function object, so the function kind must be admitted.
  const method = nativeObjectPrototypeMethod(name);
  if (method !== undefined && !b.admitted.includes("function"))
    gap(`member read '${name}' in a program that creates no function value`);
  // (#8565) The global object is no error: a Script's `var stackTraceLimit` is its own property.
  const readsGlobal = b.definitions.get(instr.recv)?.kind === "dyn.global_object";
  const errorStatic = b.errors && !readsGlobal && V8_ERROR_KEYS.has(name);
  const inheritsFromRoot = b.root && FUNCTION_INHERITED_ROOT_KEYS.has(name);
  const plain: Access = {
    operation: `member read '${name}'`,
    resultType: b.carrier,
    missing: (kind) => {
      // (#7354 C2) An object's keys of Object.prototype are answered where the object's own or source-built chain, or
      // the held root, holds them (the object arm).
      if (kind === "function")
        return BUILTIN_REACHABLE_KEYS.function.has(name) &&
          !functionPrototypeHolds(name, b.functionPrototype) &&
          !inheritsFromRoot
          ? "Function.prototype's properties"
          : undefined;
      if (MEMBER_ACCESS_ARM[kind] !== "primitive" || isStringOwnKey(kind, name)) return undefined;
      const reachable = BUILTIN_REACHABLE_KEYS[kind as keyof typeof BUILTIN_REACHABLE_KEYS];
      return reachable.has(name) && heldPrototype(b, kind) === undefined && !readsWithoutPrototype(b, kind, name)
        ? `${primitivePrototypeName(kind)}'s properties`
        : undefined;
    },
    nullish: (kind, r, throwTypeError) => throwTypeError({ access: "read", kind, name }, r),
    unread: (r) => b.intrinsic(instr, "js.value.undefined", [], r),
    object: (r, abort) => objectRead(b, { recv: instr.recv, key: instr.key, kind: "object", name }, r, abort),
    function: (r, _throwTypeError, abort) =>
      accessFunctionArguments(
        b,
        instr.recv,
        name,
        r,
        (s) => [
          // The named Get needs the root descriptor even when the source reference to Object was folded.
          ...(inheritsFromRoot ? b.realmIntrinsic(OBJECT_PROTOTYPE_ID, b.fresh()) : []),
          // (#8338) `toString` may be deleted from Function.prototype: the root's own is behind it.
          ...objectRead(b, { recv: instr.recv, key: instr.key, kind: "function", name }, s, abort),
        ],
        abort,
      ),
    // (#7693) A string's own keys come first.
    primitive: (kind, r) => {
      const read = (s: IrValueId) => primitiveRead(b, instr, { recv: instr.recv, key: instr.key, kind, name }, s);
      return kind === "string" ? stringConstantRead(b, instr, instr.recv, name, read, r) : read(r);
    },
  };
  const site = readSite(b, instr);
  const access = errorStatic ? errorStaticRead(b, site, plain) : plain;
  const kinds: readonly CarrierKind[] = ctor === undefined ? receiverKinds : ["function"];
  const element = constantIndex(b, name);
  if (element) {
    // (#8552) Only a primitive's realm object reads an element by its key: the primitive is the receiver.
    const read: Arm = (r) => [getBy(instr.recv, element, instr.recv, r)];
    return [...element.instrs, ...memberAccess(b, site, { ...access, object: read, function: read }, result, kinds)];
  }
  // Use one Get only when every possible base takes that same operation. The function arguments check remains part
  // of the fallback, as do reads that require a per-kind refusal, (#7693) a string's own keys, (#8659) a Symbol's
  // `description` and (#8827) V8's own keys of Error. (#7732) A family method answered without its prototype is one of Object.prototype's keys, which the
  // first test keeps out.
  // An object or a function (`this` of sloppy code) is its own base.
  const ownBase = kinds.every((kind) => IS_OBJECT[kind]);
  if (
    !BUILTIN_REACHABLE_KEYS.object.has(name) &&
    !errorStatic &&
    kinds.includes("object") &&
    !kinds.includes("proxy") &&
    name !== "arguments" &&
    kinds.every(
      (kind) =>
        !access.missing(kind) &&
        !isStringOwnKey(kind, name) &&
        (MEMBER_ACCESS_ARM[kind] !== "primitive" || sharesRead(b, kind, name)),
    )
  ) {
    const get = (base: IrValueId) => realmCall("js.object.get", [base, instr.key, instr.recv], result);
    if (ownBase) return [get(instr.recv)];
    const [ordinary, base] = [b.fresh(), b.fresh()];
    const sameReceiver = (r: IrValueId) => [carried(instr.recv, r)];
    const chooseBase: Access = {
      ...access,
      object: sameReceiver,
      function: sameReceiver,
      primitive: (kind, r) => sharedReadBase(b, kind, r),
    };
    const target = b.propertyReadBase?.();
    const cold = (r: IrValueId) =>
      target ? callPropertyReadBase(b, instr.recv, name, target, r) : memberAccess(b, site, chooseBase, r);
    return [
      realmCall("js.object.is-ordinary-carrier", [instr.recv], ordinary),
      b.branch(ordinary, sameReceiver, cold, base, b.carrier),
      get(base),
    ];
  }
  // A function's own property shadows the one of Function.prototype the realm lacks: (#8812) `Array.valueOf = f`, (#9088)
  // `static constructor() {}`.
  if (kinds.includes("function") && access.missing("function")) {
    const ownFirst: Access = {
      ...access,
      missing: (kind) => (kind === "function" ? undefined : access.missing(kind)),
      function: (r, _throwTypeError, abort) =>
        readOwnBeforeInherited(b, instr.recv, instr.key, r, (s) => abort(refusal(access, ["function"]), s)),
    };
    return memberAccess(b, site, ownFirst, result, kinds);
  }
  return memberAccess(b, site, access, result, kinds);
}

/**
 * (#8827) `plain`, the read of one of `V8_ERROR_KEYS`. They are the Error constructor's alone, which the realm answers
 * as V8 does (#8927, #9105), so the read is the realm's own for every receiver but a bound function, which lacks its
 * target's [[Prototype]] here (#8133): there it is the run-time abort.
 */
function errorStaticRead(b: MemberAccessBuilders, site: MemberSite, plain: Access): Access {
  const reason = `${plain.operation} of a value that inherits V8's own property of Error`;
  const read = (r: IrValueId, abort: Abort) => pinnedGet(b, site, site.recv, (s) => abort(reason, s), r);
  return {
    ...plain,
    object: read,
    function: (r, _throwTypeError, abort) => read(r, abort),
    primitive: (kind, r, throwTypeError) =>
      primitivePinnedGet(b, site, kind, reason, (s) => plain.primitive(kind, s, throwTypeError), r),
  };
}

/** The operands of a [[Get]] whose key is a string known only at run time or one the realm may have left out. */
type PinnedRead = Pick<MemberSite, "instr" | "recv" | "key">;

/** [[Get]] of the key on `base` for the receiver, but `unpinned` where a member the realm left out would answer it. */
const pinnedGet = (
  b: MemberAccessBuilders,
  { recv, key }: PinnedRead,
  base: IrValueId,
  unpinned: Arm,
  r: IrValueId,
): IrInstr[] =>
  unlessUnpinned(
    b,
    base,
    key,
    "read",
    (s) => [realmCall("js.object.get", [base, key, recv], s)],
    unpinned,
    r,
    b.carrier,
  );

/**
 * {@link pinnedGet} on the held prototype of the primitive receiver's `kind`, aborting for `reason`; `unheld` where the
 * realm holds no such prototype.
 */
function primitivePinnedGet(
  b: MemberAccessBuilders,
  site: PinnedRead,
  kind: CarrierKind,
  reason: string,
  unheld: Arm,
  r: IrValueId,
): IrInstr[] {
  const prototype = primitiveBase(b, kind);
  if (prototype === undefined) return unheld(r);
  const base = b.fresh();
  return [...b.realmIntrinsic(prototype, base), ...pinnedGet(b, site, base, (s) => b.abort(site.instr, reason, s), r)];
}

/**
 * (#7354 O3) The write of the instruction's value to its key on its once-evaluated receiver, its OrdinarySet answer
 * into a value no code reads. A primitive's wrapper answers `false` for every key but an accessor's: the pristine
 * prototypes' other properties are data properties, read only or set on the receiver, which is no object. PutValue
 * ignores that failure in sloppy code and throws a TypeError in strict code. (#7354 M1, C6) An accessor key
 * (`__proto__`) calls its setter instead, which answers `undefined` for a primitive `this` in strict code too
 * (§10.1.9.2, §B.2.2.1.2).
 */
export function dynamicMemberWrite(b: MemberAccessBuilders, member: MemberSet): IrInstr[] {
  const site = writeSite(b, member);
  const constant = constantKey(b, site);
  if (constant === undefined) return computedMemberAccess(b, site, b.fresh());
  const { name } = constant;
  if (!sharesNamed(b, member.recv, name)) return namedWrite(b, member, constant);
  const access = member.sloppy === true ? "write_ignore" : "write_throw";
  const { property, instrs } = constantProperty(b, constant);
  return ordinaryOrShared(b, member, { access, name }, [member.recv, member.value], b.fresh(), (r) => [
    ...instrs,
    ...constantWrite(b, member, name, property, ["object"], r),
  ]);
}

/** The write of a constant key off a receiver of any kind. */
function namedWrite(b: MemberAccessBuilders, member: MemberSet, constant: ConstantKey): IrInstr[] {
  const { property, instrs } = constantProperty(b, constant);
  return [...instrs, ...constantWrite(b, member, constant.name, property)];
}

/** The well-known symbol the key of `site` is defined as, if any. */
const wellKnownKeyOf = (b: MemberAccessBuilders, { key, wellKnown }: MemberSite): WellKnownSymbolName | undefined =>
  wellKnown ?? wellKnownSymbolOf(key, b.definitions, (name) => constantKeyOf(b.definitions, name));

/** The access of `site` by its key as computed, written at the site. */
const writtenMemberAccess = (b: MemberAccessBuilders, site: MemberSite, result: IrValueId): IrInstr[] =>
  memberAccess(b, site, computedAccess(b, site), result);

/** (#8863) The access each shared function makes, by its operands after the object and the key. */
const SHARED_MODES: Readonly<Record<SharedMemberAccess, (...operands: IrValueId[]) => AccessMode>> = {
  get: () => ({ kind: "read" }),
  set_throw: (value) => ({ kind: "write", value, failure: "throw" }),
  set_ignore: (value) => ({ kind: "write", value, failure: "ignore" }),
  get_from: (receiver) => ({ kind: "read", receiver }),
  set_from: (value, receiver) => ({ kind: "write", value, failure: "answer", receiver }),
};

/**
 * Whether the shared functions take the operands of `site`. The site itself writes the access with a well-known symbol,
 * which only it knows, by its definition, and the short one that a receiver or a key of a known kind leaves, whose kinds
 * the function would test again. (#8954) A key that is a Number leaves no short one: its site has the element of an
 * ordinary object ({@link elementOr}) and the function the rest.
 */
const sharesOperands = (b: MemberAccessBuilders, site: MemberSite): boolean =>
  b.sharesComputedAccess &&
  (site.guarded ?? false) === b.guardsKeys &&
  b.kindsOf(site.recv).length > 1 &&
  (b.kindsOf(site.key).length > 1 || hasElementArm(b, site)) &&
  wellKnownKeyOf(b, site) === undefined;

/** Whether `site` may name an element of an ordinary object by a Number, and no proxy and no TypedArray's element. */
const hasElementArm = (b: MemberAccessBuilders, { recv, key, mode }: MemberSite): boolean =>
  b.kindsOf(key).includes("number") &&
  b.kindsOf(recv).includes("object") &&
  !b.kindsOf(recv).includes("proxy") &&
  !(mode.kind === "write" && b.typedArrayWrite);

/**
 * (#8954) The element of an ordinary object at an integer index into `result`, or `other`. It is the most frequent access
 * by far that has a Number for a key, so nothing but a TypedArray's element (#9058) is asked before it.
 */
function elementOr(b: MemberAccessBuilders, site: MemberSite, other: Arm, result: IrValueId): IrInstr[] {
  if (!hasElementArm(b, site)) return other(result);
  const { instr, recv, key } = site;
  const throwTypeError: ThrowTypeError = (error, r) =>
    accessErrorThen(b, instr, error, b.intrinsic(instr, "js.value.undefined", [], r));
  const element = (index: IrValueId) => (r: IrValueId) =>
    accessProperty(b, site, "object", { index }, r, throwTypeError);
  return whereIndex(b, instr, key, element, other, result, b.carrier, recv);
}

/**
 * The access of `site` by its key as computed (any value, ToPropertyKey at the access), into `result`: the program's
 * shared function's (`dynamic-shared-member-access.ts`), or written at the site. (#8005) Reflect.get, Reflect.set and
 * Reflect.deleteProperty are this access of their object target.
 */
export const computedMemberAccess = (b: MemberAccessBuilders, site: MemberSite, result: IrValueId): IrInstr[] =>
  typedElementOr(b, site, (r) => generalAccess(b, site, r), result);

function generalAccess(b: MemberAccessBuilders, site: MemberSite, result: IrValueId): IrInstr[] {
  const { instr, recv, key, mode } = site;
  const call = (shared: SharedMemberAccess, ...value: IrValueId[]) => {
    const helper = SHARED_MEMBER_ACCESS.helperOf(shared);
    const other: Arm = (r) => [sharedCall(instr, helper, [recv, key, ...value], r, b.carrier)];
    return b.kindsOf(key).length === 1 ? elementOr(b, site, other, result) : other(result);
  };
  if (sharesOperands(b, site)) {
    if (mode.kind === "read" && mode.receiver === undefined) return call("get");
    if (mode.kind === "write" && mode.failure !== "answer") return call(`set_${mode.failure}`, mode.value);
  }
  return writtenMemberAccess(b, site, result);
}

/** The bodies of the shared accesses, by helper symbol. */
export const MEMBER_ACCESS_ALGORITHMS = SHARED_MEMBER_ACCESS.members.map(
  (shared) =>
    [
      SHARED_MEMBER_ACCESS.helperOf(shared),
      ({ memberAccess: b }: { readonly memberAccess: MemberAccessBuilders }, instr: Call): IrInstr[] => {
        const [recv, key, ...operands] = instr.args as [IrValueId, IrValueId, ...IrValueId[]];
        const mode = SHARED_MODES[shared](...operands);
        const site = { instr, recv, key, guarded: b.guardsKeys, mode };
        // Of `super[key]`, whose [[Prototype]] is known to be no null here and whose key is converted.
        if (mode.kind !== "delete" && mode.receiver !== undefined) {
          b.kinds.learn(recv, objectKinds(b.admitted));
          b.kinds.learn(key, propertyKeyKinds(b.admitted));
        }
        return elementOr(b, site, (r) => writtenMemberAccess(b, site, r), instr.result!);
      },
    ] as const,
);

/**
 * (#7354 F1b, O1) PutValue of the site's value to `property` through OrdinarySet, into the unread `result`.
 * OrdinarySet answers `false` for a read-only data property (a function's own `length` and `name`, one
 * `Object.defineProperty` made read only, an inherited one, (#7352) an index past an array's read-only `length`) and a
 * setter-less accessor, which {@link settleWrite} settles.
 */
function putValue(
  b: MemberAccessBuilders,
  site: SiteOf<"write">,
  property: PropertyName,
  error: AccessError,
  result: IrValueId,
  throwTypeError: ThrowTypeError,
): IrInstr[] {
  const { instr, recv } = site;
  const { value, receiver } = site.mode;
  const ordinary: Arm = (r) => [setBy(recv, property, value, r)];
  const set: Arm = (r) => {
    if (receiver !== undefined && "key" in property)
      return [sharedObjectOperation("set", [recv, property.key, value, receiver], r)];
    return convertingSet(b, instr, recv, property, value, ordinary)(r);
  };
  return settleWrite(b, site, set, error, result, throwTypeError);
}

/**
 * The end of PutValue with the answer of `set`, a [[Set]]: `false` is ignored in sloppy code and throws the TypeError
 * `error` in strict code. (#8005) Reflect.set answers it.
 */
function settleWrite(
  b: MemberAccessBuilders,
  { instr, mode: { failure } }: SiteOf<"write">,
  set: Arm,
  error: AccessError,
  result: IrValueId,
  throwTypeError: ThrowTypeError,
): IrInstr[] {
  const unread = (r: IrValueId): IrInstr => b.intrinsic(instr, "js.value.undefined", [], r);
  if (failure === "answer") return set(result);
  const ok = b.fresh();
  const write = set(ok);
  if (failure === "ignore") return [...write, unread(result)];
  return [
    ...write,
    b.branch(
      ok,
      (r) => [unread(r)],
      (r) => throwTypeError(error, r),
      result,
      b.carrier,
    ),
  ];
}

/** The write of the constant key `name`, which names `property`, off a receiver of one of `kinds`. */
function constantWrite(
  b: MemberAccessBuilders,
  instr: MemberSet,
  name: string,
  property: PropertyName,
  kinds = b.kindsOf(instr.recv),
  result = b.fresh(),
): IrInstr[] {
  const unread = (r: IrValueId): IrInstr => b.intrinsic(instr, "js.value.undefined", [], r);
  const site = writeSite(b, instr);
  const readOnly = (kind: CarrierKind): PropertyError => ({ access: "assign", kind, name });
  const put = (kind: "object" | "function", r: IrValueId, throwTypeError: ThrowTypeError): IrInstr[] =>
    putValue(b, site, property, readOnly(kind), r, throwTypeError);
  const access: Access = {
    operation: `member write '${name}'`,
    resultType: b.carrier,
    // (#7354 F1, D4) A data key of Object.prototype is writable, so OrdinarySet creates an own property on the receiver
    // (§10.1.9.2 step 2), as for an absent key; its accessor's setter runs. (#7489) A function's `caller` is the realm's:
    // a sloppy function's own read-only one, else Function.prototype's %ThrowTypeError% setter.
    missing: () => undefined,
    nullish: (kind, r, throwTypeError) => throwTypeError({ access: "set", kind, name }, r),
    unread,
    object: (r, _abort, throwTypeError) => put("object", r, throwTypeError),
    function: (r, throwTypeError, abort) =>
      accessFunctionArguments(b, instr.recv, name, r, (s) => put("function", s, throwTypeError), abort),
    primitive: (kind, r, throwTypeError) => {
      const refused =
        (error: PropertyError): Arm =>
        (s) =>
          instr.sloppy === true ? [unread(s)] : throwTypeError(error, s);
      const absent = refused({ access: "create", kind, name });
      // (#7693) A string's own keys are read only and shadow String.prototype's: its `length`, and an index below it.
      const readOnlyOfString = refused(readOnly("string"));
      if (kind === "string" && name === "length") return readOnlyOfString(r);
      const prototype = primitiveBase(b, kind);
      if (prototype === undefined) return absent(r);
      // A primitive's own keys and its prototype's setter go by the text of an index.
      const { key, instrs } = "key" in property ? { key: property.key, instrs: [] } : namedKey(b, name);
      const inherited: Arm = (s) => {
        const base = b.fresh();
        return [...b.realmIntrinsic(prototype, base), ...primitiveSet(b, site, base, key, absent, s)];
      };
      const write = isStringOwnKey(kind, name)
        ? stringIndexWrite(b, instr, instr.recv, key, readOnlyOfString, inherited, r)
        : inherited(r);
      return [...instrs, ...write];
    },
  };
  // Only the native realm provides the ordinary-carrier test. Keep arguments on the function-specific path.
  if (
    !b.propertyReadBase ||
    name === "arguments" ||
    kinds.length < 3 ||
    !kinds.includes("object") ||
    kinds.includes("proxy")
  )
    return memberAccess(b, site, access, result, kinds);

  // The final arm of kindChain is untested. Exclude both roots only after testing each possible receiver.
  const remaining = kinds.filter((kind) => kind !== "object" && kind !== "function");
  const ordinary = b.fresh();
  const prefix = [realmCall("js.object.is-ordinary-carrier", [instr.recv], ordinary)];
  const hasFunctions = kinds.includes("function");
  const accepted = hasFunctions ? b.fresh() : ordinary;
  if (hasFunctions) {
    prefix.push(
      b.branch(
        ordinary,
        (r) => [i32Const(1, r)],
        (r) => b.anyKind(instr, ["function"], instr.recv, r),
        accepted,
        I32,
      ),
    );
  }
  // Share [[Set]] and its TypedArray conversion. Only a false result in strict code needs the receiver-specific error.
  const fail =
    (error: AccessError): Arm =>
    (r) =>
      accessErrorThen(b, instr, error, unread(r));
  const rejected: ThrowTypeError = (error, r) =>
    hasFunctions ? [b.branch(ordinary, fail(error), fail(readOnly("function")), r, b.carrier)] : fail(error)(r);
  return [
    ...prefix,
    b.branch(
      accepted,
      (r) => put("object", r, rejected),
      (r) => memberAccess(b, site, access, r, remaining),
      result,
      b.carrier,
    ),
  ];
}

/**
 * (#7471) `delete <recv>.<key>` (§13.5.1.2): the [[Delete]] of the key on the call's once-evaluated receiver, its
 * Boolean into the call's result. An object's or a function's is the realm's OrdinaryDelete; in strict code a `false`
 * answer is a TypeError. A number's or a Boolean's wrapper owns no property, and a string's owns only its `length` and
 * indices, which no delete removes, so every other key answers `true`. (#7489) A sloppy function's own `caller` is the
 * realm's, so its delete is OrdinaryDelete too. Deleting a function's own `arguments` remains unsupported.
 */
export function dynamicMemberDelete(b: MemberAccessBuilders, instr: Call, strict: boolean): IrInstr[] {
  const [recv, operand] = instr.args as [IrValueId, IrValueId];
  const site: SiteOf<"delete"> = { instr, recv, key: operand, mode: { kind: "delete", strict } };
  const constant = constantKey(b, site);
  if (constant === undefined) return computedMemberAccess(b, site, instr.result!);
  const { name } = constant;
  const { property, instrs } = constantProperty(b, constant);
  const remove = (kind: "object" | "function", r: IrValueId, throwTypeError: ThrowTypeError) =>
    ordinaryMemberDelete(b, site, property, { access: "delete", kind, name }, r, throwTypeError);
  const access: Access = {
    operation: `member delete '${name}'`,
    resultType: BOOLEAN,
    missing: (kind) =>
      kind === "function" && name === "arguments" ? "a sloppy function's own arguments object" : undefined,
    nullish: (_kind, r, throwTypeError) => throwTypeError(TO_OBJECT, r),
    unread: (r) => booleanConst(false, r),
    object: (r, _abort, throwTypeError) => remove("object", r, throwTypeError),
    function: (r, throwTypeError) => remove("function", r, throwTypeError),
    primitive: (kind, r, throwTypeError) => {
      const absent: Arm = (s) => [booleanConst(true, s)];
      if (kind !== "string") return absent(r);
      // A string's own keys are not configurable.
      const owned: Arm = (s) =>
        strict ? throwTypeError({ access: "delete", kind, name }, s) : [booleanConst(false, s)];
      return stringConstantDelete(b, instr, recv, name, owned, absent, r);
    },
  };
  return [...instrs, ...memberAccess(b, site, access, instr.result!)];
}

function ordinaryMemberDelete(
  b: MemberAccessBuilders,
  { recv, mode: { strict } }: SiteOf<"delete">,
  property: PropertyName,
  error: AccessError,
  result: IrValueId,
  throwTypeError: ThrowTypeError,
): IrInstr[] {
  if (!strict) return [deleteBy(recv, property, result)];
  const deleted = b.fresh();
  return [
    deleteBy(recv, property, deleted),
    b.branch(
      deleted,
      (r) => [booleanConst(true, r)],
      (r) => throwTypeError(error, r),
      result,
      BOOLEAN,
    ),
  ];
}

/** The access of `site`, whose receiver is an object or a function, by its converted key. */
function accessProperty(
  b: MemberAccessBuilders,
  site: MemberSite,
  kind: "object" | "function",
  property: PropertyName,
  result: IrValueId,
  throwTypeError: ThrowTypeError,
): IrInstr[] {
  const { mode, recv } = site;
  switch (mode.kind) {
    case "delete": {
      const error = `Cannot delete property of ${kind}`;
      return ordinaryMemberDelete(b, { ...site, mode }, property, error, result, throwTypeError);
    }
    case "write": {
      const error = `Cannot assign to read only property of ${kind}`;
      return putValue(b, { ...site, mode }, property, error, result, throwTypeError);
    }
    case "read":
      return [getBy(recv, property, mode.receiver ?? recv, result)];
  }
}

/**
 * (#7579) A read, write or delete whose key is computed, over the key's kinds: a string is the key; any other value is the
 * program's ToString of it (ToPropertyKey: `"1"`, `"true"`, `"null"`, an object's ToPrimitive, which runs at the
 * access, so after a write's value). (#8577) A compound's accesses take the key its reference
 * converted once (`dynamicReferenceKey`). A primitive receiver reads ({@link computedPrimitiveRead}) and writes
 * ({@link computedPrimitiveWrite}) through its prototype; a delete of one is the run-time abort.
 *
 * The realm holds a built-in object member by member (#7561's pin rule over constant keys), so a string key no use
 * spells may name a member it did not materialise (a method, an accessor, an own member of a built-in prototype the
 * key is written to). (#7692) So the realm first answers whether such a member would answer the access of a string
 * key before any property the receiver's chain holds (`js.object.unheld`, by the access: `UNHELD_ACCESS`): then the
 * access is the run-time abort; this also where the chain holds the key further on (a property written to
 * Object.prototype must not stand in for the Array.prototype method the realm left out). Else the access is exact: a
 * read of a key the chain does not hold answers `undefined`, a write creates it, a delete answers `true`. The string of
 * a primitive key other than a string is never a member's name.
 */
function computedAccess(b: MemberAccessBuilders, site: MemberSite): Access {
  const { instr, recv, mode } = site;
  const [deleting, writing] = [mode.kind === "delete", mode.kind === "write"];
  // A delete and (#8005) Reflect.set answer a Boolean.
  const answersBoolean = deleting || (mode.kind === "write" && mode.failure === "answer");
  const resultType = answersBoolean ? BOOLEAN : b.carrier;
  const wellKnown = wellKnownKeyOf(b, site);
  const unread = (r: IrValueId): IrInstr =>
    answersBoolean ? booleanConst(false, r) : b.intrinsic(instr, "js.value.undefined", [], r);
  const operation = `member ${mode.kind} with a computed key`;
  const keyed = (
    kind: "object" | "function",
    r: IrValueId,
    throwTypeError: ThrowTypeError,
    abort: Abort,
  ): IrInstr[] => {
    const access = (property: PropertyName, s: IrValueId) => accessProperty(b, site, kind, property, s, throwTypeError);
    const bySymbol = (key: IrValueId, name?: WellKnownSymbolName) => (s: IrValueId) =>
      accessSymbolKey(b, { ...site, key }, name, s, resultType, (t) => access({ key, known: undefined }, t), abort);
    if (wellKnown !== undefined) return bySymbol(site.key, wellKnown)(r);
    /**
     * A string key: the abort where a member the realm left out would answer it before any property the chain holds,
     * else the ordinary access, whose miss answers `undefined`, creates the property or deletes nothing.
     */
    const resolved = (property: OwnPropertyKey, s: IrValueId): IrInstr[] => {
      const { key } = property;
      const ordinarily = (t: IrValueId) => {
        if (kind !== "function") return access(property, t);
        const ordinary = (u: IrValueId) => access(property, u);
        const functionArguments = (u: IrValueId) =>
          deleting
            ? abort("member delete 'arguments' of a function needs its own arguments object", u)
            : accessFunctionArguments(b, recv, "arguments", u, ordinary, abort, resultType);
        return byLiteral(b, instr, key, [["arguments", functionArguments]], ordinary, resultType)(t);
      };
      const slow: Arm = (t) =>
        unlessUnpinned(b, recv, key, mode.kind, ordinarily, (u) => abort(UNPINNED_KEY, u), t, resultType);
      if (mode.kind === "delete" || kind !== "object") return slow(s);
      // The key has already been converted. A miss cannot repeat coercion
      // or skip the unheld check, a getter, a setter, or an inherited lookup.
      if (mode.kind === "write") {
        if (mode.receiver !== undefined) return slow(s);
        const stored = b.fresh();
        const answered = (t: IrValueId): IrInstr[] => [answersBoolean ? booleanConst(true, t) : unread(t)];
        return [
          realmCall("js.object.try-write-own-data", [recv, key, mode.value], stored),
          b.branch(stored, answered, slow, s, resultType),
        ];
      }
      const [own, miss] = [b.fresh(), b.fresh()];
      return [
        realmCall("js.object.try-read-own-data", [recv, key], own),
        { kind: "unary", op: "ref.is_null", rand: own, result: miss, resultType: BOOLEAN },
        b.branch(miss, slow, (t) => [carried(own, t)], s, resultType),
      ];
    };
    const named = (property: OwnPropertyKey, s: IrValueId): IrInstr[] => {
      if (!site.guarded || mode.kind === "delete") return resolved(property, s);
      const { key } = property;
      if (mode.kind === "read")
        return readsOwnProgram(
          b,
          [recv, key],
          (t) => access(property, t),
          (t) => [unread(t)],
        )(s);
      const error = `Cannot assign to read only property of ${kind}`;
      const { value, receiver } = mode;
      const settled =
        (set: Arm): Arm =>
        (t) =>
          settleWrite(b, { ...site, mode }, set, error, t, throwTypeError);
      const define = (empty: IrValueId) =>
        settled((r) => [
          receiver === undefined
            ? realmCall("js.object.set", [empty, key, value, recv], r)
            : sharedObjectOperation("set", [empty, key, value, receiver], r),
        ]);
      const refuse = kind === "function" ? settled((r) => [booleanConst(false, r)]) : undefined;
      return writesOwnProgram(b, instr, key, { define, refuse }, (t) => resolved(property, t), resultType)(s);
    };
    /** The access by the key's ToString, where it holds one of `kinds` (no Symbol). */
    const byString = (kinds: readonly CarrierKind[], s: IrValueId): IrInstr[] => {
      if (kinds.length === 1 && kinds[0] === "string") return named({ key: site.key, known: undefined }, s);

      // Strings and object coercions can produce any name. Other primitives use the direct access path.
      const isNamedKind = (kind: CarrierKind) =>
        kind === "string" || MEMBER_ACCESS_ARM[kind] === "object" || MEMBER_ACCESS_ARM[kind] === "function";
      const key = b.fresh();
      const property: PropertyName = { key, known: undefined };
      const converted = byConvertedKey(b, instr, key, bySymbol(key), (t) => named(property, t), resultType);
      return [
        ...b.propertyKeyOf(instr, site.key, key, kinds),
        ...b.splitKinds(
          instr,
          site.key,
          isNamedKind,
          converted,
          () => (t) => access(property, t),
          s,
          resultType,
          kinds,
        ),
      ];
    };
    // (#8571) A literal key (`Reflect.get(o, "x")`) stays visible to the realm's requirement analysis, as `o.x`'s does.
    const literal = constantArgumentOf(b.definitions, site.key);
    if (literal !== undefined) {
      const [text, key] = [b.fresh(), b.fresh()];
      return [b.text(literal, text), carried(text, key), ...named({ key, known: literal }, r)];
    }
    // (#7934) ToPropertyKey: a Symbol is its own key, any other value its ToString.
    const byPropertyKey: Arm = (s) =>
      b.splitKinds(
        instr,
        site.key,
        isSymbolKind,
        bySymbol(site.key),
        (strings) => (t) => byString(strings, t),
        s,
        resultType,
      );
    // (#8552) An element is accessed by its index, unless Reflect.get or Reflect.set names another receiver.
    if (mode.kind !== "delete" && mode.receiver !== undefined) return byPropertyKey(r);
    return whereIndex(b, instr, site.key, (index) => (s) => access({ index }, s), byPropertyKey, r, resultType);
  };
  return {
    operation,
    resultType,
    missing: () => undefined,
    // V8's message names the key: a primitive's string. An object's or a function's is V8's own rendering of it
    // (`#<Object>`, a source text, or nothing), which the realm lacks, so (#8577) the message leaves it out. The key
    // is not converted: the base throws first.
    nullish: (receiver, r, throwTypeError) => {
      if (deleting) return throwTypeError(TO_OBJECT, r);
      const verb = writing ? "set" : "read";
      if (wellKnown === "iterator") {
        const description = "Symbol(Symbol.iterator)";
        if (writing) return throwTypeError({ access: "set", kind: receiver, name: description }, r);
        const base = receiver === "null" ? "object null" : receiver;
        return throwTypeError(`${base} is not iterable (cannot read property ${description})`, r);
      }
      const byKey = (kind: CarrierKind, s: IrValueId): IrInstr[] => {
        const arm = MEMBER_ACCESS_ARM[kind];
        if (arm === "object" || arm === "function") return throwTypeError(unnamedAccessError(verb, receiver), s);
        const [narrowed, key] = narrowedTo(b, site.key, kind);
        const [text, name] = [b.fresh(), b.fresh()];
        return [
          narrowed,
          ...(kind === "symbol" ? symbolDescriptiveString(b, instr, key, text) : b.stringOf(instr, key, text)),
          carried(text, name),
          ...throwTypeError({ access: verb, kind: receiver, name }, s),
        ];
      };
      return b.kindChain(instr, site.key, r, byKey, b.kindsOf(site.key), resultType);
    },
    unread,
    object: (r, abort, throwTypeError) => keyed("object", r, throwTypeError, abort),
    function: (r, throwTypeError, abort) => keyed("function", r, throwTypeError, abort),
    primitive: (kind, r, throwTypeError) => {
      const abort: Arm = (s) => b.abort(instr, `${operation} of ${article(kind)}`, s);
      if (mode.kind === "delete") return [...abort(b.fresh()), unread(r)];
      return mode.kind === "read"
        ? computedPrimitiveRead(b, site, kind, abort, r)
        : computedPrimitiveWrite(b, { ...site, mode }, kind, throwTypeError, abort, r);
    },
  };
}

/** `value`, whose kind a test found to be `kind`, as a value that holds that kind alone. */
function narrowedTo(b: MemberAccessBuilders, value: IrValueId, kind: CarrierKind): readonly [IrInstr, IrValueId] {
  const narrowed = b.fresh();
  b.kinds.learn(narrowed, [kind]);
  return [carried(value, narrowed), narrowed];
}

/** The access by the converted `key`: `bySymbol` where it is a Symbol, else `byString`. */
function byConvertedKey(
  b: MemberAccessBuilders,
  instr: IrInstr,
  key: IrValueId,
  bySymbol: Arm,
  byString: Arm,
  resultType: IrType,
): Arm {
  return (r) => b.splitKinds(instr, key, isSymbolKind, bySymbol, () => byString, r, resultType);
}

/**
 * The read of a computed key off a primitive of `kind`: (#7693, #7350 B3c) a string's own indices and `length`, else
 * [[Get]] on the primitive's prototype with the primitive as `this`. `abort` where the program does not hold that
 * prototype, which may have the key.
 */
function computedPrimitiveRead(
  b: MemberAccessBuilders,
  site: MemberSite,
  kind: CarrierKind,
  abort: Arm,
  result: IrValueId,
): IrInstr[] {
  const { instr, recv } = site;
  const prototype = heldPrototype(b, kind);
  const wellKnown = wellKnownKeyOf(b, site);
  const key = wellKnown === undefined ? b.fresh() : site.key;
  const inherited: Arm = (r) => {
    if (site.guarded) return [b.intrinsic(instr, "js.value.undefined", [], r)];
    if (kind !== "string" && prototype === undefined) return abort(r);
    return primitivePinnedGet(b, { instr, recv, key }, kind, UNPINNED_KEY, abort, r);
  };
  const byString: Arm = (r) => (kind === "string" ? stringKeyRead(b, instr, recv, key, inherited, r) : inherited(r));
  // (#8129) A Symbol key: [[Get]] on the prototype's chain, as an object's Symbol key reads it.
  const bySymbol: Arm = (r) => {
    if (prototype === undefined) return abort(r);
    const base = b.fresh();
    const get: Arm = (s) => [realmCall("js.object.get", [base, key, recv], s)];
    const aborted: Abort = (reason, s) => b.abort(instr, reason, s);
    const access = { ...site, recv: base, key };
    return [...b.realmIntrinsic(prototype, base), ...accessSymbolKey(b, access, wellKnown, r, b.carrier, get, aborted)];
  };
  if (wellKnown !== undefined) return bySymbol(result);
  // A Number's string names no built-in member, so the read needs no abort.
  const byNumber: Arm = (r) => {
    const [narrowed, number] = narrowedTo(b, site.key, "number");
    const read = (name: IrValueId, s: IrValueId) =>
      primitiveRead(b, instr, { recv, key: name, kind, name: undefined }, s);
    if (kind === "string") return [narrowed, ...stringNumberRead(b, instr, recv, number, read, r)];
    const name = b.fresh();
    return [narrowed, ...b.propertyKeyOf(instr, number, name), ...read(name, r)];
  };
  const byKey =
    (held: readonly CarrierKind[]): Arm =>
    (r) => [
      ...b.propertyKeyOf(instr, site.key, key, held),
      ...byConvertedKey(b, instr, key, bySymbol, byString, b.carrier)(r),
    ];
  return b.splitKinds(instr, site.key, (held) => held === "number", byNumber, byKey, result, b.carrier);
}

/**
 * (#9136) The write of a computed key to a primitive of `kind` (§6.2.5.6): a setter on its prototype's chain runs with
 * the primitive as `this`; every other key is refused, a string's own ones as read only. A setter the realm left out
 * (`__proto__`'s) is the abort. So is a key the root holds where the program does not hold the primitive's prototype:
 * that may have a property that hides it.
 */
function computedPrimitiveWrite(
  b: MemberAccessBuilders,
  site: SiteOf<"write">,
  kind: CarrierKind,
  throwTypeError: ThrowTypeError,
  abort: Arm,
  result: IrValueId,
): IrInstr[] {
  const { instr, recv, mode } = site;
  const prototype = primitiveBase(b, kind);
  const wellKnown = wellKnownKeyOf(b, site);
  const base = b.fresh();
  const key = wellKnown === undefined ? b.fresh() : site.key;
  const refused =
    (access: "assign" | "create", name: IrValueId): Arm =>
    (r) =>
      mode.failure === "throw"
        ? throwTypeError({ access, kind, name }, r)
        : [b.intrinsic(instr, "js.value.undefined", [], r)];
  const inherited =
    (name: IrValueId): Arm =>
    (r) => {
      const absent = refused("create", name);
      if (prototype === undefined) return absent(r);
      if (prototype === heldPrototype(b, kind)) return primitiveSet(b, site, base, key, absent, r);
      const hidden = b.fresh();
      return [realmCall("js.object.has", [base, key], hidden), b.branch(hidden, abort, absent, r, b.carrier)];
    };
  const bySymbol: Arm = (r) => {
    const [text, name] = [b.fresh(), b.fresh()];
    const set = inherited(name);
    const aborted: Abort = (reason, s) => b.abort(instr, reason, s);
    return [
      ...symbolDescriptiveString(b, instr, key, text),
      carried(text, name),
      ...(prototype === undefined
        ? set(r)
        : accessSymbolKey(b, { ...site, recv: base, key }, wellKnown, r, b.carrier, set, aborted)),
    ];
  };
  // Without a prototype in the program's reach, `__proto__`'s is the one setter of the realm.
  const named: Arm = (r) => {
    if (site.guarded) return refused("create", key)(r);
    return prototype === undefined
      ? byLiteral(b, instr, key, [["__proto__", abort]], inherited(key), b.carrier)(r)
      : unlessUnpinned(b, base, key, "write", inherited(key), abort, r, b.carrier);
  };
  const byString: Arm = (r) =>
    kind === "string" ? stringKeyWrite(b, instr, recv, key, refused("assign", key), named, r) : named(r);
  const reached = prototype === undefined ? [] : b.realmIntrinsic(prototype, base);
  if (wellKnown !== undefined) return [...reached, ...bySymbol(result)];
  return [
    ...reached,
    ...b.propertyKeyOf(instr, site.key, key, b.kindsOf(site.key)),
    ...byConvertedKey(b, instr, key, bySymbol, byString, b.carrier)(result),
  ];
}

/** OrdinarySet of `key` on `base`, the object a primitive receiver writes through: a setter's call, else `absent`. */
function primitiveSet(
  b: MemberAccessBuilders,
  { instr, recv, mode }: SiteOf<"write">,
  base: IrValueId,
  key: IrValueId,
  absent: Arm,
  result: IrValueId,
): IrInstr[] {
  const called = b.fresh();
  return [
    realmCall("js.object.set-primitive", [base, key, mode.value, recv], called),
    b.branch(called, (r) => [b.intrinsic(instr, "js.value.undefined", [], r)], absent, result, b.carrier),
  ];
}

/**
 * (#7934) The access by a Symbol key: the well-known `name`, or one known only at run time. A projected built-in
 * object omits its own well-known-symbol properties (`unheldSymbolKeyOwners`: an Array or String prototype's default
 * iterator): a descriptor above one cannot answer a read or intercept a write, and own properties on the receiver
 * remain usable. (#8541) A key known only at run time is compared with the symbols an owner omits.
 */
export function accessSymbolKey(
  b: MemberAccessBuilders,
  site: MemberSite,
  name: WellKnownSymbolName | undefined,
  result: IrValueId,
  resultType: IrType,
  ordinary: (result: IrValueId) => IrInstr[],
  abort: Abort,
): IrInstr[] {
  const owners = name === undefined ? omittedSymbols(b) : (b.unheldSymbolKeys.get(name) ?? []).map((id) => ({ id }));
  const spelled = name === undefined ? "a Symbol key known only at run time" : `Symbol.${name}`;
  const unresolved = unmodelledKeyPath(b, site.instr, site.recv, site.key, site.mode.kind === "write");
  return [
    ...readSpelledValues(b, b.spelledValues, b.objects, name),
    ...unresolved.instrs,
    b.branch(
      unresolved.unmodelled,
      (r) => abort(`${name === undefined ? "a Symbol" : `a ${spelled}`} key reaches an unmodelled builtin object`, r),
      unheldOwnersGuard(b, site, spelled, owners, resultType, ordinary, abort),
      result,
      resultType,
    ),
  ];
}

/**
 * A built-in object `id` whose own property under the access's Symbol key the realm left out; `omits` where the key is
 * known only at run time: the symbols it left out there.
 */
interface UnheldOwner {
  readonly id: string;
  readonly omits?: readonly WellKnownSymbolName[];
}

/** Every object that leaves out a well-known symbol's property, with the symbols it leaves out. */
function omittedSymbols(b: MemberAccessBuilders): readonly UnheldOwner[] {
  const entries = [...b.unheldSymbolKeys];
  return [...new Set(entries.flatMap(([, ids]) => ids))].map((id) => ({
    id,
    omits: entries.filter(([, ids]) => ids.includes(id)).map(([name]) => name),
  }));
}

/** Whether the Symbol `key` is one of `names`, into the Boolean `result`. */
const isOneOfSymbols =
  (b: MemberAccessBuilders, instr: IrInstr, key: IrValueId, names: readonly WellKnownSymbolName[]): Arm =>
  (result) =>
    names.reduceRight<Arm>(
      (otherwise, name) => (r) => {
        const [symbol, same] = [b.fresh(), b.fresh()];
        return [
          ...wellKnownSymbol(b, name, symbol),
          b.intrinsic(instr, "js.value.strict_eq", [key, symbol], same),
          b.branch(same, (s) => [booleanConst(true, s)], otherwise, r, BOOLEAN),
        ];
      },
      (r) => [booleanConst(false, r)],
    )(result);

/** `test` where `condition` holds, else false. */
const onlyFor =
  (b: MemberAccessBuilders, condition: Arm, test: Arm): Arm =>
  (result) => {
    const holds = b.fresh();
    return [...condition(holds), b.branch(holds, test, (r) => [booleanConst(false, r)], result, BOOLEAN)];
  };

/**
 * {@link accessSymbolKey} past its identity-only walk: `ordinary`, unless the walk from the receiver reaches one of
 * `owners` before an own `key`, where the realm left out the property `spelled` names.
 */
function unheldOwnersGuard(
  b: MemberAccessBuilders,
  { instr, recv, key, mode }: MemberSite,
  spelled: string,
  owners: readonly UnheldOwner[],
  resultType: IrType,
  ordinary: Arm,
  abort: Abort,
): Arm {
  return owners.reduceRight<Arm>(
    (otherwise, { id, omits }) =>
      (s) => {
        const reaches: Arm = (out) => keyPathReaches(b, recv, id, key, out);
        const missing = (out: IrValueId) => abort(`the realm does not hold ${id}[${spelled}]`, out);
        const unheld = (out: IrValueId) => {
          if (mode.kind !== "write") return missing(out);
          // A writable inherited iterator permits a new own property. If a projected property above
          // the missing descriptor would intercept [[Set]], the ordinary kernel cannot perform that write.
          const [proto, same, found] = [b.fresh(), b.fresh(), b.fresh()];
          return [
            ...b.realmIntrinsic(id, proto),
            b.intrinsic(instr, "js.value.strict_eq", [recv, proto], same),
            b.branch(
              same,
              missing,
              (t) => [
                realmCall("js.object.has", [recv, key], found),
                b.branch(found, missing, ordinary, t, resultType),
              ],
              out,
              resultType,
            ),
          ];
        };
        const answers = b.fresh();
        // Few keys are one of these symbols, and to compare costs less than the walk.
        const left = omits === undefined ? reaches : onlyFor(b, isOneOfSymbols(b, instr, key, omits), reaches);
        return [...left(answers), b.branch(answers, unheld, otherwise, s, resultType)];
      },
    ordinary,
  );
}

/**
 * [[Get]] of the well-known Symbol `name`, which `key` holds, off the object `recv` that is no Proxy. (#9590) Most hold it
 * themselves or on their prototype, which one operation answers; `unknown` is the abort of a walk through an
 * identity-only object.
 */
export function wellKnownSymbolGet(
  b: MemberAccessBuilders,
  instr: IrInstr,
  recv: IrValueId,
  name: WellKnownSymbolName,
  key: IrValueId,
  unknown: string,
): Arm {
  const site: MemberSite = { instr, recv, key, mode: { kind: "read", receiver: recv } };
  const get: Arm = (r) => [realmCall("js.object.get", [recv, key, recv], r)];
  const owners = (b.unheldSymbolKeys.get(name) ?? []).map((id) => ({ id }));
  const abort: Abort = (reason, r) => b.abort(instr, reason, r);
  const held = unheldOwnersGuard(b, site, `Symbol.${name}`, owners, b.carrier, get, abort);
  const whole: Arm = (r) => {
    const path = unmodelledKeyPath(b, instr, recv, key, false);
    return [...path.instrs, b.branch(path.unmodelled, (s) => abort(unknown, s), held, r, b.carrier)];
  };
  // A member the realm left out would answer before what the prototype holds.
  if (owners.length > 0) return whole;
  return (r) => {
    const [near, miss] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.try-read-symbol-method", [recv, key], near),
      { kind: "unary", op: "ref.is_null", rand: near, result: miss, resultType: BOOLEAN },
      b.branch(miss, whole, (s) => [carried(near, s)], r, b.carrier),
    ];
  };
}
