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
  placementOf,
  privateElements,
  runsInitializer,
  type ClassPlacement,
} from "../../shared/class-syntax.js";
import { privateNameDeclaration, refersToPrivateName } from "../../shared/private-names.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { usesHomeObject } from "../../shared/home-object-references.js";
import { recordSlot, setRecordSlot } from "../objects/realm-record.js";

/**
 * The scope name of the record of `node`. No identifier, so no source name reads it; and its own for each class, so a
 * class in another's code reads the records of both.
 */
export const classRecordName = (node: ts.ClassLikeDeclaration): string => `class.record@${node.pos}`;

export const holdsClassRecord = (node: ts.ClassLikeDeclaration): boolean =>
  evaluatesFieldKeys(node) || privateElements(node).length > 0 || node.members.some(usesHomeObject);

/**
 * Whether the unit of the member `fn` takes its class's record, on the `lane` that makes class values: its code refers
 * to a private name of that class or (#8947) to its home object, or it is a derived constructor, whose `super(…)` runs
 * the instance initializer unit.
 */
export const takesClassRecord = (fn: ts.Node, lane: boolean): boolean =>
  lane &&
  ts.isClassElement(fn) &&
  ts.isClassLike(fn.parent) &&
  holdsClassRecord(fn.parent) &&
  ((isDerivedConstructor(fn) && runsInitializer(fn.parent, "instance")) ||
    usesHomeObject(fn) ||
    refersToPrivateName(fn, (name) => privateNameDeclaration(name)?.declaringClass === fn.parent));

/**
 * The record slots of the home objects (§10.2.7 MakeMethod): the class, a static member's, and its prototype, an
 * instance member's and the constructor's. A private method's slot has a `#`, and a field key's is a number.
 */
const HOME_SLOTS: Readonly<Record<ClassPlacement, string>> = { static: "class", instance: "prototype" };

/**
 * Keeps in its `record` the class where it has static private elements or a static member reads its home, and
 * (#8947) the prototype where an instance member does.
 */
export function keepHomesOfRecord(
  b: IrFunctionBuilder,
  node: ts.ClassLikeDeclaration,
  record: IrValueId,
  homes: Readonly<Record<ClassPlacement, () => IrValueId>>,
): void {
  const readsHome = (placement: ClassPlacement) =>
    node.members.some((member) => placementOf(member) === placement && usesHomeObject(member));
  if (privateElements(node).some(isStaticElement) || readsHome("static"))
    setRecordSlot(b, record, HOME_SLOTS.static, homes.static());
  if (readsHome("instance")) setRecordSlot(b, record, HOME_SLOTS.instance, homes.instance());
}

/** (#8947) The [[HomeObject]] of a member of `placement`, from its class's `record`. */
export const classHomeObject = (b: IrFunctionBuilder, record: IrValueId, placement: ClassPlacement): IrValueId =>
  recordSlot(b, record, HOME_SLOTS[placement]);

/**
 * The identity under which an object has the private elements of `placement`: the record for those of an instance, the
 * class for the static ones, which it alone has.
 */
export const privateElementsKey = (b: IrFunctionBuilder, record: IrValueId, placement: ClassPlacement): IrValueId =>
  placement === "static" ? classHomeObject(b, record, placement) : record;

/** The part of a member unit's contract {@link takesClassRecord} decides. */
export const classRecordContract = (fn: ts.Node, lane: boolean): { readonly leadingClassRecord?: true } =>
  takesClassRecord(fn, lane) ? { leadingClassRecord: true } : {};

/** A unit's record parameter, as the scope entry that binds it. */
export const classRecordParameter = (node: ts.ClassLikeDeclaration, builder: IrFunctionBuilder) =>
  [
    classRecordName(node),
    { kind: "local" as const, value: builder.addParam("__class_record", irDynamic()), type: irDynamic() },
  ] as const;
