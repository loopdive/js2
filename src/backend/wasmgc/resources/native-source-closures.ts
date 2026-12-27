// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { preparedValidationEnabled } from "../../../shared/contracts/prepared-validation.js";
import type { IrClosureSignature, IrType } from "../../../ir/core/types.js";
import type { IrClosureLowering } from "../../../runtime/wasmgc/values/closure-layouts.js";
import { signatureKey } from "../../../ir/program/abi-signatures.js";
import type { NativeSourceClosureRequirements } from "../../../ir/program/native-source-closure-requirements.js";
import type { NativeVectorResourcePlan } from "../../../ir/program/native-vector-resources.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { preparedIrDataMismatch } from "../../../ir/program/data.js";
import { createClosureCaptureType } from "../../../runtime/wasmgc/values/closure-capture-layouts.js";
import { CLOSURE_CAPTURE_FIELD_BASE } from "../../../runtime/wasmgc/values/closure-layouts.js";
import {
  CLOSURE_ROOT_KEY,
  declareNativeClosureResources,
  instantiateNativeClosureRequirements,
  nativeClosureReservationInventory,
  reserveNativeClosureResources,
  type NativeClosureDeclarationPlan,
  type NativeClosureReservations,
} from "./native-closures.js";
import {
  nativeVectorPhysicalType,
  requireNativeVectorTypeReservations,
  type NativeVectorTypeReservations,
} from "./native-vectors.js";
import { requireNativeStringLiteralTypes, type NativeStringLiteralTypeReservations } from "./native-string-literals.js";
import type { NativeDeclaredValType } from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import { declaredTypesKey, instantiateNativeDeclaredValType } from "./native-resource-declarations.js";
import { requireNativeRefCells, resolveNativeRefCell, type NativeRefCellReservations } from "./native-ref-cells.js";
import { nativeRefCellScalarInner } from "../../../ir/program/native-ref-cell-requirements.js";
import type { AllocSiteId } from "../../../ir/core/nodes.js";
import {
  requireNativeBuiltinFunctionRequestIssuer,
  type NativeBuiltinFunctionRequestIssuer,
} from "./native-builtin-function-requests.js";
import { createRealmSourceClosureType } from "../../../runtime/wasmgc/values/realm-object-layouts.js";
import {
  requireNativeRealmObjectLayouts,
  requireCompletedNativeRealmObjectLayouts,
  type NativeRealmObjectLayoutReservations,
} from "./native-realm-object-layouts.js";

/** A future mixed dispatcher may exclude metadata only while these actual fields are disjoint. */
function requireSourceMetadataSeparation(type: TypeReservation): void {
  const shape = type.object;
  if (shape.kind !== "struct" || shape.fields.slice(CLOSURE_CAPTURE_FIELD_BASE).some((field) => field.mutable))
    fail("source capture layout may overlap the mutable builtin metadata family");
}

