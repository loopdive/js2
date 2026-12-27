// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) A class's private methods and accessors (§6.2.10 PrivateElement; §15.7.14 steps 28 to 31), and the references
 * to any private name; the private fields are in `private-fields.ts`.
 *
 * Each evaluation of the class makes their function objects once and keeps them in the class's record
 * (`class-record.ts`). The record is also the identity under which an object has the instance ones: the initializer
 * unit adds it to the object's private elements before it defines the fields (`js.object.private-elements-*`,
 * `private-element-bodies.ts`). The static ones only the class itself has, so the record holds the class for them.
 *
 * Neither is a property of any object, and no program value reaches the record, so no property access,
 * `Reflect.ownKeys` or Proxy trap observes them. (#9046) An object that is not extensible takes no more of them.
 */
import { ts } from "../../ts-api.js";
import {
  isPrivateField,
  isPrivateMethod,
  placementOf,
  type PrivateMethodDeclaration,
} from "../../shared/class-syntax.js";
import { privateNameDeclaration } from "../../shared/private-names.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { callFunctionObject } from "../functions/function-object-lowering.js";
import { lowerReferenceForm, type CallableReference, type ReferenceFormHost } from "../lowering/reference-forms.js";
import type { IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { recordSlot } from "../objects/realm-record.js";
import { IS_OBJECT_HELPER, REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorAlways, emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { classRecordName, privateElementsKey } from "./class-record.js";
import type { FrameScope } from "./derived-constructors.js";
import type { IrFromAstResolver } from "../ast-lowering-plans.js";
import { findPrivateField, type FoundPrivateElement } from "./private-fields.js";
import { isPrivateAccess } from "../../shared/private-names.js";

/** The record slot of a private method's or accessor's function object: a getter and a setter may share their name. */
export const privateMethodSlot = (member: PrivateMethodDeclaration): string =>
  `${ts.isGetAccessor(member) ? "get " : ts.isSetAccessor(member) ? "set " : ""}${member.name.text}`;

/** PrivateElementFind (§7.3.27) of the method or the accessors `members`, all of one name, on `value`. */
function findPrivateMethod(
  b: IrFunctionBuilder,
  record: IrValueId,
  members: readonly PrivateMethodDeclaration[],
  value: IrValueId,
): FoundPrivateElement {
  const placement = placementOf(members[0]!);
  const name = members[0]!.name.text;
  const test = placement === "static" ? "js.object.same-value" : "js.object.private-elements-find";
  const operands = [value, privateElementsKey(b, record, placement)].map((each) => b.emitCoerceToExternref(each));
  const functionObject = (kind: (member: ts.ClassElement) => boolean): IrValueId | undefined => {
    const member = members.find(kind);
    return member && recordSlot(b, record, privateMethodSlot(member));
  };
  return {
    present: b.emitCall(irIntrinsicFuncRef(test), operands, irBool())!,
    read: () => {
      const method = functionObject(ts.isMethodDeclaration);
      if (method !== undefined) return method;
      const getter = functionObject(ts.isGetAccessor);
      if (getter !== undefined) return callFunctionObject(b, getter, value, []);
      emitThrowTypeErrorAlways(b, `'${name}' was defined without a getter`, REALM_TYPE_ERROR);
      return b.emitDynUndefined();
    },
    write: (stored) => {
      const setter = functionObject(ts.isSetAccessor);
      if (setter !== undefined) callFunctionObject(b, setter, value, [b.emitCoerceToExternref(stored)]);
      else emitThrowTypeErrorAlways(b, `Private member '${name}' is not writable`, REALM_TYPE_ERROR);
    },
  };
}

/**
 * PrivateMethodOrAccessorAdd (§7.3.29) of the instance private methods and accessors to `receiver`, an externref: a
 * TypeError where it has them already, as when a base constructor returns it twice, or is not extensible.
 */
export function addPrivateMethods(b: IrFunctionBuilder, receiver: IrValueId, record: IrValueId): void {
  const operands = [receiver, b.emitCoerceToExternref(record)];
  const added = b.emitCall(irIntrinsicFuncRef("js.object.private-elements-add"), operands, irBool())!;
  emitThrowTypeErrorIf(
    b,
    b.emitUnary("i32.eqz", added, irBool()),
    "Cannot add private methods to an object that has them already or is not extensible",
    REALM_TYPE_ERROR,
  );
}

/** Where a private name is referred to: the scope that binds the class's record, and the shared reference forms. */
export interface PrivateReferenceHost extends ReferenceFormHost {
  readonly resolver?: Partial<Pick<IrFromAstResolver, "sealedSites">>;
  readonly builder: IrFunctionBuilder;
  readonly scope: FrameScope;
}

/** What binds the record of the class that declares a private name. */
type PrivateNameHost = Pick<PrivateReferenceHost, "builder" | "scope">;

/** What finds the element a private name refers to on a value; none where the record of its class is not in scope. */
function resolvePrivateName(name: ts.PrivateIdentifier, { builder, scope }: PrivateNameHost) {
  const declaration = privateNameDeclaration(name);
  const record = declaration && scope.get(classRecordName(declaration.declaringClass))?.value;
  if (record === undefined) return undefined;
  const field = declaration!.members.filter(ts.isPropertyDeclaration).find(isPrivateField);
  const methods = declaration!.members.filter(isPrivateMethod);
  return (value: IrValueId): FoundPrivateElement =>
    field ? findPrivateField(builder, record, field, value) : findPrivateMethod(builder, record, methods, value);
}

/** The Reference of the private `name` on the value `lowerBase` evaluates; `undefined` where no class record is in scope. */
export function privateMember(
  name: ts.PrivateIdentifier,
  lowerBase: () => IrValueId,
  host: PrivateNameHost,
): CallableReference | undefined {
  const find = resolvePrivateName(name, host);
  if (!find) return undefined;
  const { builder } = host;
  const message = `Receiver does not have the private member ${name.text}`;
  const base = lowerBase();
  /** The element of `base`, a TypeError without it. */
  const element = (): FoundPrivateElement => {
    const found = find(base);
    emitThrowTypeErrorIf(builder, builder.emitUnary("i32.eqz", found.present, irBool()), message, REALM_TYPE_ERROR);
    return found;
  };
  // §7.3.30 PrivateGet and §7.3.31 PrivateSet.
  return { base, read: () => element().read(), write: (value) => element().write(value) };
}

/**
 * The Reference `operand` makes with a private name (`o.#x`, §13.3.2 MakePrivateReference), its `o` evaluated now;
 * `undefined` for any other operand, among them (#9032) an optional chain's link (`optional-chain.ts`) and (#9530) a
 * name that is a slot of a struct, which is read and written as an ordinary field.
 */
export const privateReference = (operand: ts.Expression, host: PrivateReferenceHost): CallableReference | undefined =>
  isPrivateAccess(operand) && !ts.isOptionalChain(operand) && !host.resolver?.sealedSites?.member(operand)
    ? privateMember(operand.name, () => host.operand(operand.expression), host)
    : undefined;

/**
 * `#x in o` (§13.10.1): whether the object `lowerValue` evaluates has the private name, a TypeError for a value that is
 * no object.
 */
export function privateNameIn(
  name: ts.PrivateIdentifier,
  lowerValue: () => IrValueId,
  host: PrivateNameHost,
): IrValueId | undefined {
  const find = resolvePrivateName(name, host);
  if (!find) return undefined;
  const { builder } = host;
  const value = lowerValue();
  const message = `Cannot use 'in' operator to search for '${name.text}' in a non-object`;
  const isObject = builder.emitCall(irRuntimeFuncRef(IS_OBJECT_HELPER), [value], irBool())!;
  emitThrowTypeErrorIf(builder, builder.emitUnary("i32.eqz", isObject, irBool()), message, REALM_TYPE_ERROR);
  return find(value).present;
}

/** `expr` as a form of a reference to a private name, in code that has its class's record; else `undefined`. */
export function lowerPrivateReferenceForm(expr: ts.Expression, host: PrivateReferenceHost): IrValueId | undefined {
  // `o.#m?.()`: the reference is the first link of the chain.
  if (ts.isOptionalChain(expr)) return undefined;
  if (ts.isBinaryExpression(expr) && ts.isPrivateIdentifier(expr.left))
    return privateNameIn(expr.left, () => host.operand(expr.right), host);
  return lowerReferenceForm(expr, (operand) => privateReference(operand, host), host);
}
