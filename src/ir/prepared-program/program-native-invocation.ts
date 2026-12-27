// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { occurrenceAt } from "../program/native-string-value-demands.js";
import type { PhysicalSetupPlan } from "./program-physical-plan.js";
import type { NativeInvocationRequirements } from "../program/native-invocation-requirements.js";
import type { NativeRealmRequirements } from "../program/native-realm-requirements.js";
import {
  planNativeSourceClosureRequirements,
  type NativeSourceClosureRequirements,
} from "../program/native-source-closure-requirements.js";
import type { PreparedIrProgram, PreparedIrProgramRuntimeProjection } from "../program/prepared-contracts.js";
import type { IrFunction, IrInstrCall, IrType } from "../core/nodes.js";
import { nativeRefCellScalarInner } from "../program/native-ref-cell-requirements.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { irUnitCallableBindingId } from "../core/callable-bindings.js";
import { PreparedIrProgramInvariantError } from "../program/errors.js";
import {
  nativeRefCellTypeIndices,
  nativeSourceClosureRootRef,
  reserveNativeSourceClosureTypes,
  requireCompletedNativeSourceClosureState,
  resolveNativeSourceClosure,
  resolveNativeSourceClosureShape,
  resolveNativeSourceRefCell,
  type NativeSourceClosureTypes,
  type NativeSourceClosureCarriers,
} from "../../backend/wasmgc/resources/native-source-closures.js";
import type {
  PhysicalModuleReservations,
  FunctionReservation,
  PhysicalFunctionSignature,
} from "../../wasm/physical/module-reservations.js";
import { sameValTypes } from "../../wasm/physical/function-types.js";
import {
  bindNativeSourceClosureCallables,
  requireNativeSourceClosureCallables,
  type NativeSourceClosureCallables,
  bindNativeRealmSourceClosureCallables,
  requireNativeRealmSourceClosureCallables,
  type NativeRealmSourceClosureCallables,
} from "../../backend/wasmgc/resources/native-source-closure-callables.js";
import type { ValType } from "../../wasm/model/instructions.js";
import type { LoweredInstr, NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { lowerIrFunctionBody } from "../lower-generic.js";
import { wasmValueTypeConverter } from "../backend/wasm-lowering.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import { NeutralEmitter } from "../backend/neutral-emitter.js";
import { LOOP_PASSES_ROLE } from "../analysis/loop-passes.js";
import type { NativeBuiltinFunctionRequestIssuer } from "../../backend/wasmgc/resources/native-builtin-function-requests.js";

export interface NativeSourceClosureEmission {
  readonly requirements: NativeSourceClosureRequirements;
  readonly types: NativeSourceClosureTypes;
}
interface SourceOwner {
  readonly tx: PhysicalModuleReservations;
  readonly units: Map<IrUnitId, { readonly fn: IrFunction; readonly slot: FunctionReservation }>;
  readonly completed: Set<IrUnitId>;
  callables?: NativeSourceClosureCallables;
  realmCallables?: NativeRealmSourceClosureCallables;
  bound: boolean;
  readonly builtins: NativeBuiltinFunctionRequestIssuer | undefined;
}
const owners = new WeakMap<NativeSourceClosureEmission, SourceOwner>();
function fail(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", `native source invocation: ${detail}`);
}
function requireOwner(tx: PhysicalModuleReservations, pack: NativeSourceClosureEmission): SourceOwner {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) fail("foreign or copied source association");
  return owner;
}

export function prepareNativeSourceClosureInput(
  program: PreparedIrProgram,
  projection: PreparedIrProgramRuntimeProjection,
): NativeSourceClosureRequirements | undefined {
  if (!program.runtime.includes(projection)) fail("unselected runtime projection");
  return planNativeSourceClosureRequirements(program, projection);
}

export function beginNativeSourceClosureEmission(
  tx: PhysicalModuleReservations,
  requirements: NativeSourceClosureRequirements,
  carriers: NativeSourceClosureCarriers,
  builtins?: NativeBuiltinFunctionRequestIssuer,
): NativeSourceClosureEmission {
  const types = reserveNativeSourceClosureTypes(tx, requirements, carriers, builtins);
  const pack = Object.freeze({ requirements, types });
  owners.set(pack, { tx, units: new Map(), completed: new Set(), bound: false, builtins });
  return pack;
}