export interface NativeSourceClosureCarriers {
  readonly realmState?: NativeRealmObjectLayoutReservations;
  readonly refCells?: NativeRefCellReservations;
  readonly vectors: NativeVectorTypeReservations;
  readonly vectorPlan: NativeVectorResourcePlan;
  readonly strings?: {
    readonly types: NativeStringLiteralTypeReservations;
    readonly key: string;
    readonly utf8Storage: boolean;
  };
}
export interface NativeSourceClosureTypes {
  readonly requirements: NativeSourceClosureRequirements;
  readonly closures: NativeClosureReservations | undefined;
  readonly closurePlan: NativeClosureDeclarationPlan | undefined;
  readonly shapes: readonly {
    readonly id: string;
    readonly type: TypeReservation;
    readonly lowering: IrClosureLowering;
  }[];
}
export interface NativeSourceClosureSharedCarriers {
  readonly vectors: NativeVectorTypeReservations;
  readonly vectorPlan: NativeVectorResourcePlan;
  readonly strings: NonNullable<NativeSourceClosureCarriers["strings"]>;
}
function expectedData(input: unknown, roles: readonly string[]): Record<string, unknown> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(input))
  )
    fail("expected shared carriers must be plain data");
  const fields = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(fields).length !== roles.length || roles.some((role) => !Object.hasOwn(fields, role)))
    fail("unexpected shared carrier roles");
  for (const role of roles)
    if (!Object.hasOwn(fields[role]!, "value") || !fields[role]!.enumerable)
      fail("hidden or accessor shared carrier role");
  return Object.fromEntries(roles.map((role) => [role, fields[role]!.value]));
}
type SignatureBinding = NativeClosureReservations["signatures"][number]["binding"];
/** What a pack issued for one signature: its wrapper, and the shapes of the closures that extend it. */
interface IssuedSignature {
  readonly binding: SignatureBinding | undefined;
  readonly shapes: {
    readonly captures: readonly IrType[];
    readonly shape: NativeSourceClosureTypes["shapes"][number];
  }[];
}
interface Owner {
  readonly tx: PhysicalModuleReservations;
  readonly carriers: NativeSourceClosureCarriers;
  readonly refCells: NativeRefCellReservations | undefined;
  readonly vectors: NativeVectorTypeReservations;
  readonly vectorPlan: NativeVectorResourcePlan;
  readonly strings: NativeSourceClosureCarriers["strings"];
  readonly stringTypes: NativeStringLiteralTypeReservations | undefined;
  readonly builtins: NativeBuiltinFunctionRequestIssuer | undefined;
  readonly realmState: NativeRealmObjectLayoutReservations | undefined;
  readonly shapeTypes: readonly {
    readonly id: string;
    readonly captures: readonly ValType[];
    readonly key: string;
    readonly name: string;
  }[];
  readonly signatures: ReadonlyMap<string, IssuedSignature>;
}
const owners = new WeakMap<NativeSourceClosureTypes, Owner>();
function fail(detail: string): never {
  throw new Error(`native source closures: ${detail}`);
}
function same(a: unknown, b: unknown, detail: string): void {
  if (preparedIrDataMismatch(a, b) !== undefined) fail(detail);
}
/** By signature: every closure of a program, and every value of a closure type, asks for its own. */
function issuedSignatures({ requirements, closures, shapes }: NativeSourceClosureTypes): Owner["signatures"] {
  const bindings = new Map(closures?.signatures.map(({ id, binding }) => [id, binding]));
  const byId = new Map(
    requirements.signatures.map(({ id }): [string, IssuedSignature] => [id, { binding: bindings.get(id), shapes: [] }]),
  );
  for (const [index, { signatureId, captures }] of requirements.shapes.entries())
    byId.get(signatureId)!.shapes.push({ captures, shape: shapes[index]! });
  return new Map(requirements.signatures.map(({ id, signature }) => [signatureKey(signature), byId.get(id)!]));
}
/**
 * The owner of a pack this transaction reserved. Per-use lookups stop here: the pack and its requirements are frozen,
 * and `requireNativeSourceClosureTypes` checks the identities once at the realm, invocation and callables boundaries.
 * With the self-checks it also derives the whole plan again there, where a changed capture layout fails the compile.
 */
