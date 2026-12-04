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
 * and a write meeting a key on it is the run-time abort (§10.1.9.2 step 2.b, a setter's call, is #7350 B3b-2). A
 * String object's index keys are virtual and the realm lacks them (#7350 B3c). An index access on a nonempty
 * String wrapper is the run-time abort.
 */
import type { IntrinsicId } from "../core/intrinsics.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  BUILTIN_REACHABLE_KEYS,
  FAMILY_PROTOTYPE_OF_PRIMITIVE,
  functionPrototypeHolds,
  primitivePrototypeMethod,
  primitivePrototypeName,
  identityOnlyKeyRefusal,
  OBJECT_PROTOTYPE_ACCESSOR_KEYS,
  isArrayIndexKey,
  nativeObjectPrototypeMethod,
  OBJECT_FAMILY_ROOT_KEYS,
  OBJECT_PROTOTYPE_ID,
  objectPrototypeMethodId,
  provesConstructorOwnMiss,
  realmStringKeys,
  WRAPPER_OF_PRIMITIVE,
} from "./builtin-prototype-keys.js";
import type { NativeWrapperConstructor } from "../../runtime/contracts/native-realm-catalog.js";
import { MEMBER_ACCESS_ARM, article, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, booleanConst } from "./dynamic-value-chains.js";
import {
  TO_OBJECT,
  accessFunctionArguments,
  realmCall,
  realmConstructorOf,
  stringObjectHasIndices,
  typeErrorOf,
  typeErrorThen,
  type RealmErrorBuilders,
} from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import { carried, F64 } from "./dynamic-value-types.js";
import type { ChainBuilders, KnownKinds } from "./dynamic-value-chains.js";

/** One of the program's conversions of a dynamic value (`conversionBuilders`). */
type Conversion = (instr: IrInstr, value: IrValueId, result: IrValueId) => IrInstr[];

/** The legalization builders a member access is written with. */
export interface MemberAccessBuilders
  extends RealmErrorBuilders, Pick<ChainBuilders, "anyKind" | "selectorCall" | "framed"> {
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
  /** (#7561) The wrapper kinds whose prototype the program can obtain (`ProgramObjects.wrappers`). */
  readonly wrappers: ReadonlySet<NativeWrapperConstructor>;
  /** (#7732) The program can obtain %BigInt.prototype% (`ProgramObjects.bigintPrototype`). */
  readonly bigintPrototype: boolean;
  /** (#7579) The program's ToString and ToNumber, and the kinds a computed key's arm narrows. */
  readonly stringOf: Conversion;
  readonly toNumber: Conversion;
  readonly kinds: Pick<KnownKinds, "learn">;
  readonly concat: (lhs: IrValueId, rhs: IrValueId, result: IrValueId) => IrInstr;
  /** (#7574) The program can obtain the realm's root, `Object.prototype` (it holds the Object family). */
  readonly root: boolean;
  /** (#7557) The program can obtain `Function.prototype` (it holds the Function family). */
  readonly functionPrototype: boolean;
  /** Held prototype objects whose built-in iterator descriptor the realm omits. */
  readonly iteratorPrototypes?: readonly string[];
  readonly branch: (
    cond: IrValueId,
    then: (result: IrValueId) => IrInstr[],
    else_: (result: IrValueId) => IrInstr[],
    result: IrValueId,
    resultType?: IrType,
  ) => IrInstr;
  readonly kindChain: (
    instr: IrInstr,
    value: IrValueId,
    result: IrValueId,
    arm: (kind: CarrierKind, result: IrValueId) => IrInstr[],
    kinds: readonly CarrierKind[],
    resultType: IrType,
  ) => IrInstr[];
}

type MemberGet = Extract<IrInstr, { kind: "dyn.member_get" }>;
type MemberSet = Extract<IrInstr, { kind: "dyn.member_set" }>;
type Call = Extract<IrInstr, { kind: "call" }>;

/**
 * The access an instruction makes: the instruction (its run-time abort and chain are its), the once-evaluated receiver
 * and key, and the name a computed-key refusal gives it.
 */
interface MemberSite {
  readonly instr: IrInstr;
  readonly recv: IrValueId;
  readonly key: IrValueId;
  readonly label: string;
}
const memberSite = (instr: MemberGet | MemberSet): MemberSite => ({
  instr,
  recv: instr.recv,
  key: instr.key,
  label: instr.kind,
});

