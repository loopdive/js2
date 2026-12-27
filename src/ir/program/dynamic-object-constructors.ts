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
 * ignored. A call through a value is the same construction (`dynamic-held-constructors.ts`).
 */
import {
  type PrimitiveObjectConstructor,
  primitiveObjectSelector,
} from "../../runtime/contracts/primitive-object-constructors.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { type FamilyPrimitive, OBJECT_OF_PRIMITIVE, isFamilyPrimitive } from "./builtin-prototype-keys.js";
import {
  realmCall,
  typeErrorAnswer,
  typeErrorThen,
  wrapperKindChain,
  type RealmConstruction,
  type RealmConstructionBuilders,
} from "./dynamic-realm-calls.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { IS_OBJECT, article, canMakeWrapper, type CarrierKind, type ProgramObjects } from "./dynamic-value-kinds.js";

/**
 * ToObject (§7.1.18) of `value` held as `kind`, into `result`: an object is itself, a primitive its
 * wrapper (`wrapper`: the kind's constructor); `undefined` for a kind ToObject has no object for here.
 */
export function toObjectOf(
  b: Pick<RealmConstructionBuilders, "selectorCall">,
  value: IrValueId,
  kind: CarrierKind,
  result: IrValueId,
): { readonly wrapper?: PrimitiveObjectConstructor; readonly instrs: IrInstr[] } | undefined {
  if (IS_OBJECT[kind]) return { instrs: [carried(value, result)] };
  const wrapper = OBJECT_OF_PRIMITIVE[kind as keyof typeof OBJECT_OF_PRIMITIVE];
  return wrapper === undefined
    ? undefined
    : {
        wrapper,
        instrs: b.selectorCall("js.object.create-wrapper", [value], primitiveObjectSelector(wrapper), result),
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

/**
 * (#8752) thisSymbolValue (§20.4.3) and thisBigIntValue (§21.2.3) of `receiver` (of `kinds`) into `value`: a primitive
 * of `kind` is itself, its object's is the data, and any other value is the method's TypeError.
 */
export function thisFamilyValue(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  kind: FamilyPrimitive,
  method: string,
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
  value: IrValueId,
): IrInstr[] {
  const name = OBJECT_OF_PRIMITIVE[kind];
  const incompatible: Arm = (r) =>
    typeErrorAnswer(b, instr, `${name}.prototype.${method} requires that 'this' be a ${name}`, r);
  b.kinds.learn(value, [kind]);
  return b.answeringProxies.kindChain(
    instr,
    receiver,
    value,
    (held, r) => {
      if (held === kind) return [carried(receiver, r)];
      if (held !== "object" || !canMakeWrapper(b.program.objects, name)) return incompatible(r);
      const ofData = (data: CarrierKind, primitive: IrValueId, s: IrValueId) =>
        data === kind ? [carried(primitive, s)] : incompatible(s);
      return wrapperKindChain(b, instr, receiver, ofData, r, CARRIER);
    },
    kinds,
    CARRIER,
  );
}

/** ToObject of `value`, or an empty object where no object of its `kind` is made. */
const objectOrEmpty = (
  b: Pick<RealmConstructionBuilders, "selectorCall">,
  value: IrValueId,
  kind: CarrierKind,
  result: IrValueId,
): IrInstr[] => toObjectOf(b, value, kind, result)?.instrs ?? [realmCall("js.object.create-default", [], result)];

/** `Object(…args)` or `new Object(…args)`, into the instruction's result. A Proxy is an object, so it stays itself. */
export function dynamicObjectConstruction(
  b: RealmConstructionBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const value = args[0];
  if (value === undefined) return [realmCall("js.object.create-default", [], instr.result!)];
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => objectOrEmpty(b, value, kind, r);
  return b.answeringProxies.kindChain(instr, value, instr.result!, arm, b.kinds.kindsOf(value), CARRIER);
}

/** ToObject of a with receiver. Unlike Object(value), a nullish value throws. */
export const dynamicWithObject = (b: ObjectStaticBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] =>
  toObjectOrThrow(b, instr, instr.args[0]!, instr.result!);

/**
 * (#9343) The object a for-in walks: a string's String object, (#9741, #10181) any other primitive's own, an empty object
 * where the program cannot reach its prototype. The realm's key list answers an object, `undefined` and `null`.
 */
export function dynamicForInObject(b: ObjectStaticBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const receiver = instr.args[0]!;
  return b.answeringProxies.kindChain(
    instr,
    receiver,
    instr.result!,
    (kind, r) => {
      if (!(kind in OBJECT_OF_PRIMITIVE)) return [carried(receiver, r)];
      // Only a program that names their constructor can make a Symbol's or a BigInt's object.
      return isFamilyPrimitive(kind) && !canMakeWrapper(b.program.objects, OBJECT_OF_PRIMITIVE[kind])
        ? [realmCall("js.object.create-default", [], r)]
        : objectOrEmpty(b, receiver, kind, r);
    },
    b.kinds.kindsOf(receiver),
    CARRIER,
  );
}

/**
 * ToObject (§7.1.18) of `value` into `object`, with its TypeError for `undefined` and `null`: a with receiver, and
 * `Object.assign`'s target. A Proxy stays itself; the operations that follow perform its traps.
 */
export function toObjectOrThrow(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  object: IrValueId,
): IrInstr[] {
  return b.answeringProxies.kindChain(
    instr,
    value,
    object,
    (kind, result) => {
      // No source fact holds a Symbol's or a BigInt's object for these two makers, and its methods ask that fact.
      const made = isFamilyPrimitive(kind)
        ? heldObjectOf(b, b.program.objects, value, kind, result)
        : toObjectOf(b, value, kind, result)?.instrs;
      if (made) return made;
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
