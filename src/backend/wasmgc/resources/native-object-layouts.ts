// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { preparedValidationEnabled } from "../../../shared/contracts/prepared-validation.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import type { NativeResourceRecipe } from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import {
  createObjectPropertyEntryDeclaration,
  createObjectPropertyMapDeclaration,
  createOpenObjectDeclaration,
  createExtensibleOpenObjectDeclaration,
  type OpenObjectTypeKeys,
} from "../../../runtime/wasmgc/values/object-layouts.js";
import { createPrivateElementsDeclaration } from "../../../runtime/wasmgc/values/private-element-bodies.js";
import { preparedIrDataMismatch } from "../../../ir/program/data.js";
import {
  compareNativeResourceDeclarationShape,
  executeNativeResourceRecipe,
  freezeNativeResourceRecipe,
  preflightNativeResourceRecipe,
  requireNativeDeclaredReservation,
} from "./native-resource-declarations.js";

export interface NativeObjectLayoutRequirements {
  readonly key: string;
  /** Explicit opt-in; absent preserves the final ordinary layout. */
  readonly extensible?: true;
  /** (#8385) The program has private elements: each object holds a list of them. */
  readonly privateElements?: true;
  /** (#8482) The program has keyed collections: each object holds the hash of its identity. */
  readonly identityHash?: true;
}
export interface NativeObjectLayoutDeclarationPlan extends NativeResourceRecipe {
  readonly key: string;
  readonly types: OpenObjectTypeKeys & { readonly propEntry: string };
}
export interface NativeObjectLayoutReservations {
  readonly propEntry: TypeReservation;
  readonly propMap: TypeReservation;
  readonly object: TypeReservation;
  /** (#8385) Where the program has private elements: the type of an object's list of them. */
  readonly privateElements?: TypeReservation;
  /** (#8482) Where the program has keyed collections. */
  readonly identityHash?: true;
}
/** The types an ordinary object's fields refer to, which a declaration of a subtype repeats. */
export const openObjectTypes = (pack: NativeObjectLayoutReservations): TypeReservation[] => [
  pack.object,
  pack.propMap,
  ...(pack.privateElements ? [pack.privateElements] : []),
];
/** The keys of {@link openObjectTypes}. */
export const openObjectTypeKeys = (pack: NativeObjectLayoutReservations): OpenObjectTypeKeys => ({
  object: pack.object.key,
  propMap: pack.propMap.key,
  ...(pack.privateElements && { privateElements: pack.privateElements.key }),
  ...(pack.identityHash && { identityHash: true }),
});
/** Whether the program's ordinary object has an optional field, which a proxy then needs an object of its own for. */
export const hasOptionalFields = (pack: NativeObjectLayoutReservations): boolean =>
  pack.privateElements !== undefined || pack.identityHash === true;
interface Owner {
  readonly tx: PhysicalModuleReservations;
  readonly requirements: NativeObjectLayoutRequirements;
  readonly plan: NativeObjectLayoutDeclarationPlan;
  readonly sourcePlan: NativeObjectLayoutDeclarationPlan;
  readonly tokens: readonly TypeReservation[];
}
/** The pack's types in declaration order. */
const tokensOf = (pack: NativeObjectLayoutReservations): TypeReservation[] => [
  pack.propEntry,
  pack.propMap,
  ...(pack.privateElements ? [pack.privateElements] : []),
  pack.object,
];
const owners = new WeakMap<NativeObjectLayoutReservations, Owner>();
function fail(detail: string): never {
  throw new Error("native object layouts: " + detail);
}
function same(actual: unknown, expected: unknown, detail: string): void {
  if (preparedIrDataMismatch(actual, expected) !== undefined) fail(detail);
}

