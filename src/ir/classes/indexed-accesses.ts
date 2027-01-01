// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10187) The accesses whose names the source does not tell and that instances of sealed constructors reach (`indexed-instances.ts`). */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { isStoreTarget } from "../../shared/binding-writes.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { type Known, objectsOf, only } from "../analysis/object-flow/known.js";
import { canMeet, isPrivate, meansOnlyElements } from "../analysis/object-flow/objects.js";
import { ownNames } from "../analysis/object-flow/sealed-layouts.js";
import { namesOf } from "./general-uses.js";
import type { SealedConstructor, SealedConstructors } from "./sealed-constructors.js";
import type { SealedAccess } from "./sealed-facts.js";
import type { Access } from "../analysis/object-flow/source-index.js";

export interface IndexedAccess {
  /** (#10751) What it reads under each name of a field or an accessor of the instances that the key can mean. */
  readonly named: readonly SealedAccess[];
  /** Whether the key can mean other names than those of elements. */
  readonly isAny: boolean;
  readonly receivers: readonly SealedConstructor[];
}

type AccessOf = (
  receiver: Known,
  key: string,
  use: { readonly isRead: boolean; readonly isStored: boolean },
) => SealedAccess | undefined;

export const indexedAccesses =
  (known: KnownTypes, constructors: SealedConstructors, accessOf: AccessOf) =>
  (node: Access): IndexedAccess | undefined => {
    if (!api.isElementAccessExpression(node) || namesOf(node, known)) return undefined;
    const instances = objectsOf(known.expression(node.expression)).filter((object) => constructors.of(object));
    if (instances.length === 0) return undefined;
    const receivers = instances.map((object) => constructors.of(object)!);
    // Under a name that a store can mean, the instances have no field (`AbstractObject.tellsElementsFrom`).
    if (isStoreTarget(node)) return { named: [], isAny: false, receivers };
    const keys = known.keysOf(node);
    const names = new Set(instances.flatMap(ownNames));
    const canMean = (name: string): boolean => !isPrivate(name) && keys.some((key) => canMeet(key, name));
    const read = (name: string) => accessOf(only(...instances), name, { isRead: true, isStored: false })!;
    return { named: [...names].filter(canMean).map(read), isAny: !keys.every(meansOnlyElements), receivers };
  };