/** Bind only after the existing consumer loop has allocated and frozen all unit slots. */
export function bindNativeSourceClosureUnits(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureEmission,
  slots: ReadonlyMap<IrUnitId, FunctionReservation>,
): void {
  const owner = requireOwner(tx, pack);
  if (owner.bound || tx.state !== "filling") fail("source slots require one frozen binding operation");
  const { functions } = pack.requirements.demands.projection.prepared;
  const prepared = new Map(functions.map((fn) => [fn.unitId, fn]));
  const shapes = new Map(pack.types.shapes.map((shape) => [shape.id, shape]));
  const rows = pack.requirements.units.map((unit) => {
    const fn = prepared.get(unit.unitId);
    const slot = slots.get(unit.unitId);
    if (!fn || !slot || slot.key !== irUnitCallableBindingId(unit.unitId))
      fail("source unit has no exact original ABI slot");
    tx.physicalIndex(slot);
    if (fn.asyncPlan || fn.asyncRuntime) fail("async closure body has no native canonical frame completion owner");
    const shape = shapes.get(unit.shapeId);
    if (!shape || !fn.closureSubtype) fail("source unit has no exact capture shape");
    const resolved = resolveNativeSourceClosureShape(
      tx,
      pack.types,
      fn.closureSubtype.signature,
      fn.closureSubtype.captureFieldTypes,
    );
    if (resolved !== shape) fail("source slot capture metadata differs from its actual type owner");
    // The lifted signature already exists in the sole canonical wrapper owner.
    if (slot.object.typeIdx !== shape.lowering.funcTypeIdx) fail("source slot does not use its exact lifted signature");
    return { unitId: unit.unitId, fn, slot };
  });
  for (const row of rows) owner.units.set(row.unitId, { fn: row.fn, slot: row.slot });
  const referencedSlots = [...new Set(pack.requirements.allocations.map((row) => row.liftedUnitId))].map((id) => {
    const row = owner.units.get(id);
    if (!row) fail("source allocation target has no authenticated lifted unit slot");
    return row.slot;
  });
  for (const slot of referencedSlots) tx.declareFunctionReference(slot);
  owner.bound = true;
}

export function nativeSourceClosureCallableBindings(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureEmission,
  requirements: NativeInvocationRequirements,
): NativeSourceClosureCallables {
  const owner = requireOwner(tx, pack);
  if (!owner.bound) fail("source callables have not been bound to the consumer's slots");
  owner.callables ??= bindNativeSourceClosureCallables(
    tx,
    pack.types,
    new Map([...owner.units].map(([id, row]) => [id, row.slot])),
    requirements,
  );
  return requireNativeSourceClosureCallables(tx, owner.callables, pack.types);
}

/** Bind the genuine original unit map, without fabricating selected invocation demand. */
export function nativeRealmSourceClosureCallableBindings(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureEmission,
  realm: NativeRealmRequirements,
): NativeRealmSourceClosureCallables {
  const owner = requireOwner(tx, pack);
  if (!owner.bound) fail("realm source callables have not been bound to the consumer's slots");
  owner.realmCallables ??= bindNativeRealmSourceClosureCallables(
    tx,
    pack.types,
    new Map([...owner.units].map(([id, row]) => [id, row.slot])),
    realm,
  );
  return requireNativeRealmSourceClosureCallables(tx, owner.realmCallables, pack.types, realm);
}

/** (#10004) The completed type slots of the cells. */
export function nativeSourceClosureCellTypeIndices(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureEmission,
): readonly number[] {
  requireOwner(tx, pack);
  return nativeRefCellTypeIndices(tx, pack.types);
}

export function nativeSourceClosureValueType(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureEmission,
  logical: IrType,
): ValType | undefined {
  requireOwner(tx, pack);
  if (logical.kind === "boxed") {
    const inner = nativeRefCellScalarInner(logical);
    const cell = inner && resolveNativeSourceRefCell(tx, pack.types, inner);
    if (!cell) fail("logical mutable capture has no selected ref-cell owner");
    return { kind: "ref", typeIdx: cell.typeIdx };
  }
  if (logical.kind !== "closure" && logical.kind !== "callable") return undefined;
  if (!resolveNativeSourceClosure(tx, pack.types, logical.signature))
    fail("logical signature has no selected wrapper owner");
  return logical.kind === "callable" ? { kind: "externref" } : nativeSourceClosureRootRef(pack.types.closures);
}