/** A thrown TypeError with `message` (`typeError`), the arm's unread answer into `result`. */
type ThrowTypeError = (message: string, result: IrValueId) => IrInstr[];
/** The run-time abort with its (#7486) reason, the access's unread answer into `result`. */
type Abort = (reason: string, result: IrValueId) => IrInstr[];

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

/** (#7561) The string a constant call argument holds: a once-boxed constant, or its carrier. */
export function constantArgumentOf(definitions: ReadonlyMap<IrValueId, IrInstr>, value: IrValueId): string | undefined {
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

/**
 * The access's constant key, if it has one: a once-boxed string, or (#7352) a once-boxed number constant as its
 * canonical string (Number::toString, the compiler's own, as the program's ToString of a computed number key), which
 * is then the key the access reads. (#7350 B3a) A key the receiver, a pristine realm constructor the catalog models
 * only as an identity, has not modelled refuses by name unless the catalog proves that a read can walk past its own
 * properties.
 */
function constantKey(
  b: MemberAccessBuilders,
  site: MemberSite,
): { readonly name: string; readonly prelude: IrInstr[]; readonly key: IrValueId } | undefined {
  const box = b.definitions.get(site.key);
  const number = box?.kind === "box" ? b.definitions.get(box.value) : undefined;
  const canonical = number?.kind === "const" && number.value.kind === "f64" ? String(number.value.value) : undefined;
  const name = constantKeyOf(b.definitions, site.key) ?? canonical;
  if (name === undefined) return undefined;
  const ctor = realmConstructorOf(site.recv, b.definitions);
  if (ctor !== undefined && !(site.instr.kind === "dyn.member_get" && provesConstructorOwnMiss(ctor.id, name))) {
    const miss = identityOnlyKeyRefusal(ctor, name);
    if (miss !== undefined) gap(miss);
  }
  if (canonical === undefined) return { name, prelude: [], key: site.key };
  const [text, key] = [b.fresh(), b.fresh()];
  return { name, prelude: [b.text(name, text), carried(text, key)], key };
}

/**
 * (#7561) The wrapper prototype a primitive of `kind` reads through, where the program can obtain it, or (#7732) the
 * family prototype of a BigInt, where the program reads `BigInt.prototype`.
 */
function heldPrototype(b: MemberAccessBuilders, kind: CarrierKind): string | undefined {
  const wrapper = WRAPPER_OF_PRIMITIVE[kind as keyof typeof WRAPPER_OF_PRIMITIVE];
  if (wrapper !== undefined) return b.wrappers.has(wrapper) ? `%${wrapper}.prototype%` : undefined;
  return kind === "bigint" && b.bigintPrototype ? FAMILY_PROTOTYPE_OF_PRIMITIVE.bigint : undefined;
}

/**
 * The realm object a primitive of `kind` reads and writes through: its wrapper prototype ({@link heldPrototype}), else
 * (#7574) the root where the program can obtain it (a key outside the wrapper prototype is the root's).
 */
const primitiveBase = (b: MemberAccessBuilders, kind: CarrierKind): string | undefined =>
  heldPrototype(b, kind) ?? (b.root ? OBJECT_PROTOTYPE_ID : undefined);

/** Ordinary lookup is valid when the receiver has no virtual String-wrapper indices. */
function guardStringObjectIndices(
  b: MemberAccessBuilders,
  { instr, recv }: MemberSite,
  { operation, resultType }: Pick<Access, "operation" | "resultType">,
  name: string | undefined,
  result: IrValueId,
  abort: Abort,
  ordinary: (result: IrValueId) => IrInstr[],
): IrInstr[] {
  if (!b.wrappers.has("String") || (name !== undefined && !isArrayIndexKey(name))) return ordinary(result);
  const indexed = b.fresh();
  return [
    ...stringObjectHasIndices(b, instr, recv, indexed),
    b.branch(
      indexed,
      (r) => abort(`${operation} of an object that may be a String object: needs its index properties`, r),
      ordinary,
      result,
      resultType,
    ),
  ];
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
 * cannot answer for ANY kind the receiver may hold refuses at compile time, in one form: the access, the receiver (its
 * kind, or the kinds it may be), and what is missing, e.g. "member read 'toFixed' of a value that may be a number
 * needs Number.prototype's properties". Where some kind answers, the arm of each kind that cannot is the run-time
 * abort `js.value.unsupported`: which kind the value holds is known only then, and the abort ends the program
 * uncatchably rather than answer wrong.
 */
function memberAccess(b: MemberAccessBuilders, site: MemberSite, access: Access, result: IrValueId): IrInstr[] {
  const kinds = b.kindsOf(site.recv);
  const refused = kinds.filter((kind) => access.missing(kind) !== undefined);
  if (refused.length === kinds.length) gap(refusal(access, kinds));
  // Neither the TypeError nor the abort completes; the access's unread answer only gives the arm its value.
  const throwTypeError: ThrowTypeError = (message, r) => typeErrorThen(b, message, access.unread(r));
  const abort: Abort = (reason, r) => [...b.abort(site.instr, reason, b.fresh()), access.unread(r)];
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
    }
  };
  return b.kindChain(site.instr, site.recv, result, arm, kinds, access.resultType);
}

