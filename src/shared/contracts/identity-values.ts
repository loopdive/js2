// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type {
  CreateDerivedIrUnitIdInput,
  CreateIrBindingIdInput,
  IrBindingId,
  IrClassId,
  IrLexicalOwnerId,
  IrLiftedBodyRole,
  IrSourceId,
  IrUnitId,
} from "./ir-identity.js";
import type { IrSourceKind, IrSyntheticClassRole, IrUnitKind } from "./ir-unit-inventory.js";

export interface CreateIrSourceIdInput {
  readonly kind: IrSourceKind;
  readonly order: number;
  readonly sourceKey: string;
}

export interface CreateIrUnitIdInput {
  readonly sourceId: IrSourceId;
  readonly lexicalOwnerId: IrLexicalOwnerId | null;
  readonly kind: IrUnitKind;
  readonly ordinal: number;
}

export interface CreateIrClassIdInput {
  readonly sourceId: IrSourceId;
  readonly lexicalOwnerId: IrLexicalOwnerId | null;
  readonly declarationKind: "declaration" | "expression";
  readonly ordinal: number;
}

export interface CreateDerivedIrClassIdInput {
  readonly parentId: IrSourceId | IrLexicalOwnerId;
  readonly role: IrSyntheticClassRole;
  readonly ordinal: number;
}

/** Canonical ID primitives shared by frontend inventory and source-free replay. */
export const irIdentityComponent = (value: string): string => encodeURIComponent(value);

export function canonicalIrIdentityNumber(value: number, label: string): string {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer, received ${value}`);
  }
  return value.toString(10).padStart(16, "0");
}

const ownerComponent = (owner: IrLexicalOwnerId | null): string =>
  owner === null ? "root" : irIdentityComponent(owner);

export function createIrSourceId(input: CreateIrSourceIdInput): IrSourceId {
  return `ir-source:v1:${canonicalIrIdentityNumber(input.order, "source order")}:${input.kind}:${irIdentityComponent(input.sourceKey)}` as IrSourceId;
}

export function createIrUnitId(input: CreateIrUnitIdInput): IrUnitId {
  return `ir-unit:v1:${irIdentityComponent(input.sourceId)}:${ownerComponent(input.lexicalOwnerId)}:${input.kind}:${canonicalIrIdentityNumber(input.ordinal, "unit ordinal")}` as IrUnitId;
}

export function createIrClassId(input: CreateIrClassIdInput): IrClassId {
  return `ir-class:v1:${irIdentityComponent(input.sourceId)}:${ownerComponent(input.lexicalOwnerId)}:${input.declarationKind}:${canonicalIrIdentityNumber(input.ordinal, "class ordinal")}` as IrClassId;
}

/** Derive a compiler-created class identity from its parent and semantic role. */
export function createDerivedIrClassId(input: CreateDerivedIrClassIdInput): IrClassId {
  return `ir-class:v1:derived:${irIdentityComponent(input.parentId)}:${irIdentityComponent(input.role)}:${canonicalIrIdentityNumber(input.ordinal, "derived class ordinal")}` as IrClassId;
}

/** Derive a unit identity from semantic compiler role, never a display label. */
export function createDerivedIrUnitId(input: CreateDerivedIrUnitIdInput): IrUnitId {
  return `ir-unit:v1:derived:${irIdentityComponent(input.parentId)}:${irIdentityComponent(input.role)}:${canonicalIrIdentityNumber(input.ordinal, "derived unit ordinal")}` as IrUnitId;
}

/** Whether a derived unit of `role` is a function in the source, compiled as a unit of its own. */
export function isLiftedBodyRole(role: string): role is IrLiftedBodyRole {
  return role === "lifted-closure" || role === "sealed-body";
}

/** Whether a derived unit of `role` is a copy of its parent for particular arguments or uses of its result. */
export function isVersionRole(role: string): boolean {
  return (
    role === "monomorphization-clone" ||
    role === "parameter-guess" ||
    role === "string-length" ||
    role === "string-tail" ||
    role === "fixed-extras"
  );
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