export function nativeSourceClosureResolver(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureEmission,
): Pick<IrLowerResolver, "resolveClosure" | "resolveClosureRoot" | "resolveClosureSubtype" | "resolveRefCell"> {
  const owner = requireOwner(tx, pack);
  if (!owner.bound) fail("source resolver used before original unit binding");
  return {
    resolveRefCell: (inner, allocation) => resolveNativeSourceRefCell(tx, pack.types, inner, allocation),
    resolveClosure: (signature) => resolveNativeSourceClosure(tx, pack.types, signature),
    resolveClosureRoot: () => {
      requireOwner(tx, pack);
      return pack.types.closures?.root.typeIndex ?? null;
    },
    resolveClosureSubtype: (signature, captures, hostOneShot, domAuthority, liftedHandle) => {
      requireOwner(tx, pack);
      if (hostOneShot || domAuthority) fail("certified callback authority is not an ordinary source carrier");
      const shape = resolveNativeSourceClosureShape(tx, pack.types, signature, captures);
      if (!shape) return null;
      if (liftedHandle !== undefined) {
        // resolveFunc supplies a stable FuncHandle, not the final raw index.
        const association = pack.requirements.units.find(
          (unit) => unit.shapeId === shape.id && owner.units.get(unit.unitId)?.slot.handle === liftedHandle,
        );
        if (!association) fail("closure allocation does not target its selected lifted source slot");
        tx.physicalIndex(owner.units.get(association.unitId)!.slot);
      }
      return shape.lowering;
    },
  };
}

/** The only source completion producer: actually lower the retained body into its original slot. */
export function fillPreparedPrimaryUnit(
  tx: PhysicalModuleReservations,
  fn: IrFunction,
  slot: FunctionReservation,
  signature: PhysicalFunctionSignature,
  resolver: IrLowerResolver,
  source?: NativeSourceClosureEmission,
): void {
  const owner = source ? requireOwner(tx, source) : undefined;
  const association = owner?.units.get(fn.unitId);
  if (association && (association.fn !== fn || association.slot !== slot || owner!.completed.has(fn.unitId)))
    fail("source canonical lowering uses a changed function/slot or repeats completion");
  if (fn.closureSubtype && source && !association) fail("unbound source closure body");
  const lowered = lowerIrFunctionBody<LoweredInstr[], ValType>(
    fn,
    resolver,
    new NeutralEmitter(resolver),
    wasmValueTypeConverter("wasmgc", resolver, fn.name),
  );
  const params = lowered.params.flatMap((param) => [...param.slots]);
  const results = lowered.results.flatMap((result) => [...result]);
  if (!sameValTypes(params, signature.params) || !sameValTypes(results, signature.results))
    fail(`body ${fn.unitId} lowered to a signature different from its original ABI slot`);
  tx.fillFunction(slot, {
    locals: lowered.locals.flatMap((local) =>
      local.slots.map((type, index) => ({
        name: index === 0 ? local.name : `${local.name}$${index}`,
        type,
      })),
    ),
    body: lowered.body,
    ...(fn.role === LOOP_PASSES_ROLE && { runsLoopPasses: true }),
  });
  if (association) owner!.completed.add(fn.unitId);
}

export function requireCompletedNativeSourceClosures(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureEmission,
): NativeSourceClosureEmission {
  const owner = requireOwner(tx, pack);
  if (!owner.bound || owner.units.size !== pack.requirements.units.length || owner.completed.size !== owner.units.size)
    fail("source canonical lowering is incomplete");
  requireCompletedNativeSourceClosureState(tx, pack.types);
  for (const [unitId, row] of owner.units) {
    if (!owner.completed.has(unitId)) fail("source unit did not pass canonical lowering");
    tx.assertCompletedReservation(row.slot);
  }
  return pack;
}

/** Bind only accepted constant-selector calls to the arms actually filled by their realm. */
export function bindRealmReads(
  plan: PhysicalSetupPlan["nativeSourceObjects"],
  realm: NativeRealmRequirements | undefined,
  values: ReadonlyMap<number, readonly NeutralInstr[]> | undefined,
): (call: IrInstrCall) => readonly NeutralInstr[] | undefined {
  const reads = new Map<IrInstrCall, readonly NeutralInstr[]>();
  for (const { occurrence, selector } of plan?.constantRealmReads ?? []) {
    const call = realm && occurrenceAt(realm.access.demands, occurrence)?.instruction;
    if (call?.kind !== "call") {
      throw new PreparedIrProgramInvariantError(
        "emission-failed",
        "program emission: constant realm read has no accepted call",
      );
    }
    const body = values?.get(selector);
    if (body) reads.set(call, body);
  }
  return (call) => reads.get(call);
}