/** A string's own `length` and indexed characters, which come with arrays (#7352). */
const stringOwnKey = (kind: CarrierKind, name: string): string | undefined =>
  kind === "string" && (name === "length" || isArrayIndexKey(name)) ? "its own length and index properties" : undefined;

/**
 * (#7354 G1) The keys V8 gives an error or an Error constructor that the specification does not: `stack` (an own
 * accessor of every error), `captureStackTrace`, `stackTraceLimit`, `prepareStackTrace`. Where a value may be an
 * error a read of one refuses by name: the realm answers the specification (absent), the engine the test runs
 * beside answers V8's, and neither answer may pass for the other.
 */
const V8_ERROR_KEYS: ReadonlySet<string> = new Set([
  "stack",
  "captureStackTrace",
  "stackTraceLimit",
  "prepareStackTrace",
]);

/** The read of the instruction's key off its once-evaluated receiver into `result`. */
export function dynamicMemberRead(b: MemberAccessBuilders, member: MemberGet, result: IrValueId): IrInstr[] {
  const site = memberSite(member);
  const constant = constantKey(b, site);
  if (constant === undefined) return memberAccess(b, site, computedAccess(b, site), result);
  return [...constant.prelude, ...constantRead(b, { ...member, key: constant.key }, constant.name, result)];
}

