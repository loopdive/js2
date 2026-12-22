// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) A class's private methods and accessors (§6.2.10 PrivateElement; §15.7.14 steps 28 to 31).
 *
 * Each evaluation of the class makes their function objects once and keeps them in the class's record
 * (`class-record.ts`). That an object has them is its membership of the brand of their placement, which the record
 * holds too: a realm collection with the storage of a WeakSet. The initializer unit of the placement adds the object
 * before it defines the fields; the class itself is the one member of the static brand.
 *
 * Neither is a property of any object, and no program value reaches the record or a brand, so no property access,
 * `Reflect.ownKeys` or Proxy trap observes them, and a frozen object can still be given them.
 *
 * A brand has the realm collections' costs: a lookup is a linear scan, and a member lives as long as the class.
 */
import { ts } from "../../ts-api.js";
import { isStaticElement, privateMethods, type ClassPlacement } from "../../shared/class-syntax.js";
import type { PrivateMethodDeclaration } from "../../shared/class-syntax.js";
import { KEYED_COLLECTIONS } from "../../shared/contracts/keyed-collections.js";
import { referencedPrivateMethods } from "../../shared/private-names.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { callFunctionObject } from "../functions/function-object-lowering.js";
import { lowerReferenceForm, type CallableReference, type ReferenceFormHost } from "../lowering/reference-forms.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { recordSlot, setRecordSlot } from "../objects/realm-record.js";
import { IS_OBJECT_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorAlways, emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { CLASS_RECORD } from "./class-record.js";
import type { FrameScope } from "./derived-constructors.js";

const NUMBER = irVal({ kind: "f64" });
const BRAND_STORAGE = KEYED_COLLECTIONS.findIndex(({ name }) => name === "WeakSet");

/** The record slot of a placement's brand. A private method's slot has a `#`, and a field key's is a number. */
const BRAND_SLOT: Readonly<Record<ClassPlacement, string>> = { instance: "brand", static: "static brand" };

/** The record slot of a private method's or accessor's function object: a getter and a setter may share their name. */
export const privateMethodSlot = (member: PrivateMethodDeclaration): string =>
  `${ts.isGetAccessor(member) ? "get " : ts.isSetAccessor(member) ? "set " : ""}${member.name.text}`;

const placementOf = (member: ts.ClassElement): ClassPlacement => (isStaticElement(member) ? "static" : "instance");

/** An empty brand in `record` for each placement in which `node` has private methods or accessors. */
export function emitPrivateBrands(b: IrFunctionBuilder, node: ts.ClassLikeDeclaration, record: IrValueId): void {
  for (const placement of new Set(privateMethods(node).map(placementOf))) {
    const storage = b.emitConst({ kind: "i32", value: BRAND_STORAGE }, irVal({ kind: "i32" }));
    const brand = b.emitCall(irIntrinsicFuncRef("js.object.create-collection"), [storage], irDynamic())!;
    setRecordSlot(b, record, BRAND_SLOT[placement], brand);
  }
}

/** The brand of `placement` and `value` as the collection intrinsics take them, and whether `value` is a member. */
function brandMembership(b: IrFunctionBuilder, record: IrValueId, placement: ClassPlacement, value: IrValueId) {
  const brand = b.emitCoerceToExternref(recordSlot(b, record, BRAND_SLOT[placement]));
  const member = b.emitCoerceToExternref(value);
  const index = b.emitCall(irIntrinsicFuncRef("js.object.collection-find"), [brand, member], NUMBER)!;
  const present = b.emitBinary("f64.ge", index, b.emitConst({ kind: "f64", value: 0 }, NUMBER), irBool());
  return { brand, member, index, present };
}

/**
 * PrivateMethodOrAccessorAdd (§7.3.29) of the private methods and accessors of `placement` to the receiver, in an
 * initializer unit's `scope`: a TypeError where it has them already, as when a base constructor returns it twice.
 */
export function addPrivateMethods(b: IrFunctionBuilder, scope: FrameScope, placement: ClassPlacement): void {
  const [record, receiver] = [CLASS_RECORD, "this"].map((name) => scope.get(name)!.value!);
  const { brand, member, index, present } = brandMembership(b, record!, placement, receiver!);
  emitThrowTypeErrorIf(
    b,
    present,
    "Cannot initialize private methods of a class twice on the same object",
    REALM_TYPE_ERROR,
  );
  b.emitCall(irIntrinsicFuncRef("js.object.collection-put"), [brand, index, member, member], null);
}

/** Where a private name is referred to: the scope that binds the class's record, and the shared reference forms. */
export interface PrivateReferenceHost extends ReferenceFormHost {
  readonly builder: IrFunctionBuilder;
  readonly scope: FrameScope;
}

/**
 * The Reference `operand` makes with a private name (`o.#x`, §13.3.2 MakePrivateReference), its `o` evaluated now;
 * `undefined` for any other operand, and where no class record is in scope.
 */
export function privateReference(operand: ts.Expression, host: PrivateReferenceHost): CallableReference | undefined {
  const record = host.scope.get(CLASS_RECORD)?.value;
  if (record === undefined || !ts.isPropertyAccessExpression(operand) || !ts.isPrivateIdentifier(operand.name))
    return undefined;
  const { builder } = host;
  const name = operand.name.text;
  const methods = referencedPrivateMethods(operand.name);
  const base = host.operand(operand.expression);
  /** PrivateElementFind of the name on `base`, a TypeError without it, then the function object of its `kind`. */
  const find = (kind: (member: ts.ClassElement) => boolean): IrValueId | undefined => {
    const { present } = brandMembership(builder, record, placementOf(methods[0]!), base);
    const absent = builder.emitUnary("i32.eqz", present, irBool());
    emitThrowTypeErrorIf(builder, absent, `Receiver does not have the private member ${name}`, REALM_TYPE_ERROR);
    const member = methods.find(kind);
    return member && recordSlot(builder, record, privateMethodSlot(member));
  };
  return {
    base,
    // §7.3.30 PrivateGet.
    read: () => {
      if (ts.isMethodDeclaration(methods[0]!)) return find(ts.isMethodDeclaration)!;
      const getter = find(ts.isGetAccessor);
      if (getter !== undefined) return callFunctionObject(builder, getter, base, []);
      emitThrowTypeErrorAlways(builder, `'${name}' was defined without a getter`, REALM_TYPE_ERROR);
      return builder.emitDynUndefined();
    },
    // §7.3.31 PrivateSet.
    write: (value) => {
      const setter = find(ts.isSetAccessor);
      if (setter !== undefined) callFunctionObject(builder, setter, base, [builder.emitCoerceToExternref(value)]);
      else emitThrowTypeErrorAlways(builder, `Private member '${name}' is not writable`, REALM_TYPE_ERROR);
    },
  };
}

/** `#x in o` (§13.10.1): whether the object `o` has the private name, a TypeError for a value that is no object. */
function privateNameIn(name: ts.PrivateIdentifier, right: ts.Expression, host: PrivateReferenceHost): IrValueId {
  const { builder, scope } = host;
  const value = host.operand(right);
  const message = `Cannot use 'in' operator to search for '${name.text}' in a non-object`;
  const isObject = builder.emitCall(irRuntimeFuncRef(IS_OBJECT_HELPER), [value], irBool())!;
  emitThrowTypeErrorIf(builder, builder.emitUnary("i32.eqz", isObject, irBool()), message, REALM_TYPE_ERROR);
  const placement = placementOf(referencedPrivateMethods(name)[0]!);
  return brandMembership(builder, scope.get(CLASS_RECORD)!.value!, placement, value).present;
}

/** `expr` as a form of a reference to a private name, in code that has its class's record; else `undefined`. */
export function lowerPrivateReferenceForm(expr: ts.Expression, host: PrivateReferenceHost): IrValueId | undefined {
  if (!host.scope.has(CLASS_RECORD)) return undefined;
  if (ts.isBinaryExpression(expr) && ts.isPrivateIdentifier(expr.left))
    return privateNameIn(expr.left, expr.right, host);
  return lowerReferenceForm(expr, (operand) => privateReference(operand, host), host);
}
