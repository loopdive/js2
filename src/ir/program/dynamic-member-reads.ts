// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 C2, #7561, #7693) A member read's [[Get]] once the receiver's kind is known, for `dynamic-member-access.ts`:
 * on an object's chain, and on a primitive through the realm object it reads through. A constant key and (#7693) a
 * string's computed Number key read through the same arms.
 */
import type { IrInstr, IrInstrCall, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import {
  BUILTIN_REACHABLE_KEYS,
  nativeObjectPrototypeMethod,
  OBJECT_FAMILY_ROOT_KEYS,
  OBJECT_PROTOTYPE_ID,
  objectPrototypeMethodId,
  OBJECT_OF_PRIMITIVE,
  primitivePrototypeMethod,
  realmStringKeys,
} from "./builtin-prototype-keys.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { objectOperation, sharedObjectOperation } from "./dynamic-object-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { namedKey, realmCall, TO_OBJECT, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { symbolDescription } from "./dynamic-symbol.js";
import { BOOLEAN, booleanConst, holdsObject, type Arm } from "./dynamic-value-chains.js";
import { article, IS_OBJECT, MEMBER_ACCESS_ARM, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER } from "./dynamic-value-types.js";
import { sharedCall } from "./shared-function-family.js";
import { PRIMITIVE_GET_HELPER } from "./to-primitive-variants.js";

/** The run-time abort with its (#7486) reason, the access's unread answer into `result`. */
export type Abort = (reason: string, result: IrValueId) => IrInstr[];

/** What tells the realm object a primitive reads through: the builders' own, or a program's alone. */
type PrimitiveBases = Pick<MemberAccessBuilders, "objects" | "root">;

/** (#7561) The wrapper prototype a primitive of `kind` reads through, where the program can obtain it. */
export function heldPrototype(b: Pick<PrimitiveBases, "objects">, kind: CarrierKind): string | undefined {
  const wrapper = OBJECT_OF_PRIMITIVE[kind as keyof typeof OBJECT_OF_PRIMITIVE];
  return b.objects.wrappers.has(wrapper) ? `%${wrapper}.prototype%` : undefined;
}

/**
 * (#7934) Symbol.prototype's `description` accessor read off a Symbol: the realm holds no getter for it, so where
 * the program does not reach the prototype ({@link heldPrototype}) the read is the Symbol's description itself
 * (§20.4.3.2).
 */
const isSymbolDescription = (kind: CarrierKind, name: string): boolean => kind === "symbol" && name === "description";

/**
 * Whether `primitiveRead` answers `name` off a primitive of `kind` itself, because the program does not hold the
 * wrapper prototype that has it: a lookup on any other realm object would miss it.
 */
export const readsWithoutPrototype = (b: Pick<PrimitiveBases, "objects">, kind: CarrierKind, name: string): boolean =>
  heldPrototype(b, kind) === undefined &&
  (primitivePrototypeMethod(kind, name) !== undefined || isSymbolDescription(kind, name));

/**
 * The realm object a primitive of `kind` reads and writes through: its wrapper prototype ({@link heldPrototype}), else
 * (#7574) the root where the program can obtain it (a key outside the wrapper prototype is the root's).
 */
export const primitiveBase = (b: PrimitiveBases, kind: CarrierKind): string | undefined =>
  heldPrototype(b, kind) ?? (b.root ? OBJECT_PROTOTYPE_ID : undefined);

/**
 * (#9025) Whether the one [[Get]] of a read off any kind, from {@link sharedReadBase}, answers `name` off a primitive of
 * `kind`: not where {@link primitiveRead} answers a method of a prototype that the program does not hold.
 */
export const sharesRead = (b: PrimitiveBases, kind: CarrierKind, name: string): boolean =>
  !readsWithoutPrototype(b, kind, name) &&
  (primitiveBase(b, kind) !== undefined || nativeObjectPrototypeMethod(name) === undefined);

/**
 * (#9025) The object the one [[Get]] of a read off any kind starts on for a primitive of `kind`. Where the program can
 * obtain no prototype of the primitive, no key that {@link sharesRead} admits is on its chain, so the read must miss:
 * naming the root here would bring its family into a realm that the rest of the legalization took to hold none.
 */
export function sharedReadBase(
  b: PrimitiveBases & Pick<MemberAccessBuilders, "realmIntrinsic">,
  kind: CarrierKind,
  r: IrValueId,
): IrInstr[] {
  const held = primitiveBase(b, kind);
  return held === undefined ? [realmCall("js.object.create-null", [], r)] : b.realmIntrinsic(held, r);
}

/** A [[Get]] of `key` with `recv`, a value of `kind`, as the receiver. */
interface PropertyGet {
  readonly recv: IrValueId;
  readonly key: IrValueId;
  readonly kind: CarrierKind;
  /** The key's constant; (#7693) a computed canonical numeric key has none, and names no built-in member. */
  readonly name: string | undefined;
  /** The object the lookup starts on, where it is not `recv` itself (a primitive's realm object). */
  readonly base?: IrValueId;
  /** (#7732) The realm object `base` is, which may own a key the realm lacks itself (`BigInt.prototype`'s). */
  readonly prototype?: string;
}

/**
 * A [[Get]] of `key` for `recv`'s own property, which shadows an inherited one the realm lacks ((#8812)
 * `Function.prototype`'s `valueOf`); `missing` without one. [[Get]] invokes a user-defined getter.
 */
export function readOwnBeforeInherited(
  b: MemberAccessBuilders,
  recv: IrValueId,
  key: IrValueId,
  result: IrValueId,
  missing: (s: IrValueId) => IrInstr[],
): IrInstr[] {
  const owns = b.fresh();
  return [
    ...b.selectorCall("js.object.has-own", [recv, key], 0, owns),
    b.branch(owns, (s) => [realmCall("js.object.get", [recv, key, recv], s)], missing, result, b.carrier),
  ];
}

/** [[Get]] of `key` on the realm's chain from `base`, with `recv` as receiver. */
const getByRealm =
  (base: IrValueId, key: IrValueId, recv: IrValueId): Arm =>
  (r) => [realmCall("js.object.get", [base, key, recv], r)];

/** Whether `name` is a key of Object.prototype that the realm lacks, so that a miss of [[Get]] does not prove it absent. */
const realmLacks = (b: MemberAccessBuilders, name: string | undefined): name is string =>
  name !== undefined && BUILTIN_REACHABLE_KEYS.object.has(name) && !(b.root && OBJECT_FAMILY_ROOT_KEYS.has(name));

/**
 * (#7354 C2) [[Get]] of the access's key on the chain from its base. For a key that the realm lacks see
 * {@link readOrAbort}: (#7354 P1) the methods it holds are found by [[Get]], and so are (#7574) the keys the root holds
 * where the program can obtain it, which the pin rule holds for every constant key that names one.
 */
export function objectRead(b: MemberAccessBuilders, access: PropertyGet, r: IrValueId, abort: Abort): IrInstr[] {
  const { recv, key, name, base = recv } = access;
  return realmLacks(b, name) ? readOrAbort(b, { ...access, name }, r, abort) : getByRealm(base, key, recv)(r);
}

/**
 * The read of a key that the realm lacks: `js.object.has` finds it only on the object's own or source-built chain, which
 * [[Get]] answers exactly; a miss means the answer is Object.prototype's. The abort names the key's owner: the access's
 * realm object where it owns the key.
 */
function readOrAbort(
  b: MemberAccessBuilders,
  { recv, key, kind, name, base = recv, prototype }: PropertyGet & { readonly name: string },
  r: IrValueId,
  abort: Abort,
): IrInstr[] {
  const found = b.fresh();
  const owner =
    prototype !== undefined && realmStringKeys(prototype).has(name) ? prototype.slice(1, -1) : "Object.prototype";
  const absent = (s: IrValueId) =>
    abort(`member read '${name}' of ${article(kind)} without it: ${owner}'s own, which the realm lacks`, s);
  return [
    realmCall("js.object.has", [base, key], found),
    b.branch(found, getByRealm(base, key, recv), absent, r, b.carrier),
  ];
}

/** The access of a primitive of `kind` under `key` on `base`, the realm object it reads and writes through. */
interface PrimitiveAccess extends Omit<PropertyGet, "name" | "prototype"> {
  readonly instr: IrInstr;
  readonly base: IrValueId;
}

/**
 * (#9723) `proxied` of the prototype of `base` where a program made that a proxy and `base` has no own `key`; else
 * `ordinary`, which the realm answers. (#9757) Only a base that `asked` answers true for is
 * looked at.
 */
export function whereProxyAbove(
  b: MemberAccessBuilders,
  instr: IrInstr,
  base: IrValueId,
  key: IrValueId,
  proxied: (proxy: IrValueId) => Arm,
  ordinary: Arm,
  resultType: IrType,
  asked?: Arm,
): Arm {
  const parentOf = (parent: IrValueId) => realmCall("js.object.get-prototype-of", [base], parent);
  const no: Arm = (r) => [booleanConst(false, r)];
  return (r) => {
    const [proxy, passes] = [b.fresh(), b.fresh()];
    b.kinds.learn(proxy, ["proxy"]);
    const lacksKey: Arm = (s) => {
      const own = b.fresh();
      return [
        ...b.selectorCall("js.object.has-own", [base, key], 0, own),
        { kind: "unary", op: "i32.eqz", rand: own, result: s, resultType: BOOLEAN },
      ];
    };
    const belowProxy: Arm = (s) => {
      const [parent, isProxy] = [b.fresh(), b.fresh()];
      return [
        parentOf(parent),
        ...b.anyKind(instr, ["proxy"], parent, isProxy),
        b.branch(isProxy, lacksKey, no, s, BOOLEAN),
      ];
    };
    const candidate: Arm =
      asked === undefined
        ? belowProxy
        : (s) => {
            const is = b.fresh();
            return [...asked(is), b.branch(is, belowProxy, no, s, BOOLEAN)];
          };
    return [
      ...candidate(passes),
      b.branch(passes, (s) => [parentOf(proxy), ...proxied(proxy)(s)], ordinary, r, resultType),
    ];
  };
}

/** Whether the realm object that a primitive of `kind` reads through may have a proxy above it. The root never has. */
const mayBeBelowProxy = (b: MemberAccessBuilders, kind: CarrierKind): boolean =>
  b.proxies !== undefined && b.objects.setsPrototypeOf && heldPrototype(b, kind) !== undefined;

/** {@link whereProxyAbove} for a primitive's access. */
export function throughProxyAbove(
  b: MemberAccessBuilders,
  { instr, kind, base, key }: PrimitiveAccess,
  proxied: (proxy: IrValueId) => Arm,
  ordinary: Arm,
): Arm {
  return mayBeBelowProxy(b, kind) ? whereProxyAbove(b, instr, base, key, proxied, ordinary, b.carrier) : ordinary;
}

/** [[Get]] of `key` with `recv` as receiver on the proxy that {@link whereProxyAbove} finds. */
const getOfProxy =
  (key: IrValueId, recv: IrValueId) =>
  (proxy: IrValueId): Arm =>
  (r) => [sharedObjectOperation("get", [proxy, key, recv], r)];

/**
 * (#9748) [[Get]] of the access's key on its base with the primitive as receiver. (#10001) Where a proxy may be above, one
 * function of the program asks for it: most reads of unknown values have an arm for a primitive.
 */
export function primitiveGet(b: MemberAccessBuilders, { instr, kind, base, key, recv }: PrimitiveAccess): Arm {
  return mayBeBelowProxy(b, kind)
    ? (r) => [sharedCall(instr, PRIMITIVE_GET_HELPER, [base, key, recv], r, b.carrier)]
    : getByRealm(base, key, recv);
}

/** The body of the function that {@link primitiveGet} calls. */
export function sharedPrimitiveGet(b: ObjectStaticBuilders, instr: IrInstrCall): IrInstr[] {
  const [base, key, recv] = instr.args as readonly [IrValueId, IrValueId, IrValueId];
  const [proxied, ordinary] = [getOfProxy(key, recv), getByRealm(base, key, recv)];
  return whereProxyAbove(b.memberAccess, instr, base, key, proxied, ordinary, CARRIER)(instr.result!);
}

/**
 * (#7561) The read of the access's key off a primitive of `kind`: [[Get]] on the realm object it reads through
 * (`primitiveBase`), with the primitive as receiver; where the program holds none, Object.prototype's method the key
 * names (no program can change a pristine prototype, M1), else absent.
 */
export function primitiveRead(b: MemberAccessBuilders, instr: IrInstr, access: PropertyGet, r: IrValueId): IrInstr[] {
  const { recv, key, kind, name } = access;
  const prototype = primitiveBase(b, kind);
  const method = name === undefined ? undefined : nativeObjectPrototypeMethod(name);
  if (name !== undefined && readsWithoutPrototype(b, kind, name)) {
    const own = primitivePrototypeMethod(kind, name);
    return own === undefined ? symbolDescription(b, instr, recv, r) : b.realmIntrinsic(own, r);
  }
  if (prototype === undefined)
    return method === undefined
      ? [b.intrinsic(instr, "js.value.undefined", [], r)]
      : b.realmIntrinsic(objectPrototypeMethodId(method), r);
  const base = b.fresh();
  const site = { ...access, instr, base };
  const read = realmLacks(b, name)
    ? throughProxyAbove(b, site, getOfProxy(key, recv), (s) =>
        readOrAbort(b, { ...site, prototype, name }, s, (why, t) => b.abort(instr, why, t)),
      )
    : primitiveGet(b, site);
  return [...b.realmIntrinsic(prototype, base), ...read(r)];
}

/**
 * GetV (§7.3.2) of the property `name`, whose key is `key`, on `value`: an object, or one of the kinds `primitives`,
 * which reads through its realm object ({@link primitiveRead}); `undefined` and `null` are a TypeError.
 */
export function getV(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  { key, name }: { readonly key: IrValueId; readonly name: string },
  primitives: readonly CarrierKind[],
  result: IrValueId,
): IrInstr[] {
  const object = holdsObject(b, instr, value);
  const primitive = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    MEMBER_ACCESS_ARM[kind] === "type-error"
      ? typeErrorAnswer(b, instr, TO_OBJECT, r)
      : primitiveRead(b.memberAccess, instr, { recv: value, key, kind, name }, r);
  return [
    ...object.instrs,
    b.branch(
      object.cond,
      (r) => [objectOperation(b, "get", [value, key, value], r)],
      (r) => b.kindChain(instr, value, r, primitive, primitives, CARRIER),
      result,
      CARRIER,
    ),
  ];
}

/** {@link getV} of the property `name`, whose key it writes, on any value. */
export function getNamedV(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  name: string,
  result: IrValueId,
): IrInstr[] {
  const { key, instrs } = namedKey(b, name);
  const primitives = b.admitted.filter((kind) => !IS_OBJECT[kind]);
  return [...instrs, ...getV(b, instr, value, { key, name }, primitives, result)];
}