/** The read of the constant key `name`. */
function constantRead(b: MemberAccessBuilders, instr: MemberGet, name: string, result: IrValueId): IrInstr[] {
  // (#7561) A wrapper constructor's, (#7352) Array's, (#7574) Object's or (#7557) Function's `prototype` is read only
  // and non-configurable: the realm's prototype object.
  const ctor = realmConstructorOf(instr.recv, b.definitions);
  const heldFamilyPrototype =
    ctor?.family === "array" ||
    ctor?.family === "date" ||
    ctor?.family === "object" ||
    ctor?.family === "function" ||
    ctor?.family === "bigint" ||
    (ctor?.family === "wrapper" && b.wrappers.has(ctor.name));
  if (name === "prototype" && heldFamilyPrototype) return b.realmIntrinsic(`%${ctor.name}.prototype%`, result);
  // (#7354 P1) A method the realm's Object.prototype holds: an object's or a function's read finds it through the
  // realm's [[Get]]; a primitive's wrapper prototype lacks it, and no program can change one (M1), so its read answers
  // Object.prototype's own. The value is a function object, so the function kind must be admitted.
  const method = nativeObjectPrototypeMethod(name);
  if (method !== undefined && !b.admitted.includes("function"))
    gap(`member read '${name}' in a program that creates no function value`);
  if (b.errors && V8_ERROR_KEYS.has(name))
    gap(`member read '${name}' (V8's own error property) where a value may be an error`);
  // (#7354 C2) [[Get]] on the chain from `base`: a key Object.prototype holds is found by `js.object.has` only on the
  // object's own or source-built chain, which [[Get]] answers exactly; a miss means the answer is Object.prototype's,
  // which the realm lacks ((#7354 P1) but for the methods it holds, which [[Get]] finds there, and (#7574) the keys the
  // root holds where the program can obtain it, which the pin rule holds for every constant key that names one).
  // (#7732) `prototype`: the held prototype a primitive reads through, which may own the key the realm lacks itself.
  const objectRead = (base: IrValueId, kind: CarrierKind, r: IrValueId, abort: Abort, prototype?: string) => {
    const get = (s: IrValueId) => [realmCall("js.object.get", [base, instr.key, instr.recv], s)];
    if (!BUILTIN_REACHABLE_KEYS.object.has(name) || (b.root && OBJECT_FAMILY_ROOT_KEYS.has(name))) return get(r);
    const found = b.fresh();
    const owner =
      prototype !== undefined && realmStringKeys(prototype).has(name) ? prototype.slice(1, -1) : "Object.prototype";
    const absent = (s: IrValueId) =>
      abort(`member read '${name}' of ${article(kind)} without it: ${owner}'s own, which the realm lacks`, s);
    return [realmCall("js.object.has", [base, instr.key], found), b.branch(found, get, absent, r, b.carrier)];
  };
  /**
   * A primitive's read of a key its unobtainable prototype lacks: Object.prototype's method, or else absent; (#7732) a
   * method of BigInt.prototype the realm holds is that method, which no program can change without the prototype.
   */
  const inherited = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    const own = primitivePrototypeMethod(kind, name);
    if (own !== undefined) return b.realmIntrinsic(own, r);
    return method !== undefined
      ? b.realmIntrinsic(objectPrototypeMethodId(method), r)
      : [b.intrinsic(instr, "js.value.undefined", [], r)];
  };
  const access: Access = {
    operation: `member read '${name}'`,
    resultType: b.carrier,
    missing: (kind) => {
      // (#7354 C2) An object's data keys of Object.prototype are answered where the object's own or source-built chain
      // holds them (the object arm); only the accessor would run code the realm lacks.
      if (kind === "object")
        return OBJECT_PROTOTYPE_ACCESSOR_KEYS.has(name) ? "Object.prototype's accessor" : undefined;
      if (kind === "function")
        return BUILTIN_REACHABLE_KEYS.function.has(name) && !functionPrototypeHolds(name, b.functionPrototype)
          ? "Function.prototype's properties"
          : undefined;
      if (MEMBER_ACCESS_ARM[kind] !== "primitive" || (kind === "string" && name === "length")) return undefined;
      const reachable = BUILTIN_REACHABLE_KEYS[kind as keyof typeof BUILTIN_REACHABLE_KEYS];
      return (
        stringOwnKey(kind, name) ??
        (reachable.has(name) &&
        heldPrototype(b, kind) === undefined &&
        primitivePrototypeMethod(kind, name) === undefined
          ? `${primitivePrototypeName(kind)}'s properties`
          : undefined)
      );
    },
    nullish: (kind, r, throwTypeError) => throwTypeError(`Cannot read properties of ${kind} (reading '${name}')`, r),
    unread: (r) => b.intrinsic(instr, "js.value.undefined", [], r),
    object: (r, abort) =>
      guardStringObjectIndices(b, memberSite(instr), access, name, r, abort, (s) =>
        objectRead(instr.recv, "object", s, abort),
      ),
    function: (r, _throwTypeError, abort) =>
      accessFunctionArguments(
        b,
        instr.recv,
        name,
        r,
        (s) => [realmCall("js.object.get", [instr.recv, instr.key, instr.recv], s)],
        abort,
      ),
    // (#7561) [[Get]] on the held prototype, with the primitive as receiver.
    primitive: (kind, r) => {
      if (kind === "string" && name === "length") {
        const text = b.fresh();
        const length = b.fresh();
        return [
          b.intrinsic(instr, "js.value.as_string", [instr.recv], text),
          { kind: "string.len", value: text, result: length, resultType: F64 },
          b.intrinsic(instr, "js.number.box", [length], r),
        ];
      }
      const prototype = primitiveBase(b, kind);
      if (prototype === undefined || (heldPrototype(b, kind) === undefined && primitivePrototypeMethod(kind, name)))
        return inherited(kind, r);
      const base = b.fresh();
      return [
        ...b.realmIntrinsic(prototype, base),
        ...objectRead(base, kind, r, (reason, s) => b.abort(instr, reason, s), prototype),
      ];
    },
  };
  return memberAccess(b, memberSite(instr), access, result);
}

/**
 * (#7354 O3) The write of the instruction's value to its key on its once-evaluated receiver, its OrdinarySet answer
 * into a value no code reads. A primitive's wrapper answers `false` for every key but an accessor's: the pristine
 * prototypes' other properties are data properties, read only or set on the receiver, which is no object. PutValue
 * ignores that failure in sloppy code and throws a TypeError in strict code. (#7354 M1, C6) An accessor key
 * (`__proto__`) calls its setter instead, which answers `undefined` for a primitive `this` in strict code too
 * (§10.1.9.2, §B.2.2.1.2), so it refuses by name until the realm holds the accessor.
 */
