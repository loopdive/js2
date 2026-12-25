// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type {
  CreateDerivedIrUnitIdInput,
  CreateIrBindingIdInput,
  IrBindingId,
  IrLiftedBodyRole,
  IrUnitId,
} from "./ir-identity.js";

/** Canonical ID primitives shared by frontend inventory and source-free replay. */
export const irIdentityComponent = (value: string): string => encodeURIComponent(value);

export function canonicalIrIdentityNumber(value: number, label: string): string {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer, received ${value}`);
  }
  return value.toString(10).padStart(16, "0");
}

export function createDerivedIrUnitId(input: CreateDerivedIrUnitIdInput): IrUnitId {
  return `ir-unit:v1:derived:${irIdentityComponent(input.parentId)}:${irIdentityComponent(input.role)}:${canonicalIrIdentityNumber(input.ordinal, "derived unit ordinal")}` as IrUnitId;
}

/** Whether a derived unit of `role` is a function in the source, compiled as a unit of its own. */
export function isLiftedBodyRole(role: string): role is IrLiftedBodyRole {
  return role === "lifted-closure" || role === "sealed-body";
}

export function createIrBindingId(input: CreateIrBindingIdInput): IrBindingId {
  return `ir-binding:v1:${input.domain}:${irIdentityComponent(input.ownerId)}:${irIdentityComponent(input.role)}:${canonicalIrIdentityNumber(input.ordinal ?? 0, "binding ordinal")}` as IrBindingId;
}

/** What `known` holds for a unit or, for a unit `derived` from another, for its nearest ancestor there. */
export function nearestKnownUnit<T>(
  derived: readonly { readonly id: IrUnitId; readonly parentId: IrUnitId }[],
  known: ReadonlyMap<IrUnitId, T>,
): (unit: IrUnitId) => T | undefined {
  const parents = new Map(derived.map(({ id, parentId }) => [id, parentId]));
  return (unit) => {
    let holder: IrUnitId | undefined = unit;
    while (holder && !known.has(holder)) holder = parents.get(holder);
    return holder && known.get(holder);
  };
}
