// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) A class's private methods and accessors and (#8458) its private fields (§6.2.10 PrivateElement; §15.7.14
 * steps 28 to 31).
 *
 * Which objects have a private element is kept in a realm collection with the storage of a WeakMap, in the class's
 * record (`class-record.ts`), so each evaluation of the class has its own. A field's collection maps an object to the
 * field's value. The methods and accessors of a placement come and go together, so one collection, the placement's
 * brand, stands for all of them; their function objects are made once per evaluation and are in the record too. The
 * initializer unit of the placement adds the object to the brand before it adds the fields, in order; the class itself
 * is the one key of the static collections.
 *
 * None is a property of any object, and no program value reaches the record or a collection, so no property access,
 * `Reflect.ownKeys` or Proxy trap observes a private name, and a frozen object can still be given one.
 *
 * They have the realm collections' costs: a lookup is a linear scan, and an entry lives as long as the class.
 */
import { ts } from "../../ts-api.js";
import {
  isPrivateMethod,
  isStaticElement,
  privateElements,
  type ClassPlacement,
  type PrivateElementDeclaration,
  type PrivateFieldDeclaration,
  type PrivateMethodDeclaration,
} from "../../shared/class-syntax.js";
import { COLLECTION_ENTRY, KEYED_COLLECTIONS } from "../../shared/contracts/keyed-collections.js";
import { referencedPrivateElements } from "../../shared/private-names.js";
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
const STORAGE = KEYED_COLLECTIONS.findIndex(({ name }) => name === "WeakMap");

/** The record slot of a placement's brand. A private name's slot has a `#`, and a field key's is a number. */
const BRAND_SLOT: Readonly<Record<ClassPlacement, string>> = { instance: "brand", static: "static brand" };

/** The record slot of a private method's or accessor's function object: a getter and a setter may share their name. */
export const privateMethodSlot = (member: PrivateMethodDeclaration): string =>
  `${ts.isGetAccessor(member) ? "get " : ts.isSetAccessor(member) ? "set " : ""}${member.name.text}`;

/** The record slot of the collection of the objects that have `element`. */
const collectionSlot = (element: PrivateElementDeclaration): string =>
  ts.isPropertyDeclaration(element) ? element.name.text : BRAND_SLOT[isStaticElement(element) ? "static" : "instance"];

/** The empty collections of `node`'s private elements, in `record`. */
export function emitPrivateCollections(b: IrFunctionBuilder, node: ts.ClassLikeDeclaration, record: IrValueId): void {
  for (const slot of new Set(privateElements(node).map(collectionSlot))) {
    const storage = b.emitConst({ kind: "i32", value: STORAGE }, irVal({ kind: "i32" }));
    const collection = b.emitCall(irIntrinsicFuncRef("js.object.create-collection"), [storage], irDynamic())!;
    setRecordSlot(b, record, slot, collection);
  }
}

/** The entry of `value` in the collection in `slot`: its position there, and whether there is one. */
interface CollectionEntry {
  readonly collection: IrValueId;
  readonly object: IrValueId;
  readonly index: IrValueId;
  readonly present: IrValueId;
}

function findEntry(b: IrFunctionBuilder, record: IrValueId, slot: string, value: IrValueId): CollectionEntry {
  const collection = b.emitCoerceToExternref(recordSlot(b, record, slot));
  const object = b.emitCoerceToExternref(value);
  const index = b.emitCall(irIntrinsicFuncRef("js.object.collection-find"), [collection, object], NUMBER)!;
  const present = b.emitBinary("f64.ge", index, b.emitConst({ kind: "f64", value: 0 }, NUMBER), irBool());
  return { collection, object, index, present };
}

const entryValue = (b: IrFunctionBuilder, collection: IrValueId, index: IrValueId): IrValueId => {
  const part = b.emitConst({ kind: "i32", value: COLLECTION_ENTRY.value }, irVal({ kind: "i32" }));
  return b.emitCall(irIntrinsicFuncRef("js.object.collection-entry"), [collection, index, part], irDynamic())!;
};