export function dynamicMemberWrite(b: MemberAccessBuilders, member: MemberSet): IrInstr[] {
  const site = memberSite(member);
  const constant = constantKey(b, site);
  if (constant === undefined) return memberAccess(b, site, computedAccess(b, site), b.fresh());
  return [...constant.prelude, ...constantWrite(b, { ...member, key: constant.key }, constant.name)];
}

/**
 * (#7354 F1b, O1) PutValue of the instruction's value under `key` through OrdinarySet, into the unread `result`.
 * OrdinarySet answers `false` for a read-only data property (a function's own `length` and `name`, one
 * `Object.defineProperty` made read only, an inherited one, (#7352) an index past an array's read-only `length`) and a
 * setter-less accessor: PutValue ignores that in sloppy code and throws a TypeError with `message` in strict code.
 */
function putValue(
  b: MemberAccessBuilders,
  instr: MemberSet,
  key: IrValueId,
  message: string,
  result: IrValueId,
  throwTypeError: ThrowTypeError,
): IrInstr[] {
  const ok = b.fresh();
  const write = realmCall("js.object.set", [instr.recv, key, instr.value, instr.recv], ok);
  const unread = (r: IrValueId): IrInstr => b.intrinsic(instr, "js.value.undefined", [], r);
  if (instr.sloppy === true) return [write, unread(result)];
  return [
    write,
    b.branch(
      ok,
      (r) => [unread(r)],
      (r) => throwTypeError(message, r),
      result,
      b.carrier,
    ),
  ];
}

/** The write of the constant key `name`. */
function constantWrite(b: MemberAccessBuilders, instr: MemberSet, name: string): IrInstr[] {
  const unread = (r: IrValueId): IrInstr => b.intrinsic(instr, "js.value.undefined", [], r);
  const put = (kind: "object" | "function", r: IrValueId, throwTypeError: ThrowTypeError): IrInstr[] =>
    putValue(b, instr, instr.key, `Cannot assign to read only property '${name}' of ${kind}`, r, throwTypeError);
  const access: Access = {
    operation: `member write '${name}'`,
    resultType: b.carrier,
    // (#7354 F1, D4) Every key Object.prototype holds but its accessor is a writable data property, so OrdinarySet
    // creates an own property on the receiver (§10.1.9.2 step 2), as for an absent key; only an accessor's setter
    // would run code the realm lacks: Object.prototype's. (#7489) A function's `caller` is the realm's: a sloppy
    // function's own read-only one, else Function.prototype's %ThrowTypeError% setter.
    missing: (kind) => {
      return MEMBER_ACCESS_ARM[kind] !== "type-error" && OBJECT_PROTOTYPE_ACCESSOR_KEYS.has(name)
        ? "Object.prototype's accessor"
        : undefined;
    },
    nullish: (kind, r, throwTypeError) => throwTypeError(`Cannot set properties of ${kind} (setting '${name}')`, r),
    unread,
    object: (r, abort, throwTypeError) =>
      guardStringObjectIndices(b, memberSite(instr), access, name, r, abort, (s) => put("object", s, throwTypeError)),
    function: (r, throwTypeError, abort) =>
      accessFunctionArguments(b, instr.recv, name, r, (s) => put("function", s, throwTypeError), abort),
    primitive: (kind, r, throwTypeError) => {
      const absent = (s: IrValueId) =>
        instr.sloppy === true ? [unread(s)] : throwTypeError(`Cannot create property '${name}' on ${kind}`, s);
      const prototype = primitiveBase(b, kind);
      if (prototype === undefined) return absent(r);
      // (#7561) A key on the held prototype's chain may be a setter or read only (#7350 B3b-2): the run-time abort.
      const [base, found] = [b.fresh(), b.fresh()];
      const held = (s: IrValueId) =>
        b.abort(instr, `${access.operation} of ${article(kind)} whose prototype chain holds the key`, s);
      return [
        ...b.realmIntrinsic(prototype, base),
        realmCall("js.object.has", [base, instr.key], found),
        b.branch(found, held, absent, r, b.carrier),
      ];
    },
  };
  return memberAccess(b, memberSite(instr), access, b.fresh());
}

