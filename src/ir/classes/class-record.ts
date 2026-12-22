// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8356) A class's record: what one evaluation of a class keeps for the code of its members, in a realm record
 * (`realm-record.ts`). That is the key of each field whose key the definition evaluates (`class-initializers.ts`), and
 * (#8385) its private methods; it is also the identity under which an object lists private elements
 * (`private-elements.ts`).
 *
 * `emitClassValue` makes it. The class's function object holds it for the initializer units; the function object of a
 * member whose unit reads it holds it too, and passes it as a leading parameter (`leadingClassRecord`). In the unit it
 * is a binding under {@link classRecordName}, which a closure captures like any other (`collectFreeBindings`).
 */
import { ts } from "../../ts-api.js";
import {
  evaluatesFieldKeys,
  isStaticElement,
  isDerivedConstructor,
  privateElements,
  runsInitializer,
  type ClassPlacement,
} from "../../shared/class-syntax.js";
import { privateNameDeclaration, refersToPrivateName } from "../../shared/private-names.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { recordSlot, setRecordSlot } from "../objects/realm-record.js";

/**
 * The scope name of the record of `node`. No identifier, so no source name reads it; and its own for each class, so a
 * class in another's code reads the records of both.
 */
export const classRecordName = (node: ts.ClassLikeDeclaration): string => `class.record@${node.pos}`;

export const holdsClassRecord = (node: ts.ClassLikeDeclaration): boolean =>
  evaluatesFieldKeys(node) || privateElements(node).length > 0;

/**
 * Whether the unit of the member `fn` takes its class's record, on the `lane` that makes class values: its code refers
 * to a private name of that class, or it is a derived constructor, whose `super(…)` runs the instance initializer unit.
 */
export const takesClassRecord = (fn: ts.Node, lane: boolean): boolean =>
  lane &&
  ts.isClassElement(fn) &&
  ts.isClassLike(fn.parent) &&
  holdsClassRecord(fn.parent) &&
  ((isDerivedConstructor(fn) && runsInitializer(fn.parent, "instance")) ||
    refersToPrivateName(fn, (name) => privateNameDeclaration(name)?.declaringClass === fn.parent));

/** The record slot of the class. A private method's slot has a `#`, and a field key's is a number. */
const CLASS_SLOT = "class";

/** Keeps the class in its `record` where it has static private elements. */
export function keepClassOfRecord(
  b: IrFunctionBuilder,
  node: ts.ClassLikeDeclaration,
  record: IrValueId,
  classValue: IrValueId,
): void {
  if (privateElements(node).some(isStaticElement)) setRecordSlot(b, record, CLASS_SLOT, classValue);
}

/**
 * The identity under which an object has the private elements of `placement`: the record for those of an instance, the
 * class for the static ones, which it alone has.
 */
export const privateElementsKey = (b: IrFunctionBuilder, record: IrValueId, placement: ClassPlacement): IrValueId =>
  placement === "static" ? recordSlot(b, record, CLASS_SLOT) : record;

/** The part of a member unit's contract {@link takesClassRecord} decides. */
export const classRecordContract = (fn: ts.Node, lane: boolean): { readonly leadingClassRecord?: true } =>
  takesClassRecord(fn, lane) ? { leadingClassRecord: true } : {};

/** A unit's record parameter, as the scope entry that binds it. */
export const classRecordParameter = (node: ts.ClassLikeDeclaration, builder: IrFunctionBuilder) =>
  [
    classRecordName(node),
    { kind: "local" as const, value: builder.addParam("__class_record", irDynamic()), type: irDynamic() },
  ] as const;
