// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The IDs of the two globals of a top-level declaration: its value, and the flag that it has got one. */
import { createIrBindingId } from "../../shared/contracts/identity-values.js";
import type { IrBindingId, IrSourceId } from "../../shared/contracts/ir-identity.js";
import { requireNonEmpty } from "./binding-key-primitives.js";

/** Exact source-owned value-storage ID for one top-level declaration ordinal. */
export function irModuleGlobalBindingId(sourceId: IrSourceId, declarationOrdinal: number): IrBindingId {
  return createIrBindingId({
    ownerId: requireNonEmpty(sourceId, "module-global source identity") as IrSourceId,
    domain: "global",
    role: "module-binding",
    ordinal: declarationOrdinal,
  });
}

/** Exact source-owned TDZ-state ID for the same top-level declaration ordinal. */
export function irModuleTdzGlobalBindingId(sourceId: IrSourceId, declarationOrdinal: number): IrBindingId {
  return createIrBindingId({
    ownerId: requireNonEmpty(sourceId, "module-TDZ source identity") as IrSourceId,
    domain: "global",
    role: "module-tdz",
    ordinal: declarationOrdinal,
  });
}

export interface IrModuleGlobalBindingIdentity {
  readonly sourceId: IrSourceId;
  readonly declarationOrdinal: number;
  readonly role: "module-binding" | "module-tdz";
}

/** Parse only canonical source module-value/TDZ binding IDs. */
export function parseIrModuleGlobalBindingId(id: IrBindingId): IrModuleGlobalBindingIdentity | undefined {
  const parts = String(id).split(":");
  if (parts.length !== 6 || parts[0] !== "ir-binding" || parts[1] !== "v1" || parts[2] !== "global") {
    return undefined;
  }
  let sourceId: string;
  let role: string;
  try {
    sourceId = decodeURIComponent(parts[3]!);
    role = decodeURIComponent(parts[4]!);
  } catch {
    return undefined;
  }
  if (!sourceId.startsWith("ir-source:v1:") || (role !== "module-binding" && role !== "module-tdz")) {
    return undefined;
  }
  const ordinalText = parts[5]!;
  if (!/^\d{16}$/.test(ordinalText)) return undefined;
  const declarationOrdinal = Number(ordinalText);
  if (!Number.isSafeInteger(declarationOrdinal)) return undefined;
  const canonical =
    role === "module-binding"
      ? irModuleGlobalBindingId(sourceId as IrSourceId, declarationOrdinal)
      : irModuleTdzGlobalBindingId(sourceId as IrSourceId, declarationOrdinal);
  return canonical === id ? { sourceId: sourceId as IrSourceId, declarationOrdinal, role } : undefined;
}

/** Prove that one value global and one TDZ global belong to the exact same declaration. */
export function arePairedIrModuleGlobalBindingIds(valueId: IrBindingId, tdzId: IrBindingId): boolean {
  const value = parseIrModuleGlobalBindingId(valueId);
  const tdz = parseIrModuleGlobalBindingId(tdzId);
  return (
    value?.role === "module-binding" &&
    tdz?.role === "module-tdz" &&
    value.sourceId === tdz.sourceId &&
    value.declarationOrdinal === tdz.declarationOrdinal
  );
}
