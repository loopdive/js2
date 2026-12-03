// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 C2, #7561, #7693) A member read's [[Get]] once the receiver's kind is known, for `dynamic-member-access.ts`:
 * on an object's chain, and on a primitive through the realm object it reads through. A constant key and (#7693) a
 * string's computed Number key read through the same arms.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  BUILTIN_REACHABLE_KEYS,
  FAMILY_PROTOTYPE_OF_PRIMITIVE,
  nativeObjectPrototypeMethod,
  OBJECT_FAMILY_ROOT_KEYS,
  OBJECT_PROTOTYPE_ID,
  objectPrototypeMethodId,
  primitivePrototypeMethod,
  realmStringKeys,
  WRAPPER_OF_PRIMITIVE,
} from "./builtin-prototype-keys.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { article, type CarrierKind } from "./dynamic-value-kinds.js";

/** The run-time abort with its (#7486) reason, the access's unread answer into `result`. */
export type Abort = (reason: string, result: IrValueId) => IrInstr[];

/**
 * (#7561) The wrapper prototype a primitive of `kind` reads through, where the program can obtain it, or (#7732) the
 * family prototype of a BigInt, where the program reads `BigInt.prototype`.
 */
export function heldPrototype(b: MemberAccessBuilders, kind: CarrierKind): string | undefined {
  const wrapper = WRAPPER_OF_PRIMITIVE[kind as keyof typeof WRAPPER_OF_PRIMITIVE];
  if (wrapper !== undefined) return b.objects.wrappers.has(wrapper) ? `%${wrapper}.prototype%` : undefined;
  return kind === "bigint" && b.objects.bigintPrototype ? FAMILY_PROTOTYPE_OF_PRIMITIVE.bigint : undefined;
}

/**
 * The realm object a primitive of `kind` reads and writes through: its wrapper prototype ({@link heldPrototype}), else
 * (#7574) the root where the program can obtain it (a key outside the wrapper prototype is the root's).
 */
export const primitiveBase = (b: MemberAccessBuilders, kind: CarrierKind): string | undefined =>
  heldPrototype(b, kind) ?? (b.root ? OBJECT_PROTOTYPE_ID : undefined);

/** A [[Get]] of `key` with `recv`, a value of `kind`, as the receiver. */
interface PropertyGet {
  readonly recv: IrValueId;
  readonly key: IrValueId;
  readonly kind: CarrierKind;
  /** The key's constant; (#7693) a computed canonical numeric key has none, and names no built-in member. */
  readonly name: string | undefined;
  /** The object the lookup starts on, where it is not `recv` itself (a primitive's realm object). */
  readonly base?: IrValueId;
  /** (#7732) The held prototype `base` is, which may own a key the realm lacks itself (an abort names it). */
  readonly prototype?: string;
}

/**
 * (#7354 C2) [[Get]] of the access's key on the chain from its base: a key Object.prototype holds is found by
 * `js.object.has` only on the object's own or source-built chain, which [[Get]] answers exactly; a miss means the
 * answer is Object.prototype's, which the realm lacks ((#7354 P1) but for the methods it holds, which [[Get]] finds
 * there, and (#7574) the keys the root holds where the program can obtain it, which the pin rule holds for every
 * constant key that names one).
 */
export function objectRead(b: MemberAccessBuilders, access: PropertyGet, r: IrValueId, abort: Abort): IrInstr[] {
  const { recv, key, kind, name, base = recv, prototype } = access;
  const get = (s: IrValueId) => [realmCall("js.object.get", [base, key, recv], s)];
  if (name === undefined || !BUILTIN_REACHABLE_KEYS.object.has(name) || (b.root && OBJECT_FAMILY_ROOT_KEYS.has(name)))
    return get(r);
  const found = b.fresh();
  const owner =
    prototype !== undefined && realmStringKeys(prototype).has(name) ? prototype.slice(1, -1) : "Object.prototype";
  const absent = (s: IrValueId) =>
    abort(`member read '${name}' of ${article(kind)} without it: ${owner}'s own, which the realm lacks`, s);
  return [realmCall("js.object.has", [base, key], found), b.branch(found, get, absent, r, b.carrier)];
}

/**
 * (#7561) The read of the access's key off a primitive of `kind`: [[Get]] on the realm object it reads through
 * (`primitiveBase`), with the primitive as receiver; where the program holds no prototype of its own kind, (#7732) the
 * family prototype's method the realm holds, else Object.prototype's method the key names (no program can change a
 * pristine prototype, M1), else absent.
 */
export function primitiveRead(b: MemberAccessBuilders, instr: IrInstr, access: PropertyGet, r: IrValueId): IrInstr[] {
  const { kind, name } = access;
  const own = name === undefined ? undefined : primitivePrototypeMethod(kind, name);
  const prototype = primitiveBase(b, kind);
  if (prototype === undefined || (own !== undefined && heldPrototype(b, kind) === undefined)) {
    const method = name === undefined ? undefined : nativeObjectPrototypeMethod(name);
    const pristine = own ?? (method === undefined ? undefined : objectPrototypeMethodId(method));
    return pristine === undefined ? [b.intrinsic(instr, "js.value.undefined", [], r)] : b.realmIntrinsic(pristine, r);
  }
  const base = b.fresh();
  return [
    ...b.realmIntrinsic(prototype, base),
    ...objectRead(b, { ...access, base, prototype }, r, (why, s) => b.abort(instr, why, s)),
  ];
}