function reservedOwner(tx: PhysicalModuleReservations, pack: NativeSourceClosureTypes): Owner {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx) fail("foreign or copied source type owner");
  return owner;
}
function realmStateCarrier(tx: PhysicalModuleReservations, carriers: NativeSourceClosureCarriers) {
  const field = Object.getOwnPropertyDescriptor(carriers, "realmState");
  if (!field) {
    if ("realmState" in carriers) fail("inherited realm state carrier");
    return undefined;
  }
  if (!Object.hasOwn(field, "value") || !field.enumerable || field.value === undefined)
    fail("realm state carrier requires an issued own data value");
  return requireNativeRealmObjectLayouts(tx, field.value);
}
function authenticateCarriers(
  tx: PhysicalModuleReservations,
  carriers: NativeSourceClosureCarriers,
  requirements: NativeSourceClosureRequirements,
): void {
  realmStateCarrier(tx, carriers);
  if (carriers.refCells) requireNativeRefCells(tx, carriers.refCells, requirements);
  else if (requirements.refCells.length) fail("mutable capture has no issued ref-cell type owner");
  requireNativeVectorTypeReservations(tx, carriers.vectors, carriers.vectorPlan);
  if (carriers.strings)
    requireNativeStringLiteralTypes(tx, carriers.strings.types, carriers.strings.key, carriers.strings.utf8Storage);
}
function carrierValue(tx: PhysicalModuleReservations, carriers: NativeSourceClosureCarriers, type: IrType): ValType {
  if (type.kind === "boxed") {
    const inner = nativeRefCellScalarInner(type);
    const cell = inner && carriers.refCells && resolveNativeRefCell(tx, carriers.refCells, inner);
    if (!cell) fail("mutable capture has no exact issued ref-cell type");
    return { kind: "ref", typeIdx: cell.typeIdx };
  }
  if (type.kind === "extern" || type.kind === "callable") return { kind: "externref" };
  if (type.kind === "string") {
    if (!carriers.strings) fail("logical string has no issued string type owner");
    return { kind: "ref", typeIdx: carriers.strings.types.layout.anyStrTypeIdx };
  }
  if (type.kind === "val" && !type.typeRef && type.val.kind !== "ref" && type.val.kind !== "ref_null")
    return structuredClone(type.val);
  const value = type.kind === "vec" ? nativeVectorPhysicalType(carriers.vectors, type) : undefined;
  if (!value) fail(`${type.kind} needs its actual native carrier owner`);
  return structuredClone(value);
}
/** Carriers in declared form: an issued type by its key, so that equal carriers read alike in every program. */
function carrierDeclarations(tx: PhysicalModuleReservations, carriers: NativeSourceClosureCarriers) {
  const issued = [
    ...(carriers.strings?.types.types ?? []),
    ...(carriers.refCells?.types.map((row) => row.type) ?? []),
    ...carriers.vectors.layouts.flatMap((row) => [row.array, row.carrier]),
  ];
  const declared = (type: IrType): NativeDeclaredValType => {
    const value = carrierValue(tx, carriers, type);
    if (value.kind !== "ref" && value.kind !== "ref_null") return value;
    const token = issued.find((row) => row.typeIndex === value.typeIdx);
    if (!token) fail("physical reference is not an issued prerequisite");
    return { kind: value.kind, typeKey: token.key };
  };
  return { issued, declared };
}
function signaturePlan(
  tx: PhysicalModuleReservations,
  requirements: NativeSourceClosureRequirements,
  carriers: NativeSourceClosureCarriers,
  builtins?: NativeBuiltinFunctionRequestIssuer,
) {
  if (requirements.gaps.length) fail(requirements.gaps.map((row) => `${row.unitId}: ${row.detail}`).join("; "));
  const carrierTypes = carrierDeclarations(tx, carriers);
  const { issued, declared } = carrierTypes;
  const requests = requirements.signatures.map((row) => ({
    kind: "signature" as const,
    id: row.id,
    allocationMode: "ordinary" as const,
    params: row.signature.params.map(declared),
    results: row.signature.returnType ? [declared(row.signature.returnType)] : [],
    minimumArgumentCount: row.signature.defaultParamStart ?? row.signature.params.length,
  }));
  const used = new Set(
    requests.flatMap((row) =>
      [...row.params, ...row.results].flatMap((type) => ("typeKey" in type ? [type.typeKey] : [])),
    ),
  );
  const references = new Map<string, TypeReservation>(
    issued.filter((token) => used.has(token.key)).map((token) => [token.key, token]),
  );
  if (builtins !== undefined) {
    requireNativeBuiltinFunctionRequestIssuer(tx, builtins);
    for (const token of builtins.referenceTypes) {
      const existing = references.get(token.key);
      if (existing && existing !== token) fail("conflicting builtin reference token");
      references.set(token.key, token);
    }
  }
  const combined = builtins ? [...requests, ...builtins.requests] : requests;
  const closurePlan = combined.length
    ? declareNativeClosureResources({
        startingClosureCounter: 0,
        requests: combined,
        referenceTypeKeys: [...references.keys()],
      })
    : undefined;
  return { closurePlan, references, carrierTypes };
}
/** The type of every closure value: the source wrapper root the signature population issues. */
export function nativeSourceClosureRootRef(closures: NativeClosureReservations | undefined): ValType {
  return { kind: "ref", typeIdx: (closures?.root ?? fail("missing source wrapper root")).typeIndex };
}
/**
 * The capture struct of every shape, in declared types: derived before any reservation, checked after. A closure-typed
 * capture is carried by the root (#8342), every other capture by its carrier owner. The key is what
 * the struct holds (#8584), so logical shapes with the same carriers share one struct, named after the first of them.
 */