const putEntry = (b: IrFunctionBuilder, { collection, object, index }: CollectionEntry, value: IrValueId) =>
  b.emitCall(irIntrinsicFuncRef("js.object.collection-put"), [collection, index, object, value], null);

/**
 * The receiver of an initializer unit's `scope`, added to the collection in `slot` with `value` (the receiver itself
 * for a brand): a TypeError where it is there already, as when a base constructor returns it twice.
 */
function addToCollection(b: IrFunctionBuilder, scope: FrameScope, slot: string, what: string, value?: IrValueId) {
  const [record, receiver] = [CLASS_RECORD, "this"].map((name) => scope.get(name)!.value!);
  const entry = findEntry(b, record!, slot, receiver!);
  emitThrowTypeErrorIf(b, entry.present, `Cannot initialize ${what} twice on the same object`, REALM_TYPE_ERROR);
  putEntry(b, entry, value === undefined ? entry.object : b.emitCoerceToExternref(value));
}

/** PrivateMethodOrAccessorAdd (§7.3.29) of the private methods and accessors of `placement`. */
export const addPrivateMethods = (b: IrFunctionBuilder, scope: FrameScope, placement: ClassPlacement): void =>
  addToCollection(b, scope, BRAND_SLOT[placement], "private methods of a class");

/** PrivateFieldAdd (§7.3.28) of `field` with its initial `value`. */
export const addPrivateField = (
  b: IrFunctionBuilder,
  scope: FrameScope,
  field: PrivateFieldDeclaration,
  value: IrValueId,
): void => addToCollection(b, scope, collectionSlot(field), field.name.text, value);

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
  const elements = referencedPrivateElements(operand.name);
  const isField = elements.some(ts.isPropertyDeclaration);
  const methods = elements.filter(isPrivateMethod);
  const base = host.operand(operand.expression);
  /** PrivateElementFind of the name on `base`, a TypeError without it. */
  const find = (): CollectionEntry => {
    const entry = findEntry(builder, record, collectionSlot(elements[0]!), base);
    const absent = builder.emitUnary("i32.eqz", entry.present, irBool());
    emitThrowTypeErrorIf(builder, absent, `Receiver does not have the private member ${name}`, REALM_TYPE_ERROR);
    return entry;
  };
  const functionObject = (member: PrivateMethodDeclaration) => recordSlot(builder, record, privateMethodSlot(member));
  const notDefined = (message: string) => emitThrowTypeErrorAlways(builder, message, REALM_TYPE_ERROR);
  return {
    base,
    // §7.3.30 PrivateGet.
    read: () => {
      const { collection, index } = find();
      if (isField) return entryValue(builder, collection, index);
      const method = methods.find(ts.isMethodDeclaration);
      if (method) return functionObject(method);
      const getter = methods.find(ts.isGetAccessor);
      if (getter) return callFunctionObject(builder, functionObject(getter), base, []);
      notDefined(`'${name}' was defined without a getter`);
      return builder.emitDynUndefined();
    },
    // §7.3.31 PrivateSet.
    write: (value) => {
      const entry = find();
      const stored = builder.emitCoerceToExternref(value);
      const setter = methods.find(ts.isSetAccessor);
      if (isField) putEntry(builder, entry, stored);
      else if (setter) callFunctionObject(builder, functionObject(setter), base, [stored]);
      else notDefined(`Private member '${name}' is not writable`);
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
  const slot = collectionSlot(referencedPrivateElements(name)[0]!);
  return findEntry(builder, scope.get(CLASS_RECORD)!.value!, slot, value).present;
}

/** `expr` as a form of a reference to a private name, in code that has its class's record; else `undefined`. */
export function lowerPrivateReferenceForm(expr: ts.Expression, host: PrivateReferenceHost): IrValueId | undefined {
  if (!host.scope.has(CLASS_RECORD)) return undefined;
  if (ts.isBinaryExpression(expr) && ts.isPrivateIdentifier(expr.left))
    return privateNameIn(expr.left, expr.right, host);
  return lowerReferenceForm(expr, (operand) => privateReference(operand, host), host);
}