/**
 * (#7471) `delete <recv>.<key>` (§13.5.1.2): the [[Delete]] of the key on the call's once-evaluated receiver, its
 * Boolean into the call's result. An object's or a function's is the realm's OrdinaryDelete; in strict code a `false`
 * answer is a TypeError. A number's or a Boolean's wrapper owns no property, and a string's owns only its `length` and
 * indices, so every other key answers `true`. (#7489) A sloppy function's own `caller` is the realm's, so its delete is
 * OrdinaryDelete too. Deleting a function's own `arguments` remains unsupported.
 */
export function dynamicMemberDelete(b: MemberAccessBuilders, instr: Call, strict: boolean): IrInstr[] {
  const [recv, operand] = instr.args as [IrValueId, IrValueId];
  const rawSite = { instr, recv, key: operand, label: instr.target.name };
  const constant = constantKey(b, rawSite);
  if (constant === undefined) return memberAccess(b, rawSite, computedAccess(b, rawSite, strict), instr.result!);
  const { name, prelude, key } = constant;
  const site = { ...rawSite, key };
  const remove = (kind: "object" | "function", r: IrValueId, throwTypeError: ThrowTypeError) =>
    ordinaryMemberDelete(b, site, strict, `Cannot delete property '${name}' of ${kind}`, r, throwTypeError);
  const access: Access = {
    operation: `member delete '${name}'`,
    resultType: BOOLEAN,
    missing: (kind) =>
      kind === "function" && name === "arguments"
        ? "a sloppy function's own arguments object"
        : stringOwnKey(kind, name),
    nullish: (_kind, r, throwTypeError) => throwTypeError(TO_OBJECT, r),
    unread: (r) => booleanConst(false, r),
    object: (r, abort, throwTypeError) =>
      guardStringObjectIndices(b, site, access, name, r, abort, (s) => remove("object", s, throwTypeError)),
    function: (r, throwTypeError) => remove("function", r, throwTypeError),
    primitive: (_kind, r) => [booleanConst(true, r)],
  };
  return [...prelude, ...memberAccess(b, site, access, instr.result!)];
}

function ordinaryMemberDelete(
  b: MemberAccessBuilders,
  { recv, key }: MemberSite,
  strict: boolean,
  message: string,
  result: IrValueId,
  throwTypeError: ThrowTypeError,
): IrInstr[] {
  if (!strict) return [realmCall("js.object.delete", [recv, key], result)];
  const deleted = b.fresh();
  return [
    realmCall("js.object.delete", [recv, key], deleted),
    b.branch(
      deleted,
      (r) => [booleanConst(true, r)],
      (r) => throwTypeError(message, r),
      result,
      BOOLEAN,
    ),
  ];
}

/**
 * (#7579) A read, write or delete whose key is computed, over the key's kinds: a string is the key; any other value is the
 * program's ToString of it (ToPropertyKey: `"1"`, `"true"`, `"null"`, an object's ToPrimitive, which runs at the
 * access, so after a write's value and once per access of a compound, as V8 does; an array's aborts). A primitive
 * receiver is the run-time abort, and so is an object where the program can make a String object, whose index keys
 * the realm lacks.
 *
 * The realm holds a built-in object member by member (#7561's pin rule over constant keys), so a string key no use
 * spells may name a member it did not materialise (a method, an accessor, an own member of a built-in prototype the
 * key is written to): a string key the receiver's chain lacks needs a proof of absence, but for a canonical numeric
 * string (ToString(ToNumber(key)) is key), which no built-in member is named, and which a read answers as absent and
 * a write creates. A key the chain holds is answered exactly, and a primitive's string is never a member's name.
 */