function shapePlan(
  requirements: NativeSourceClosureRequirements,
  { closurePlan, carrierTypes: { declared } }: ReturnType<typeof signaturePlan>,
  realmState: ReturnType<typeof realmStateCarrier>,
) {
  const state = realmState?.types.state.key ?? "";
  const names = new Map<string, string>();
  return requirements.shapes.map((shape) => {
    const wrapper = closurePlan?.signatures.find((row) => row.requestId === shape.signatureId)?.wrapperKey;
    if (!wrapper) fail("missing declared wrapper");
    const captures = shape.captures.map((type) =>
      type.kind === "closure" ? { kind: "ref" as const, typeKey: CLOSURE_ROOT_KEY } : declared(type),
    );
    const key = `closure-capture:${wrapper}:${declaredTypesKey(captures)}:${state}`;
    const name = names.get(key) ?? `${requirements.key}:${shape.id}`;
    names.set(key, name);
    return { id: shape.id, key, name, captures };
  });
}
function captureCarriers(
  tx: PhysicalModuleReservations,
  { issued }: ReturnType<typeof carrierDeclarations>,
  closures: NativeClosureReservations | undefined,
  plan: ReturnType<typeof shapePlan>,
): Owner["shapeTypes"] {
  const types = new Map([...issued, ...(closures ? [closures.root] : [])].map((token) => [token.key, token]));
  return plan.map((row) => ({
    ...row,
    captures: row.captures.map((type) => instantiateNativeDeclaredValType(tx, type, types)),
  }));
}

/** The struct a shape is reserved as, and compared with when the pack is authenticated. */
function captureStructType(
  { name, captures }: Owner["shapeTypes"][number],
  base: number,
  realmState: ReturnType<typeof realmStateCarrier>,
) {
  const fields = structuredClone([...captures]);
  return realmState
    ? createRealmSourceClosureType(name, base, fields, realmState.types.state.typeIndex)
    : createClosureCaptureType(name, base, fields);
}

