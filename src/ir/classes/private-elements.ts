// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) A class's private methods and accessors (§6.2.10 PrivateElement; §15.7.14 steps 28 to 31).
 *
 * Each evaluation of the class makes their function objects once and keeps them in the class's record
 * (`class-record.ts`). The record is also the identity under which an object has the instance ones: the initializer
 * unit adds it to the object's private elements before it defines the fields (`js.object.private-elements-*`,
 * `private-element-bodies.ts`). The static ones only the class itself has, so the record holds the class for them.
 *
 * Neither is a property of any object, and no program value reaches the record, so no property access,
 * `Reflect.ownKeys` or Proxy trap observes them, and a frozen object can still be given them.
 */
import { ts } from "../../ts-api.js";
import { isPrivateMethod, isStaticElement, privateMethods, type ClassPlacement } from "../../shared/class-syntax.js";
import type { PrivateMethodDeclaration } from "../../shared/class-syntax.js";
import { privateNameDeclaration } from "../../shared/private-names.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { callFunctionObject } from "../functions/function-object-lowering.js";
import { lowerReferenceForm, type CallableReference, type ReferenceFormHost } from "../lowering/reference-forms.js";
import type { IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { recordSlot, setRecordSlot } from "../objects/realm-record.js";
import { IS_OBJECT_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorAlways, emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { classRecordName } from "./class-record.js";
import type { FrameScope } from "./derived-constructors.js";

/** The record slot of the class. A private method's slot has a `#`, and a field key's is a number. */
const CLASS_SLOT = "class";

/** The record slot of a private method's or accessor's function object: a getter and a setter may share their name. */
export const privateMethodSlot = (member: PrivateMethodDeclaration): string =>
  `${ts.isGetAccessor(member) ? "get " : ts.isSetAccessor(member) ? "set " : ""}${member.name.text}`;

/** Keeps the class in its `record` where it has static private methods or accessors. */
export function keepPrivateStaticReceiver(
  b: IrFunctionBuilder,
  node: ts.ClassLikeDeclaration,
  record: IrValueId,
  classValue: IrValueId,
): void {
  if (privateMethods(node, "static").length > 0) setRecordSlot(b, record, CLASS_SLOT, classValue);
}

/** PrivateElementFind (§7.3.27): whether `value` has the class's private methods and accessors of `placement`. */
function hasPrivateMethods(
  b: IrFunctionBuilder,
  record: IrValueId,
  placement: ClassPlacement,
  value: IrValueId,
): IrValueId {
  const [test, identity] =
    placement === "static"
      ? (["js.object.same-value", recordSlot(b, record, CLASS_SLOT)] as const)
      : (["js.object.private-elements-find", record] as const);
  const operands = [value, identity].map((each) => b.emitCoerceToExternref(each));
  return b.emitCall(irIntrinsicFuncRef(test), operands, irBool())!;
}

/**
 * PrivateMethodOrAccessorAdd (§7.3.29) of the instance private methods and accessors to `receiver`, an externref: a
 * TypeError where it has them already, as when a base constructor returns it twice.
 */
export function addPrivateMethods(b: IrFunctionBuilder, receiver: IrValueId, record: IrValueId): void {
  const operands = [receiver, b.emitCoerceToExternref(record)];
  const added = b.emitCall(irIntrinsicFuncRef("js.object.private-elements-add"), operands, irBool())!;
  emitThrowTypeErrorIf(
    b,
    b.emitUnary("i32.eqz", added, irBool()),
    "Cannot initialize private methods of a class twice on the same object",
    REALM_TYPE_ERROR,
  );
}

/** Where a private name is referred to: the scope that binds the class's record, and the shared reference forms. */
export interface PrivateReferenceHost extends ReferenceFormHost {
  readonly builder: IrFunctionBuilder;
  readonly scope: FrameScope;
}

/** The members a private name refers to, where they are, and the record of their class; none without it in scope. */
function resolvePrivateName(name: ts.PrivateIdentifier, { scope }: PrivateReferenceHost) {
  const declaration = privateNameDeclaration(name);
  const record = declaration && scope.get(classRecordName(declaration.declaringClass))?.value;
  const methods = declaration?.members.filter(isPrivateMethod) ?? [];
  if (record === undefined || methods.length === 0) return undefined;
  return { record, methods, placement: isStaticElement(methods[0]!) ? ("static" as const) : ("instance" as const) };
}

/**
 * The Reference `operand` makes with a private name (`o.#x`, §13.3.2 MakePrivateReference), its `o` evaluated now;
 * `undefined` for any other operand, and where no class record is in scope.
 */
export function privateReference(operand: ts.Expression, host: PrivateReferenceHost): CallableReference | undefined {
  if (!ts.isPropertyAccessExpression(operand) || !ts.isPrivateIdentifier(operand.name)) return undefined;
  const resolved = resolvePrivateName(operand.name, host);
  if (!resolved) return undefined;
  const { record, methods, placement } = resolved;
  const { builder } = host;
  const name = operand.name.text;
  const base = host.operand(operand.expression);
  /** PrivateElementFind of the name on `base`, a TypeError without it, then the function object of its `kind`. */
  const find = (kind: (member: ts.ClassElement) => boolean): IrValueId | undefined => {
    const present = hasPrivateMethods(builder, record, placement, base);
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
function privateNameIn(
  name: ts.PrivateIdentifier,
  right: ts.Expression,
  host: PrivateReferenceHost,
): IrValueId | undefined {
  const resolved = resolvePrivateName(name, host);
  if (!resolved) return undefined;
  const { builder } = host;
  const value = host.operand(right);
  const message = `Cannot use 'in' operator to search for '${name.text}' in a non-object`;
  const isObject = builder.emitCall(irRuntimeFuncRef(IS_OBJECT_HELPER), [value], irBool())!;
  emitThrowTypeErrorIf(builder, builder.emitUnary("i32.eqz", isObject, irBool()), message, REALM_TYPE_ERROR);
  return hasPrivateMethods(builder, resolved.record, resolved.placement, value);
}

/** `expr` as a form of a reference to a private name, in code that has its class's record; else `undefined`. */
export function lowerPrivateReferenceForm(expr: ts.Expression, host: PrivateReferenceHost): IrValueId | undefined {
  if (ts.isBinaryExpression(expr) && ts.isPrivateIdentifier(expr.left))
    return privateNameIn(expr.left, expr.right, host);
  return lowerReferenceForm(expr, (operand) => privateReference(operand, host), host);
}