function computedAccess(b: MemberAccessBuilders, site: MemberSite, strictDelete?: boolean): Access {
  const { instr, recv } = site;
  const deleting = strictDelete !== undefined;
  const resultType = deleting ? BOOLEAN : b.carrier;
  const write = instr.kind === "dyn.member_set" ? instr : undefined;
  const definition = b.definitions.get(site.key);
  const iterator =
    definition?.kind === "call" &&
    definition.target.binding.kind === "intrinsic" &&
    definition.target.binding.symbol === "js.object.symbol-iterator";
  const unread = (r: IrValueId): IrInstr =>
    deleting ? booleanConst(false, r) : b.intrinsic(instr, "js.value.undefined", [], r);
  /** The key as the one `kind` an arm of its chain holds, so a conversion of it there is that kind's alone. */
  const keyAs = (kind: CarrierKind): readonly [IrInstr, IrValueId] => {
    const key = b.fresh();
    b.kinds.learn(key, [kind]);
    return [carried(site.key, key), key];
  };
  const keyed = (
    receiver: "object" | "function",
    r: IrValueId,
    throwTypeError: ThrowTypeError,
    abort: Abort,
  ): IrInstr[] => {
    const access = (key: IrValueId, s: IrValueId): IrInstr[] => {
      if (deleting)
        return ordinaryMemberDelete(
          b,
          { ...site, key },
          strictDelete,
          `Cannot delete property of ${receiver}`,
          s,
          throwTypeError,
        );
      return write === undefined
        ? [realmCall("js.object.get", [recv, key, recv], s)]
        : putValue(b, write, key, `Cannot assign to read only property of ${receiver}`, s, throwTypeError);
    };
    if (iterator) return accessIteratorKey(b, site, r, resultType, (s) => access(site.key, s), abort);
    /** A string key with a known lookup, or a canonical numeric miss. */
    const named = (key: IrValueId, s: IrValueId): IrInstr[] => {
      const known = b.fresh();
      const absent = (t: IrValueId) =>
        canonicalNumeric(
          b,
          instr,
          key,
          (u) => (deleting || write !== undefined ? access(key, u) : [unread(u)]),
          t,
          resultType,
        );
      const readOrWrite = (t: IrValueId) => {
        if (receiver !== "function") return access(key, t);
        const [text, argumentsKey, same] = [b.fresh(), b.fresh(), b.fresh()];
        const ordinary = (u: IrValueId) => access(key, u);
        return [
          b.text("arguments", text),
          carried(text, argumentsKey),
          b.intrinsic(instr, "js.value.strict_eq", [key, argumentsKey], same),
          b.branch(
            same,
            (u) =>
              deleting
                ? abort("member delete 'arguments' of a function needs its own arguments object", u)
                : accessFunctionArguments(b, recv, "arguments", u, ordinary, abort),
            ordinary,
            t,
            resultType,
          ),
        ];
      };
      return [
        realmCall("js.object.computed-known", [recv, key], known),
        b.branch(known, readOrWrite, absent, s, resultType),
      ];
    };
    const kinds = b.kindsOf(site.key);
    if (kinds.length === 1 && kinds[0] === "string") return named(site.key, r);

    // Strings and object coercions can produce any name. Other primitives use the direct access path.
    const namedKinds = kinds.filter(
      (kind) => kind === "string" || MEMBER_ACCESS_ARM[kind] === "object" || MEMBER_ACCESS_ARM[kind] === "function",
    );
    const [text, key] = [b.fresh(), b.fresh()];
    const conversion = [...b.stringOf(instr, site.key, text), carried(text, key)];
    if (namedKinds.length === kinds.length) return [...conversion, ...named(key, r)];
    if (namedKinds.length === 0) return [...conversion, ...access(key, r)];
    const lookup = b.fresh();
    return [
      ...conversion,
      ...b.anyKind(instr, namedKinds, site.key, lookup),
      b.branch(
        lookup,
        (out) => named(key, out),
        (out) => access(key, out),
        r,
        resultType,
      ),
    ];
  };
  const operation = `member ${deleting ? "delete" : write === undefined ? "read" : "write"} with a computed key`;
  return {
    operation,
    resultType,
    missing: () => undefined,
    // V8's message names the key: a primitive's string. An object's or a function's is V8's own rendering of it
    // (`#<Object>`, a source text, or nothing), which the realm lacks.
    nullish: (receiver, r, throwTypeError) => {
      if (deleting) return throwTypeError(TO_OBJECT, r);
      const [verb, naming] = write === undefined ? ["read", "reading"] : ["set", "setting"];
      if (iterator) {
        const description = "Symbol(Symbol.iterator)";
        const message =
          write === undefined
            ? `${receiver === "null" ? "object null" : receiver} is not iterable (cannot read property ${description})`
            : `Cannot set properties of ${receiver} (setting '${description}')`;
        return throwTypeError(message, r);
      }
      const byKey = (kind: CarrierKind, s: IrValueId): IrInstr[] => {
        const arm = MEMBER_ACCESS_ARM[kind];
        if (arm === "object" || arm === "function")
          return b.abort(instr, `${operation} of ${receiver} by ${article(kind)}: its message names the key`, s);
        const [narrowed, key] = keyAs(kind);
        const [text, message] = [b.fresh(), b.fresh()];
        return [
          narrowed,
          ...b.stringOf(instr, key, text),
          ...b.framed(`Cannot ${verb} properties of ${receiver} (${naming} '`, text, "')", message),
          ...typeErrorOf(b, message),
          unread(s),
        ];
      };
      return b.kindChain(instr, site.key, r, byKey, b.kindsOf(site.key), resultType);
    },
    unread,
    object: (r, abort, throwTypeError) =>
      guardStringObjectIndices(b, site, { operation, resultType }, undefined, r, abort, (s) =>
        keyed("object", s, throwTypeError, abort),
      ),
    function: (r, throwTypeError, abort) => keyed("function", r, throwTypeError, abort),
    primitive: (kind, r, _throw) =>
      deleting
        ? [...b.abort(instr, `${operation} of ${article(kind)}`, b.fresh()), unread(r)]
        : b.abort(instr, `${operation} of ${article(kind)}`, r),
  };
}

