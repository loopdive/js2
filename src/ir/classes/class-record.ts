// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8356) A class's record: what one evaluation of a class keeps for the code of its members, in a realm record
 * (`realm-record.ts`). That is the key of each field whose key the definition evaluates (`class-initializers.ts`), and
 * (#8385) its private methods, (#8901) the home objects of its members that use `super`, and what its elements' decorators
 * (#9161) answered for its fields and (#10131) added as initializers; it is also the identity under which an object lists
 * private elements (`private-elements.ts`).
 *
 * `emitClassValue` makes it. The class's function object holds it for the initializer units; the function object of a
 * member whose unit reads it holds it too, and passes it as a leading parameter (`leadingClassRecord`). In the unit it
 * is a binding under {@link classRecordName}, which a closure captures like any other (`collectFreeBindings`).
 */
import { ts } from "../../ts-api.js";
import {
  evaluatesFieldKeys,
  isDecorated,
  isStaticElement,
  isDerivedConstructor,
  placementOf,
  privateElements,
  runsInitializer,
  type ClassPlacement,
} from "../../shared/class-syntax.js";
import { usesSuperProperty } from "../objects/super-syntax.js";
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
  evaluatesFieldKeys(node) ||
  privateElements(node).length > 0 ||
  node.members.some(isDecorated) ||
  node.members.some(usesSuperProperty);

/** (#8901) Whether code of `placement` reads the class's home object there: its `prototype`, or the class itself. */
export const readsHome = (node: ts.ClassLikeDeclaration, placement: ClassPlacement): boolean =>
  node.members.some((member) => placementOf(member) === placement && usesSuperProperty(member));

/**
 * Whether the unit of the member `fn` takes its class's record, on the `lane` that makes class values: its code refers
 * to a private name of that class or uses a `super` property, or it is a derived constructor, whose `super(…)` runs the
 * instance initializer unit.
 */
export const takesClassRecord = (fn: ts.Node, lane: boolean): boolean =>
  lane &&
  ts.isClassElement(fn) &&
  ts.isClassLike(fn.parent) &&
  holdsClassRecord(fn.parent) &&
  ((isDerivedConstructor(fn) && runsInitializer(fn.parent, "instance")) ||
    usesSuperProperty(fn) ||
    refersToPrivateName(fn, (name) => privateNameDeclaration(name)?.declaringClass === fn.parent));

/**
 * The record slots of the home objects: the class, of its static elements, and its `prototype`, of the others. A private
 * method's slot has a `#`, and a field key's is a number.
 */
const HOME_SLOTS: Readonly<Record<ClassPlacement, string>> = { static: "class", instance: "prototype" };

/** Keeps the class in its `record` where it has static private elements or is a home object. */
export function keepClassOfRecord(
  b: IrFunctionBuilder,
  node: ts.ClassLikeDeclaration,
  record: IrValueId,
  classValue: IrValueId,
): void {
  if (privateElements(node).some(isStaticElement) || readsHome(node, "static"))
    setRecordSlot(b, record, HOME_SLOTS.static, classValue);
}

/** (#8901) Keeps the class's `prototype` in its `record`: the home object of its other elements. */
export const keepPrototypeOfRecord = (b: IrFunctionBuilder, record: IrValueId, prototype: IrValueId): void =>
  setRecordSlot(b, record, HOME_SLOTS.instance, prototype);

/** (#8901) The home object of the class's elements of `placement` (§15.4.4 MakeMethod). */
export const classHome = (b: IrFunctionBuilder, record: IrValueId, placement: ClassPlacement): IrValueId =>
  recordSlot(b, record, HOME_SLOTS[placement]);

/** (#10131) The record slot of the value that the decorators of a class leave, apart from the home object of its elements. */
const DECORATED_CLASS_SLOT = "decorated class";

/** Keeps the `answer` of the decorators of `node`, which gets its static private elements. */
export function keepDecoratedClass(
  b: IrFunctionBuilder,
  node: ts.ClassLikeDeclaration,
  record: IrValueId,
  answer: IrValueId,
): void {
  if (isDecorated(node) && privateElements(node).some(isStaticElement))
    setRecordSlot(b, record, DECORATED_CLASS_SLOT, answer);
}

/**
 * The identity under which an object has the private `element`: the record for one of an instance, for a static one the
 * class, which alone has it.
 */
export function privateElementsKey(b: IrFunctionBuilder, record: IrValueId, element: ts.ClassElement): IrValueId {
  if (!isStaticElement(element)) return record;
  return isDecorated(element.parent) ? recordSlot(b, record, DECORATED_CLASS_SLOT) : classHome(b, record, "static");
}

/** The part of a member unit's contract {@link takesClassRecord} decides. */
export const classRecordContract = (fn: ts.Node, lane: boolean): { readonly leadingClassRecord?: true } =>
  takesClassRecord(fn, lane) ? { leadingClassRecord: true } : {};

/** A unit's record parameter, as the scope entry that binds it. */
export const classRecordParameter = (node: ts.ClassLikeDeclaration, builder: IrFunctionBuilder) =>
  [
    classRecordName(node),
    { kind: "local" as const, value: builder.addParam("__class_record", irDynamic()), type: irDynamic() },
  ] as const;