/** Only types are allocated here. Unit functions remain the consumer's single slot population. */
export function reserveNativeSourceClosureTypes(
  tx: PhysicalModuleReservations,
  requirements: NativeSourceClosureRequirements,
  carriers: NativeSourceClosureCarriers,
  builtins?: NativeBuiltinFunctionRequestIssuer,
): NativeSourceClosureTypes {
  authenticateCarriers(tx, carriers, requirements);
  const realmState = realmStateCarrier(tx, carriers);
  const signatures = signaturePlan(tx, requirements, carriers, builtins);
  const { closurePlan, references } = signatures;
  const plan = shapePlan(requirements, signatures, realmState);
  // Check the complete connected allocation's keys before consuming any wrapper/capture prefix.
  tx.assertReservationKeysAvailable([
    ...(closurePlan?.declarations.map((row) => row.key) ?? []),
    ...new Set(plan.filter((row) => row.captures.length || realmState).map((row) => row.key)),
  ]);
  const closures = closurePlan
    ? reserveNativeClosureResources(tx, instantiateNativeClosureRequirements(tx, closurePlan, references), closurePlan)
    : undefined;
  const shapeTypes = captureCarriers(tx, signatures.carrierTypes, closures, plan);
  const structs = new Map<string, TypeReservation>();
  const captureStruct = (description: (typeof shapeTypes)[number], base: number): TypeReservation => {
    const reserved = structs.get(description.key);
    if (reserved) return reserved;
    const type = tx.reserveType(description.key, captureStructType(description, base, realmState), "program");
    structs.set(description.key, type);
    return type;
  };
  const shapes = requirements.shapes.map((shape, index) => {
    const description = shapeTypes[index]!;
    const base = closures?.signatures.find((row) => row.id === shape.signatureId)?.binding;
    if (!base) fail("missing declared wrapper");
    const type =
      description.captures.length || realmState ? captureStruct(description, base.type.typeIndex) : base.type;
    const lowering: IrClosureLowering = Object.freeze({
      structTypeIdx: type.typeIndex,
      funcFieldIdx: 0,
      funcTypeIdx: base.liftedFuncTypeIndex,
      ...(realmState ? { realmStateInitializer: realmState.sourceInitializer.handle } : {}),
      capFieldIdx: (capture: number): number => {
        if (!Number.isSafeInteger(capture) || capture < 0 || capture >= shape.captures.length)
          return fail("capture coordinate is outside the actual shape");
        return capture + CLOSURE_CAPTURE_FIELD_BASE;
      },
    });
    if (builtins) requireSourceMetadataSeparation(type);
    return Object.freeze({ id: shape.id, type, lowering });
  });
  const pack = Object.freeze({ requirements, closures, closurePlan, shapes: Object.freeze(shapes) });
  owners.set(pack, {
    tx,
    carriers,
    refCells: carriers.refCells,
    vectors: carriers.vectors,
    vectorPlan: carriers.vectorPlan,
    strings: carriers.strings,
    stringTypes: carriers.strings?.types,
    builtins,
    realmState,
    shapeTypes: structuredClone(shapeTypes),
    signatures: issuedSignatures(pack),
  });
  return pack;
}

export function requireNativeSourceClosureTypes(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureTypes,
  expectedRequirements: NativeSourceClosureRequirements,
  expectedBuiltinRequests?: NativeBuiltinFunctionRequestIssuer,
  expectedSharedCarriers?: NativeSourceClosureSharedCarriers,
): NativeSourceClosureTypes {
  const owner = owners.get(pack);
  if (!owner || owner.tx !== tx || pack.requirements !== expectedRequirements)
    fail("foreign or copied source type owner");
  if (expectedBuiltinRequests !== undefined) {
    requireNativeBuiltinFunctionRequestIssuer(tx, expectedBuiltinRequests);
    if (owner.builtins !== expectedBuiltinRequests) fail("foreign builtin request issuer");
  }
  if (expectedSharedCarriers !== undefined) {
    const expected = expectedData(expectedSharedCarriers, ["vectors", "vectorPlan", "strings"]),
      strings = expectedData(expected.strings, ["types", "key", "utf8Storage"]);
    if (
      owner.vectors !== expected.vectors ||
      owner.vectorPlan !== expected.vectorPlan ||
      owner.stringTypes !== strings.types ||
      owner.strings?.key !== strings.key ||
      owner.strings?.utf8Storage !== strings.utf8Storage
    )
      fail("foreign shared source carriers");
  }
  if (realmStateCarrier(tx, owner.carriers) !== owner.realmState) fail("changed realm state carrier identity");
  if (
    owner.carriers.refCells !== owner.refCells ||
    owner.carriers.vectors !== owner.vectors ||
    owner.carriers.vectorPlan !== owner.vectorPlan ||
    owner.carriers.strings !== owner.strings ||
    owner.carriers.strings?.types !== owner.stringTypes
  )
    fail("changed physical carrier identities");
  // The rest derives the pack again from what its reservation authenticated: a self-check (#7380).
  if (!preparedValidationEnabled()) return pack;
  authenticateCarriers(tx, owner.carriers, expectedRequirements);
  const fresh = signaturePlan(tx, expectedRequirements, owner.carriers, owner.builtins);
  same(fresh.closurePlan, pack.closurePlan, "changed source signature plan");
  if (fresh.closurePlan) {
    if (!pack.closures || !pack.closurePlan) fail("missing source wrapper population");
    nativeClosureReservationInventory(tx, pack.closures, pack.closurePlan);
  } else if (pack.closures !== undefined) fail("unexpected source wrapper population");
  same(
    captureCarriers(tx, fresh.carrierTypes, pack.closures, shapePlan(expectedRequirements, fresh, owner.realmState)),
    owner.shapeTypes,
    "changed capture plan",
  );
  for (const [index, row] of pack.shapes.entries()) {
    const shape = expectedRequirements.shapes[index]!,
      description = owner.shapeTypes[index]!;
    const base = pack.closures?.signatures.find((entry) => entry.id === shape.signatureId)?.binding;
    if (!base || shape.id !== row.id) fail("changed capture binding");
    if (tx.state === "reserving") tx.assertTypeReservation(row.type);
    else if (tx.physicalIndex(row.type) !== row.type.typeIndex) fail("changed capture coordinate");
    if (shape.captures.length || owner.realmState)
      same(
        row.type.object,
        captureStructType(description, base.type.typeIndex, owner.realmState),
        "changed capture layout",
      );
    else if (row.type !== base.type) fail("zero-capture shape is not its actual wrapper");
    if (row.lowering.realmStateInitializer !== owner.realmState?.sourceInitializer.handle)
      fail("changed realm state initializer binding");
    if (owner.builtins) requireSourceMetadataSeparation(row.type);
  }
  return pack;
}

