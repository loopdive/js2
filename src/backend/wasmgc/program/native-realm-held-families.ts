// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NativeRealmReservations } from "./native-realm.js";
import {
  ARRAY_BUFFER_PROTOTYPE_ID,
  DATE_PROTOTYPE_ID,
  GENERATOR_PROTOTYPE_ID,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { sourceTextFeatures } from "./realm-feature-groups.js";
import { heldCollectionSizes, usesCollectionStorage } from "../resources/native-realm-collections.js";
import { holdsDisposableStacks } from "../resources/native-realm-disposables.js";
import { ITERATOR_PROTOTYPE_IDS } from "../resources/native-realm-iterators.js";
import { usesPrivateElements } from "../resources/native-realm-private-elements.js";
import { linksProxies } from "../resources/native-realm-proxies.js";
import { usesPromises } from "../resources/native-realm-promises.js";
import type { heldCatalogRows } from "../../../ir/program/native-realm-requirements.js";
import { heldWrapperKinds } from "../resources/native-realm-wrappers.js";

/** What the realm holds and the features it uses, which decide the resources the kernel reserves. */
export function heldFamilies(
  { requirements: { description }, strings }: NativeRealmReservations,
  heldRows: ReturnType<typeof heldCatalogRows>,
) {
  const { features } = description,
    heldIds: ReadonlySet<string> = new Set(heldRows.map(({ id }) => id));
  const holds = (...ids: readonly string[]) => ids.some((id) => heldIds.has(id));
  const wrapperKinds = heldWrapperKinds(heldRows, features.includes("js.object.create-wrapper"));
  // (#7933) A realm stores keyed collections where it uses their storage or holds a `size` getter, which reads it.
  const collectionSizes = heldCollectionSizes(description.intrinsics);
  const subtypes = {
    // The descriptor pack delegates array definitions, including length changes, to this resource.
    holdsArrays: heldRows.some((row) => row.array),
    holdsWrappers: wrapperKinds.length > 0,
    holdsRegExp: strings.regexp !== undefined,
    holdsDate: holds(DATE_PROTOTYPE_ID),
    holdsBuffers: holds(ARRAY_BUFFER_PROTOTYPE_ID),
    holdsSourceBag: features.some((feature) => sourceTextFeatures.has(feature)),
    holdsAsciiMethodBag: features.includes("js.object.init-ascii-method"),
    holdsDerivedConstructors: features.includes("js.object.link-constructor-heritage"),
    holdsCollections: collectionSizes.length > 0 || usesCollectionStorage(features),
    holdsGenerators: holds(GENERATOR_PROTOTYPE_ID),
    holdsIterators: holds(...ITERATOR_PROTOTYPE_IDS),
    holdsPromises: usesPromises(features),
    holdsDisposables: holdsDisposableStacks(description.intrinsics),
    linksProxies: linksProxies(features),
  };
  return {
    heldIds,
    features,
    wrapperKinds,
    collectionSizes,
    ...subtypes,
    // Keep ordinary storage extensible only when the realm reserves an object subtype.
    extendsObject: Object.values(subtypes).includes(true),
    holdsPrivateElements: usesPrivateElements(features),
  };
}
export type HeldFamilies = ReturnType<typeof heldFamilies>;