/** A projected Array or String prototype omits its default own iterator. A descriptor above
 * it cannot answer a read or intercept a write. Own properties on the receiver remain usable. */
function accessIteratorKey(
  b: MemberAccessBuilders,
  { instr, recv, key }: MemberSite,
  result: IrValueId,
  resultType: IrType,
  ordinary: (result: IrValueId) => IrInstr[],
  abort: Abort,
): IrInstr[] {
  const prototypes = b.iteratorPrototypes ?? [];
  const guarded = prototypes.reduceRight<(s: IrValueId) => IrInstr[]>(
    (otherwise, id) => (s) => {
      const [proto, precedes] = [b.fresh(), b.fresh()];
      const missing = (out: IrValueId) => abort(`the realm does not hold ${id}[Symbol.iterator]`, out);
      const unheld = (out: IrValueId) => {
        if (instr.kind !== "dyn.member_set") return missing(out);
        // A writable inherited iterator permits a new own property. If a projected property above
        // the missing descriptor would intercept [[Set]], the ordinary kernel cannot perform that write.
        const [same, found] = [b.fresh(), b.fresh()];
        return [
          b.intrinsic(instr, "js.value.strict_eq", [recv, proto], same),
          b.branch(
            same,
            missing,
            (t) => [realmCall("js.object.has", [recv, key], found), b.branch(found, missing, ordinary, t, resultType)],
            out,
            resultType,
          ),
        ];
      };
      return [
        ...b.realmIntrinsic(id, proto),
        ...b.selectorCall("js.object.key-path-unresolved", [recv, proto, key], 0, precedes),
        b.branch(precedes, unheld, otherwise, s, resultType),
      ];
    },
    ordinary,
  );
  const [absent, unmodelled] = [b.fresh(), b.fresh()];
  return [
    b.intrinsic(instr, "js.value.undefined", [], absent),
    ...b.selectorCall(
      "js.object.key-path-unresolved",
      [recv, absent, key],
      Number(instr.kind === "dyn.member_set"),
      unmodelled,
    ),
    b.branch(
      unmodelled,
      (r) => abort("a Symbol.iterator key reaches an unmodelled builtin object", r),
      guarded,
      result,
      resultType,
    ),
  ];
}

/** The (#7486) reason of {@link canonicalNumeric}'s run-time abort. */
const UNPINNED_KEY =
  "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold";

/** `then` where the string `key` is a canonical numeric string (ToString(ToNumber(key)) is key), else the abort. */
function canonicalNumeric(
  b: MemberAccessBuilders,
  instr: IrInstr,
  key: IrValueId,
  then: (result: IrValueId) => IrInstr[],
  result: IrValueId,
  resultType: IrType,
): IrInstr[] {
  const [number, boxed, text, round, same] = [b.fresh(), b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  b.kinds.learn(boxed, ["number"]);
  return [
    ...b.toNumber(instr, key, number),
    b.intrinsic(instr, "js.number.box", [number], boxed),
    ...b.stringOf(instr, boxed, text),
    carried(text, round),
    b.intrinsic(instr, "js.value.strict_eq", [round, key], same),
    b.branch(
      same,
      then,
      (s) =>
        resultType === BOOLEAN
          ? [...b.abort(instr, UNPINNED_KEY, b.fresh()), booleanConst(false, s)]
          : b.abort(instr, UNPINNED_KEY, s),
      result,
      resultType,
    ),
  ];
}
