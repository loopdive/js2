// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7574) The Object constructor on the dynamic-value legalization, beside the Error family
 * (`dynamic-error-constructors.ts`), the wrappers (`dynamic-wrapper-constructors.ts`) and Array
 * (`dynamic-array-constructors.ts`).
 *
 * `Object(v)` and `new Object(v)` with the callee the realm's `%Object%` (§20.1.1.1; NewTarget is undefined or the
 * active function, so a call and a construct answer alike): no argument, `undefined` or `null` is
 * OrdinaryObjectCreate(%Object.prototype%), the allocation an empty object literal uses; an object or a function is
 * itself; a string, number or Boolean is ToObject's wrapper of it (`js.object.create-wrapper`, whose prototype the
 * realm then holds). The argument is already evaluated (the front end, left to right), so an extra one has run and is
 * ignored. Any other callee holding the constructor (through a variable) reaches the dispatcher, whose built-in arm is
 * the run-time abort.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { WRAPPER_OF_PRIMITIVE, isFamilyPrimitive, realmConstructorId } from "./builtin-prototype-keys.js";
import type { NativeWrapperConstructor } from "../../runtime/contracts/native-realm-catalog.js";
import {
  realmCall,
  typeErrorThen,
  type RealmConstruction,
  type RealmConstructionBuilders,
} from "./dynamic-realm-calls.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import {
  IS_OBJECT,
  OBJECT_TAG,
  article,
  canMakeWrapper,
  type CarrierKind,
  type ProgramObjects,
} from "./dynamic-value-kinds.js";

/**
 * ToObject (§7.1.18) of `value` held as `kind`, into `result`: an object is itself, a string, number or Boolean its
 * wrapper (`wrapper`: the kind's constructor); `undefined` for a kind ToObject has no object for here.
 */
export function toObjectOf(
  b: Pick<RealmConstructionBuilders, "selectorCall">,
  value: IrValueId,
  kind: CarrierKind,
  result: IrValueId,
): { readonly wrapper?: NativeWrapperConstructor; readonly instrs: IrInstr[] } | undefined {
  if (IS_OBJECT[kind]) return { instrs: [carried(value, result)] };
  const wrapper = WRAPPER_OF_PRIMITIVE[kind as keyof typeof WRAPPER_OF_PRIMITIVE];
  return wrapper === undefined
    ? undefined
    : {
        wrapper,
        instrs: b.selectorCall("js.object.create-wrapper", [value], realmConstructorId(wrapper)!.selector, result),
      };
}

/**
 * (#8399) {@link toObjectOf} where the program may hold the object ({@link canMakeWrapper}); `undefined` where it holds
 * no such wrapper, or ToObject has none here: the caller's run-time abort.
 */
export function heldObjectOf(
  b: Pick<RealmConstructionBuilders, "selectorCall">,
  objects: ProgramObjects,
  value: IrValueId,
  kind: CarrierKind,
  result: IrValueId,
): IrInstr[] | undefined {
  const object = toObjectOf(b, value, kind, result);
  return object && canMakeWrapper(objects, object.wrapper) ? object.instrs : undefined;
}

/** `Object(…args)` or `new Object(…args)`, into the instruction's result. */
export function dynamicObjectConstruction(
  b: RealmConstructionBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const value = args[0];
  const empty = (r: IrValueId): IrInstr[] => [realmCall("js.object.create-default", [], r)];
  if (value === undefined) return empty(instr.result!);
  // (#7732, #7934) A BigInt and a Symbol have no wrapper object on this path.
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    toObjectOf(b, value, kind, r)?.instrs ??
    (isFamilyPrimitive(kind)
      ? b.abort(instr, `Object(v) of ${article(kind)}: ${OBJECT_TAG[kind]} objects are not implemented`, r)
      : empty(r));
  return b.kindChain(instr, value, instr.result!, arm, b.kinds.kindsOf(value), CARRIER);
}

/** ToObject of a with receiver. Unlike Object(value), a nullish value throws. */
export const dynamicWithObject = (b: RealmConstructionBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] =>
  toObjectOrThrow(b, instr, instr.args[0]!, instr.result!);

/**
 * ToObject (§7.1.18) of `value` into `object`, with its TypeError for `undefined` and `null`: a with receiver, and
 * `Object.assign`'s target. A Proxy stays itself; the operations that follow perform its traps.
 */
export function toObjectOrThrow(
  b: RealmConstructionBuilders,
  instr: IrInstr,
  value: IrValueId,
  object: IrValueId,
): IrInstr[] {
  return b.answeringProxies.kindChain(
    instr,
    value,
    object,
    (kind, result) => {
      const made = toObjectOf(b, value, kind, result);
      if (made) return made.instrs;
      return kind === "null" || kind === "undefined"
        ? typeErrorThen(
            { ...b, carrier: CARRIER },
            "Cannot convert undefined or null to object",
            b.intrinsic(instr, "js.value.undefined", [], result),
          )
        : b.abort(instr, `no ToObject carrier for ${article(kind)}`, result);
    },
    b.kinds.kindsOf(value),
    CARRIER,
  );
}