/** The issued wrapper of `signature`. */
export function nativeSourceClosureSignature(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureTypes,
  signature: IrClosureSignature,
): SignatureBinding | undefined {
  return reservedOwner(tx, pack).signatures.get(signatureKey(signature))?.binding;
}

export function resolveNativeSourceClosure(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureTypes,
  signature: IrClosureSignature,
): IrClosureLowering | null {
  const binding = nativeSourceClosureSignature(tx, pack, signature);
  if (!binding) return null;
  return {
    structTypeIdx: binding.type.typeIndex,
    funcFieldIdx: 0,
    funcTypeIdx: binding.liftedFuncTypeIndex,
    capFieldIdx: () => fail("signature wrapper has no captures"),
  };
}

/** Emitting a stateful source allocation also requires its exact canonical initializer. */
export function requireCompletedNativeSourceClosureState(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureTypes,
): void {
  const owner = reservedOwner(tx, pack);
  if (owner.realmState) requireCompletedNativeRealmObjectLayouts(tx, owner.realmState);
}

/** The exact retained state owner, never a structural guess. */
export function nativeSourceClosureRealmState(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureTypes,
): NativeRealmObjectLayoutReservations | undefined {
  return reservedOwner(tx, pack).realmState;
}

export function resolveNativeSourceClosureShape(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureTypes,
  signature: IrClosureSignature,
  captures: readonly IrType[],
): NativeSourceClosureTypes["shapes"][number] | undefined {
  return reservedOwner(tx, pack)
    .signatures.get(signatureKey(signature))
    ?.shapes.find((row) => preparedIrDataMismatch(row.captures, captures) === undefined)?.shape;
}

/** (#7354 L0c) The completed slots of the cell types, re-checked as `resolveNativeRefCell` does. */
export function nativeRefCellTypeIndices(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureTypes,
): readonly number[] {
  const cells = reservedOwner(tx, pack).refCells;
  const rows = cells ? requireNativeRefCells(tx, cells, cells.requirements).types : [];
  return Object.freeze(rows.map(({ type }) => tx.physicalIndex(type)));
}

/** The cell resolver is backed by the same issued carrier pack used for capture fields. */
export function resolveNativeSourceRefCell(
  tx: PhysicalModuleReservations,
  pack: NativeSourceClosureTypes,
  inner: ValType,
  allocation?: AllocSiteId,
): { readonly typeIdx: number; readonly fieldIdx: 0 } | null {
  const cells = reservedOwner(tx, pack).refCells;
  return cells ? resolveNativeRefCell(tx, cells, inner, allocation) : null;
}
