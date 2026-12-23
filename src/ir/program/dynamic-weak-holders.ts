// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8570) WeakRef and FinalizationRegistry (§26.1-26.2) of the dynamic-value legalization: the constructors and their
 * prototypes' methods ({@link weakHolderMethod}, behind RequireInternalSlot).
 *
 * WasmGC has no weak references, so both hold their values strongly. §9.9 allows that: collecting an object that is
 * not live is the implementation's choice, and so a [[WeakRefTarget]] is never emptied and no cleanup callback is ever
 * called. What is left of a registry's [[Cells]] for a program to observe is whether `unregister` finds a token, so
 * the tokens are all it stores. A target or held value stays alive through its registration only where it is the token
 * too (`register(target, held, target)`), until `unregister`.
 *
 * Either is a branded object in a keyed collection's carrier (`js.object.create-collection`): a WeakRef's one entry
 * holds its target, a registry's entries are its tokens.
 */
import { COLLECTION_ENTRY } from "../../shared/contracts/keyed-collections.js";
import { REALM_BRAND } from "../../shared/contracts/realm-brands.js";
import { weakHolderSelector, type WeakHolderMethod, type WeakHolderName } from "../../shared/contracts/weak-holders.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { RealmConstructor } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { findEntry } from "./dynamic-collection-entries.js";
import { canBeHeldWeakly, removeEntry } from "./dynamic-collections.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { throughProxies } from "./dynamic-proxy-invocation.js";
import { operand, realmCall, requiresNew, typeErrorAnswer, type RealmConstruction } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";

type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];

const undefinedAnswer =
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (r) => [b.intrinsic(instr, "js.value.undefined", [], r)];

/** `whole` where `value` can be held weakly (§9.14), else the TypeError `message`, into `result`. */
function requireWeakValue(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  message: string,
  whole: Arm,
  result: IrValueId,
): IrInstr[] {
  const held = canBeHeldWeakly(b, instr, value);
  return [...held.instrs, b.branch(held.cond, whole, (r) => typeErrorAnswer(b, instr, message, r), result, CARRIER)];
}

/** §26.1.3.2 `deref()`: the target, which stays (WeakRefDeref's `empty` is never reached). */
const deref: Algorithm = (b, { receiver }, result) => {
  const first = b.fresh();
  return [
    numberConst(0, first),
    ...b.selectorCall("js.object.collection-entry", [receiver, first], COLLECTION_ENTRY.key, result),
  ];
};

const INVALID_TOKEN = "Invalid unregisterToken";

/**
 * §26.2.3.2 `register(target, heldValue, unregisterToken)`: the target is checked, then that it is not the held value,
 * then the token. SameValue is strict equality here, since the target is no number.
 */
const register: Algorithm = (b, { instr, receiver, args }, result) => {
  const [target, heldValue, token] = [0, 1, 2].map((index) => operand(b, instr, args[index])) as [
    ReturnType<typeof operand>,
    ReturnType<typeof operand>,
    ReturnType<typeof operand>,
  ];
  const answer = undefinedAnswer(b, instr);
  const store: Arm = (r) => {
    const entry = findEntry(b, receiver, token.value);
    return [
      ...entry.instrs,
      realmCall("js.object.collection-put", [receiver, entry.index, token.value, token.value]),
      ...answer(r),
    ];
  };
  const withToken: Arm = (r) => {
    const none = b.holds(instr, token.value, ["undefined"]);
    const some: Arm = (s) => requireWeakValue(b, instr, token.value, INVALID_TOKEN, store, s);
    return [...none.instrs, b.branch(none.cond, answer, some, r, CARRIER)];
  };
  const distinct: Arm = (r) => {
    const same = b.fresh();
    const message = "FinalizationRegistry.prototype.register: target and holdings must not be same";
    return [
      b.intrinsic(instr, "js.value.strict_eq", [target.value, heldValue.value], same),
      b.branch(same, (s) => typeErrorAnswer(b, instr, message, s), withToken, r, CARRIER),
    ];
  };
  const message = "FinalizationRegistry.prototype.register: invalid target";
  return [
    ...[target, heldValue, token].flatMap(({ instrs }) => instrs),
    ...requireWeakValue(b, instr, target.value, message, distinct, result),
  ];
};

/** §26.2.3.3 `unregister(unregisterToken)`: whether a cell with the token was there, and is now removed. */
const unregister: Algorithm = (b, { instr, receiver, args }, result) => {
  const token = operand(b, instr, args[0]);
  const removed: Arm = (r) => {
    const entry = findEntry(b, receiver, token.value);
    return [...entry.instrs, ...removeEntry(b, instr, receiver, entry, r)];
  };
  return [...token.instrs, ...requireWeakValue(b, instr, token.value, INVALID_TOKEN, removed, result)];
};

const ALGORITHMS: Readonly<Record<WeakHolderMethod, Algorithm>> = { deref, register, unregister };

/** The method `method` of `name`'s prototype called on `call`'s receiver, a TypeError where that is no `name`. */
export const weakHolderMethod = (
  b: ObjectStaticBuilders,
  name: WeakHolderName,
  method: WeakHolderMethod,
  call: BuiltinCall,
  result: IrValueId,
): IrInstr[] =>
  requireReceiverBrand(b, call, REALM_BRAND[name], name, method, (r) => ALGORITHMS[method](b, call, r), result);

/**
 * §26.1.1.1 `new WeakRef(target)` and §26.2.1.1 `new FinalizationRegistry(cleanupCallback)` at `instr`, into its
 * result: the argument is checked before the object is created.
 */
export function dynamicWeakHolderConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  { name }: RealmConstructor<"weakHolder">,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  const withoutNew = requiresNew(b, instr, name, result);
  if (withoutNew) return withoutNew;
  const { value, instrs } = operand(b, instr, args[0]);
  const create: Arm = (r) => b.selectorCall("js.object.create-collection", [], weakHolderSelector(name), r);
  if (name === "FinalizationRegistry") {
    const checked = throughProxies(b, instr, value);
    const callable = b.holds(instr, checked.base, ["function"]);
    const invalid: Arm = (r) => typeErrorAnswer(b, instr, "FinalizationRegistry: cleanup must be callable", r);
    return [
      ...instrs,
      ...checked.instrs,
      ...callable.instrs,
      b.branch(callable.cond, create, invalid, result, CARRIER),
    ];
  }
  const reference: Arm = (r) => {
    const [holder, none] = [b.fresh(), b.fresh()];
    return [
      ...create(holder),
      numberConst(-1, none),
      realmCall("js.object.collection-put", [holder, none, value, value]),
      carried(holder, r),
    ];
  };
  return [...instrs, ...requireWeakValue(b, instr, value, "WeakRef: invalid target", reference, result)];
}
