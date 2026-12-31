// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { closureInvocationKind } from "../core/closure-invocation-callables.js";
import type { IrClosureSignature, IrFunction, IrType } from "../core/nodes.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { isVectorCallableElement } from "../runtime/vector-callables.js";
import { preparedIrTypeKey, signatureKey } from "./abi-signatures.js";
import { settledChecks } from "./settled-verdict.js";
import { preparedAllocationSites } from "./prepared-allocations.js";
import type { AllocSiteId, IrValueId } from "../core/nodes.js";
import { preparedIrDataMismatch, freezePreparedIrRuntimeValue } from "./data.js";
import { PreparedIrProgramInvariantError } from "./errors.js";
import {
  isProjected,
  occurrenceRows,
  occurrencesOfKind,
  collectNativeStringValueDemands,
  indexNativeStringValueOwners,
  type NativeStringValueDemands,
} from "./native-string-value-demands.js";
import type { PreparedIrProgram, PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";
import {
  collectNativeRefCellRequirements,
  nativeRefCellScalarInner,
  type NativeRefCellCensus,
} from "./native-ref-cell-requirements.js";

export interface NativeSourceClosureSignature {
  readonly id: string;
  readonly signature: IrClosureSignature;
  /** (#8710) Held for any program, whatever this one uses. */
  readonly anyProgram?: true;
}
export interface NativeSourceClosureShape {
  readonly id: string;
  readonly signatureId: string;
  readonly captures: readonly IrType[];
}
export interface NativeSourceClosureRequirements {
  readonly key: string;
  readonly demands: NativeStringValueDemands;
  readonly refCells: NativeRefCellCensus["refCells"];
  readonly refCellAllocations: NativeRefCellCensus["refCellAllocations"];
  readonly signatures: readonly NativeSourceClosureSignature[];
  readonly shapes: readonly NativeSourceClosureShape[];
  readonly units: readonly { readonly unitId: IrUnitId; readonly shapeId: string }[];
  readonly allocations: readonly {
    readonly occurrence: number;
    readonly shapeId: string;
    readonly liftedUnitId: IrUnitId;
    readonly ownerUnitId: IrUnitId;
    readonly allocationId: AllocSiteId;
    readonly rawAllocationId: AllocSiteId;
  }[];
  readonly gaps: readonly { readonly unitId: IrUnitId; readonly detail: string }[];
}
function invalid(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", "native source closures: " + detail);
}
function same(a: unknown, b: unknown, detail: string): void {
  if (preparedIrDataMismatch(a, b) !== undefined) invalid(detail);
}

/**
 * (#8710) The most parameters a dynamically called function or call site has where a program holds the whole runtime.
 * Beyond it a program lacks its dispatcher or arm, which is a compile error. `Uint8Array.of` takes the 16 bytes of a UUID
 * or a digest so.
 */
export const WHOLE_RUNTIME_ARITIES: readonly number[] = Array.from({ length: 17 }, (_, arity) => arity);
const EXTERNAL: IrType = { kind: "val", val: { kind: "externref" } };
/** The signatures of every function a dynamic value can hold (`dispatchable`), up to those parameters. */
const DYNAMIC_SIGNATURES: readonly IrClosureSignature[] = WHOLE_RUNTIME_ARITIES.flatMap((arity) =>
  [EXTERNAL, null].map((returnType) => ({ params: new Array<IrType>(arity).fill(EXTERNAL), returnType })),
);

function calculate(demands: NativeStringValueDemands): Omit<NativeSourceClosureRequirements, "demands"> {
  const signatures: NativeSourceClosureSignature[] = [],
    shapes: NativeSourceClosureShape[] = [];
  const units: NativeSourceClosureRequirements["units"][number][] = [];
  const allocations: NativeSourceClosureRequirements["allocations"][number][] = [];
  const cells = collectNativeRefCellRequirements(demands);
  const gaps: NativeSourceClosureRequirements["gaps"][number][] = [...cells.gaps];
  const signatureIds = new Map<string, string>(),
    shapeIds = new Map<string, string>();
  const registry = preparedAllocationSites(demands.allocations);
  const executableSites = new Set<string>();
  const allocationOwners = new Map<AllocSiteId, IrUnitId>();
  const logicalSites = new Map<
    string,
    { readonly liftedUnitId: IrUnitId; readonly shapeId: string; readonly captures: readonly IrValueId[] }
  >();
  const key = "native-source-closures";
  const scalar = (
    type: IrType,
    unitId: IrUnitId,
    role: "closure parameter" | "closure result" | "closure capture",
  ): void => {
    if (type.kind === "val" && !type.typeRef && type.val.kind !== "ref" && type.val.kind !== "ref_null") return;
    if (type.kind === "extern" || type.kind === "string" || nativeRefCellScalarInner(type)) return;
    // A callable is carried by externref everywhere. (#8342) A closure is carried by the source wrapper root, which
    // only a capture field can hold: a signature declares its parameters and results before the root is issued.
    if (type.kind === "callable" || type.kind === "closure") {
      signature(type.signature, unitId);
      if (type.kind === "callable" || role === "closure capture") return;
    }
    if (
      type.kind === "vec" &&
      !type.layout &&
      type.elementType.kind === "val" &&
      !type.elementType.typeRef &&
      isVectorCallableElement(type.elementType.val.kind)
    )
      return;
    gaps.push({ unitId, detail: `${role} ${type.kind} needs its actual native carrier owner` });
  };
  const declare = (value: IrClosureSignature, anyProgram?: true): string => {
    const id = `signature:${signatures.length}`;
    signatureIds.set(signatureKey(value), id);
    signatures.push({ id, signature: value, ...(anyProgram ? { anyProgram } : {}) });
    return id;
  };
  const signature = (value: IrClosureSignature, unitId: IrUnitId): string => {
    const prior = signatureIds.get(signatureKey(value));
    if (prior) return prior;
    const id = declare(value);
    value.params.forEach((type) => scalar(type, unitId, "closure parameter"));
    if (value.returnType) scalar(value.returnType, unitId, "closure result");
    return id;
  };
  const shape = (value: NonNullable<IrFunction["closureSubtype"]>, unitId: IrUnitId): string => {
    const signatureId = signature(value.signature, unitId);
    const k = JSON.stringify([signatureId, value.captureFieldTypes.map(preparedIrTypeKey)]);
    if (value.hostOneShot || value.domCallbackAuthority)
      gaps.push({ unitId, detail: "certified callback carrier needs its exact boundary producer" });
    const prior = shapeIds.get(k);
    if (prior) return prior;
    const id = `shape:${shapes.length}`;
    shapeIds.set(k, id);
    value.captureFieldTypes.forEach((type) => scalar(type, unitId, "closure capture"));
    shapes.push({ id, signatureId, captures: value.captureFieldTypes });
    return id;
  };
  const type = (value: IrType, unitId: IrUnitId): void => {
    if (value.kind === "closure" || value.kind === "callable") signature(value.signature, unitId);
  };
  if (demands.program.wholeRuntime) for (const value of DYNAMIC_SIGNATURES) declare(value, true);
  for (const owner of demands.owners) {
    for (const fn of [owner.programFunction, owner.projectedFunction]) {
      fn.params.forEach((param) => type(param.type, owner.unitId));
      fn.resultTypes.forEach((result) => type(result, owner.unitId));
    }
    const fn = owner.projectedFunction;
    if (fn.closureSubtype) {
      same(owner.programFunction.closureSubtype, fn.closureSubtype, "closure metadata changed across projection");
      units.push({ unitId: owner.unitId, shapeId: shape(fn.closureSubtype, owner.unitId) });
    }
  }
  const index = indexNativeStringValueOwners(demands);
  for (const { occurrence, bufferIndex, instruction } of occurrenceRows(demands)) {
    const buffer = demands.buffers[bufferIndex]!;
    if (instruction.resultType) type(instruction.resultType, buffer.ownerUnitId);
    if (instruction.kind !== "closure.new") continue;
    if (instruction.liftedFunc.binding.kind !== "unit") invalid("source allocation does not refer to a lifted unit");
    const liftedUnitId = instruction.liftedFunc.binding.unitId;
    const lifted = index.owners.get(liftedUnitId)?.projectedFunction;
    if (!lifted?.closureSubtype) invalid("source allocation lacks its actual lifted closure body");
    same(lifted.closureSubtype.signature, instruction.signature, "allocation/lifted signature mismatch");
    same(lifted.closureSubtype.captureFieldTypes, instruction.captureFieldTypes, "allocation/lifted capture mismatch");
    if (instruction.alloc === undefined || instruction.captures.length !== instruction.captureFieldTypes.length)
      invalid("source allocation lacks complete capture/allocation provenance");
    const allocation = registry.resolve(instruction.alloc);
    if (!allocation || allocation.kind !== "closure") invalid("source allocation lacks a live closure registry record");
    const row = demands.allocations.entries[allocation.id];
    if (row?.state !== "live" || row.site.id !== allocation.id)
      invalid("source allocation lacks its exact canonical registry row");
    same(row.site.type, instruction.resultType, "closure allocation registry type differs from its occurrence");
    const shapeId = shape({ ...instruction, captureFieldTypes: instruction.captureFieldTypes }, buffer.ownerUnitId);
    const priorOwner = allocationOwners.get(allocation.id);
    if (priorOwner !== undefined && priorOwner !== buffer.ownerUnitId)
      invalid("canonical closure allocation is borrowed by another executable owner");
    allocationOwners.set(allocation.id, buffer.ownerUnitId);
    const executableKey = JSON.stringify([buffer.ownerUnitId, buffer.view, buffer.root.kind, allocation.id]);
    if (executableSites.has(executableKey)) invalid("distinct executable closure allocations share one canonical ID");
    executableSites.add(executableKey);
    const logicalKey = JSON.stringify([buffer.ownerUnitId, allocation.id]);
    const association = { liftedUnitId, shapeId, captures: instruction.captures };
    const prior = logicalSites.get(logicalKey);
    if (prior) {
      same(
        { liftedUnitId: prior.liftedUnitId, shapeId: prior.shapeId },
        { liftedUnitId, shapeId },
        "closure allocation changes lifted owner/shape between representations",
      );
      if (preparedIrDataMismatch(prior.captures, instruction.captures) !== undefined)
        gaps.push({
          unitId: buffer.ownerUnitId,
          detail: "closure capture operands across representations need an authenticated transformation mapping",
        });
    } else logicalSites.set(logicalKey, association);
    allocations.push({
      occurrence,
      shapeId,
      liftedUnitId,
      ownerUnitId: buffer.ownerUnitId,
      allocationId: allocation.id,
      rawAllocationId: instruction.alloc,
    });
  }
  return {
    key,
    signatures,
    shapes,
    units,
    allocations,
    refCells: cells.refCells,
    refCellAllocations: cells.refCellAllocations,
    gaps,
  };
}

/** Whether the projection calls the closure dispatcher. */
function invokesClosure(demands: NativeStringValueDemands): boolean {
  for (const { occurrence, instruction } of occurrencesOfKind(demands, ["call"])) {
    if (!isProjected(demands, occurrence)) continue;
    const { binding } = instruction.target;
    if (binding.kind === "intrinsic" && closureInvocationKind(binding.symbol) !== undefined) return true;
  }
  return false;
}

// The realm and the physical plan ask again when there are no closures. An empty answer
// belongs to the exact same immutable census as a populated one.
const closurePlans = settledChecks<NativeStringValueDemands, NativeSourceClosureRequirements | undefined>();

/**
 * Derived once from the prepared program and frozen whole: the demands borrow the frozen program, and the derived
 * rows are frozen in place here, so no later step can make the requirements disagree with the program they came
 * from. That is why no consumer re-derives them to check currency (#7380).
 */
export function planNativeSourceClosureRequirements(
  program: PreparedIrProgram,
  projection: PreparedIrProgramRuntimeProjection,
): NativeSourceClosureRequirements | undefined {
  const demands = collectNativeStringValueDemands(program, projection);
  return closurePlans.check(demands, () => closurePlan(demands));
}

function closurePlan(demands: NativeStringValueDemands): NativeSourceClosureRequirements | undefined {
  const data = calculate(demands);
  if (!data.signatures.length && !data.refCells.length && !data.refCellAllocations.length) {
    // (#8591) A program without a closure of its own may still call through the dispatcher, which throws its TypeError.
    if (!invokesClosure(demands)) return undefined;
  }
  return Object.freeze({ ...freezePreparedIrRuntimeValue(data), demands });
}
