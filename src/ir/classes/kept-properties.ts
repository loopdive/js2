// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9690) The properties that a program uses as variables of its own, such as `Settings.linearSlop = 0.005;`: the
 * object is one, code outside never gets it, and only assignments that name both give the property a value. A global
 * then holds that value too, and a read needs no search.
 */
import type { ts } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { type AbstractObject, oneObject } from "../analysis/object-flow/objects.js";
import { isAssignmentPatternPart, isPlainAssignment } from "../bindings/assignment-patterns.js";
import type { IrGlobalRef } from "../core/value-references.js";
import { spelledKey } from "./general-uses.js";
import type { Access } from "../analysis/object-flow/source-index.js";

export interface KeptProperty {
  readonly key: string;
  /** All assignments to it. At least one. */
  readonly stores: readonly ts.PropertyAccessExpression[];
}

/** The global of a property that the program uses as a variable. */
export interface KeptHome {
  readonly global: IrGlobalRef;
  /** Whether each read finds a number, so that the global is an f64. A store ran before it, and left the hole there. */
  readonly isNumber: boolean;
}

/** What every run of the access reads, where that is such a property. */
export type KeptRead = (access: Access) => KeptProperty | undefined;

export function keptReads(known: KnownTypes): KeptRead {
  const byObject = new Map<AbstractObject, Map<string, KeptProperty | undefined>>();
  const find = (object: AbstractObject, key: string): KeptProperty | undefined => {
    const stores = [...(object.onlyStoringAccesses(key) ?? [])];
    const isPlain = (store: ts.PropertyAccessExpression): boolean =>
      isAssigned(store) && oneObject(known.expression(store.expression)) === object;
    return stores.length > 0 && stores.every(isPlain) ? { key, stores } : undefined;
  };
  return (access) => {
    const key = isAssigned(access) ? undefined : spelledKey(access);
    const object = key === undefined ? undefined : oneObject(known.expression(access.expression));
    if (!object) return undefined;
    const properties = byObject.get(object) ?? new Map<string, KeptProperty | undefined>();
    byObject.set(object, properties);
    if (!properties.has(key!)) properties.set(key!, find(object, key!));
    return properties.get(key!);
  };
}

/** Whether `access` is the target of a plain `=`, and not one with a default in a pattern. */
const isAssigned = (access: Access): boolean =>
  isPlainAssignment(access.parent) && access.parent.left === access && !isAssignmentPatternPart(access);