export function declareNativeObjectLayouts(
  requirements: NativeObjectLayoutRequirements,
): NativeObjectLayoutDeclarationPlan {
  const descriptor = Object.getOwnPropertyDescriptor(requirements, "key");
  if (!descriptor || !Object.hasOwn(descriptor, "value") || typeof descriptor.value !== "string" || !descriptor.value)
    fail("missing or non-data resource key");
  const extensible = Object.getOwnPropertyDescriptor(requirements, "extensible");
  if (extensible && (!Object.hasOwn(extensible, "value") || extensible.value !== true))
    fail("extensible layout requires an explicit true data field");
  const key: string = descriptor.value;
  const privateElements = requirements.privateElements && key + ":private-elements";
  const types = {
    propEntry: key + ":entry",
    propMap: key + ":map",
    object: key + ":object",
    ...(privateElements && { privateElements }),
    ...(requirements.identityHash && { identityHash: true as const }),
  };
  const declarations = [
    {
      key: types.propEntry,
      role: ["object", "entry"],
      space: "type" as const,
      shape: createObjectPropertyEntryDeclaration(),
    },
    {
      key: types.propMap,
      role: ["object", "map"],
      space: "type" as const,
      shape: createObjectPropertyMapDeclaration(types.propEntry),
    },
    ...(privateElements
      ? [
          {
            key: privateElements,
            role: ["object", "private-elements"],
            space: "type" as const,
            shape: createPrivateElementsDeclaration(privateElements, types.propMap),
          },
        ]
      : []),
    {
      key: types.object,
      role: ["object", "carrier"],
      space: "type" as const,
      shape: extensible ? createExtensibleOpenObjectDeclaration(types) : createOpenObjectDeclaration(types),
    },
  ];
  return freezeNativeResourceRecipe({
    key,
    types,
    declarations,
    reservationSteps: declarations.map((row) => ({
      phase: "resources" as const,
      kind: "reserve" as const,
      resourceKey: row.key,
    })),
  });
}

export function reserveNativeObjectLayouts(
  tx: PhysicalModuleReservations,
  requirements: NativeObjectLayoutRequirements,
  expectedPlan: NativeObjectLayoutDeclarationPlan,
): NativeObjectLayoutReservations {
  const plan = preflightNativeResourceRecipe(expectedPlan);
  same(declareNativeObjectLayouts(requirements), plan, "substituted declaration plan");
  const retainedPlan = freezeNativeResourceRecipe(plan);
  const records = executeNativeResourceRecipe(tx, retainedPlan);
  const { privateElements, identityHash } = retainedPlan.types;
  const pack = Object.freeze({
    propEntry: requireNativeDeclaredReservation(records, retainedPlan.types.propEntry, "type"),
    propMap: requireNativeDeclaredReservation(records, retainedPlan.types.propMap, "type"),
    object: requireNativeDeclaredReservation(records, retainedPlan.types.object, "type"),
    ...(privateElements && { privateElements: requireNativeDeclaredReservation(records, privateElements, "type") }),
    ...(identityHash && { identityHash }),
  });
  owners.set(pack, {
    tx,
    requirements,
    plan: retainedPlan,
    sourcePlan: expectedPlan,
    tokens: Object.freeze(tokensOf(pack)),
  });
  return pack;
}

export function requireNativeObjectLayouts(
  tx: PhysicalModuleReservations,
  pack: NativeObjectLayoutReservations,
  expectedPlan: NativeObjectLayoutDeclarationPlan,
): NativeObjectLayoutReservations {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx || owner.sourcePlan !== expectedPlan) fail("foreign or substituted layout owner/plan");
  // The rest re-proves what the reservation has checked (#7380).
  if (!preparedValidationEnabled()) return pack;
  same(preflightNativeResourceRecipe(expectedPlan), owner.plan, "changed retained declaration plan");
  same(declareNativeObjectLayouts(owner.requirements), owner.plan, "stale layout requirements");
  const current = tokensOf(pack);
  if (owner.tokens.some((token, i) => current[i] !== token)) fail("substituted layout token");
  const types = new Map(owner.tokens.map((token) => [token.key, token]));
  owner.tokens.forEach((token, i) => {
    if (tx.state === "reserving") tx.assertTypeReservation(token);
    else tx.physicalIndex(token);
    compareNativeResourceDeclarationShape(
      tx,
      owner.plan.declarations[i]!,
      { key: token.key, space: "type", definition: token.object },
      types,
    );
  });
  return pack;
}

/** Types are complete at reservation; this attests no object/property executable body. */
export function nativeObjectLayoutReservationInventory(
  tx: PhysicalModuleReservations,
  pack: NativeObjectLayoutReservations,
  expectedPlan: NativeObjectLayoutDeclarationPlan,
): readonly TypeReservation[] {
  requireNativeObjectLayouts(tx, pack, expectedPlan);
  return owners.get(pack)!.tokens;
}
