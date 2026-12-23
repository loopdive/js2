// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { AllocSiteId, IrClosureSignature, IrInstrCall, IrType, IrValueId } from "../core/nodes.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { NATIVE_INTRINSIC_SELECTORS } from "../../runtime/contracts/native-realm-catalog.js";
import { constructorOwnMisses } from "../../runtime/contracts/realm-own-misses.js";
import { preparedAllocationSites } from "./prepared-allocations.js";
import {
  FRESH_RECORD_VALUES,
  SHARED_RECORD_INITIALIZER,
  DISTINCT_RECORD_INITIALIZER,
  type FreshRecordInitializer,
} from "../../shared/contracts/ordinary-record-layout.js";
import { freshOrdinaryRecordSlots } from "./fresh-ordinary-record-plan.js";
import { takesIndex } from "../../shared/contracts/index-operations.js";
import { createsObject, irOrdinaryObjectCallableDeclaration } from "../runtime/ordinary-object-callables.js";
import { WHOLE_KEY_LIST_CONTRACTS, type OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";
import { nativeAsyncCallMismatch } from "../runtime/native-async-callables.js";
import {
  collectNativeStringValueDemands,
  indexNativeStringValueOwners,
  type NativeStringValueBuffer,
  type NativeStringValueDemands,
  type NativeStringValueOwnerIndex,
} from "./native-string-value-demands.js";
import { freezePreparedIrValue, preparedIrDataMismatch } from "./data.js";
import type { PreparedIrProgram, PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";
import { preparedValueTypes } from "./prepared-value-types.js";
import { checkUnlessSettled, settledAtIssue, settledChecks, type PreparedIrSettlement } from "./settled-verdict.js";

import {
  indexNativeValueDefinitions,
  nativeValueBufferSelected,
  type NativeValueRepresentation,
  nativeValueOriginal,
  type NativeValueOccurrence as Definition,
} from "./native-value-definitions.js";

export interface NativeObjectAccessUse {
  readonly occurrence: number;
  readonly semanticOccurrence: number;
  readonly ownerUnitId: IrUnitId;
  readonly feature: OrdinaryObjectRuntimeFeature;
  /** A real create-call occurrence, not a fabricated structural allocation ID. */
  readonly creationOccurrence?: number;
  readonly descriptorMask?: number;
  /** (#7354 P1) The property key, when the program spells it as a string constant. */
  readonly constantKey?: string;
  /** (#7354 G1) A selector contract's constant selector, its last argument (`js.object.intrinsic`'s id). */
  readonly selector?: number;
  /** Direct realm intrinsic receiver of a potential `prototype` read or a constant write/delete of it. */
  readonly receiverIntrinsicSelector?: number;
  /** (#8812) The constructors a lookup of the constant key on the realm constructor the source names passes over. */
  readonly ownMisses?: readonly string[];
}
export interface NativeObjectGetterDemand {
  readonly getOccurrence: number;
  readonly ownerUnitId: IrUnitId;
  readonly receiver: IrValueId;
  readonly creationOccurrence: number;
  readonly definitionOccurrence: number;
  readonly getterValue: IrValueId;
  readonly allocationOccurrence: number;
  readonly rawAllocationId: AllocSiteId;
  readonly allocationId: AllocSiteId;
  readonly liftedUnitId: IrUnitId;
  readonly signature: IrClosureSignature;
  readonly captures: readonly IrValueId[];
  readonly captureTypes: readonly IrType[];
  readonly actualArity: 0;
}
export interface NativeObjectAccessRequirements {
  readonly key: string;
  readonly demands: NativeStringValueDemands;
  readonly uses: readonly NativeObjectAccessUse[];
  readonly getters: readonly NativeObjectGetterDemand[];
  readonly gaps: readonly { readonly occurrence: number; readonly unitId: IrUnitId; readonly detail: string }[];
  readonly completionScope: "ordinary-object-read-prerequisite";
}
interface Issued {
  readonly demands: NativeStringValueDemands;
  readonly dataSnapshot: unknown;
  /** The currentness check below, settled at issue once the requirements can no longer change. */
  readonly authentication: PreparedIrSettlement;
}
const issued = new WeakMap<NativeObjectAccessRequirements, Issued>();
/** The realm and the invocation requirements both ask for the pack of one census. */
const packs = settledChecks<NativeStringValueDemands, NativeObjectAccessRequirements>();
function fail(detail: string): never {
  throw new Error("native object access requirements: " + detail);
}
function same(left: unknown, right: unknown, detail: string): void {
  if (preparedIrDataMismatch(left, right) !== undefined) fail(detail);
}
function original(value: IrValueId, definitions: ReadonlyMap<IrValueId, Definition>): Definition | undefined {
  return nativeValueOriginal(value, definitions, () => fail("cyclic representation-only SSA alias"));
}
function createFeature(row: Definition | undefined): OrdinaryObjectRuntimeFeature | undefined {
  if (row?.instruction.kind !== "call") return undefined;
  const feature = irOrdinaryObjectCallableDeclaration(row.instruction.target)?.feature;
  return feature === "js.object.create-arguments" ||
    feature === "js.object.create-default" ||
    feature === "js.object.create-null" ||
    feature === "js.object.create-with-prototype"
    ? feature
    : undefined;
}
function mask(call: IrInstrCall, definitions: ReadonlyMap<IrValueId, Definition>): number | undefined {
  const row = definitions.get(call.args[call.args.length - 1]!);
  if (row?.instruction.kind !== "const" || row.instruction.value.kind !== "f64") return undefined;
  const value = row.instruction.value.value;
  return Number.isInteger(value) && value >= 0 && value <= 1023 ? value : undefined;
}

function selectorOf(call: IrInstrCall, definitions: ReadonlyMap<IrValueId, Definition>): number | undefined {
  const operand = call.args.at(-1);
  const last = operand === undefined ? undefined : original(operand, definitions)?.instruction;
  return last?.kind === "const" && last.value.kind === "i32" ? last.value.value : undefined;
}

/** Read the assignment order and verify that the packed slots agree with its literal keys. */
function requireFreshRecordKeys(
  call: IrInstrCall,
  definitions: ReadonlyMap<IrValueId, Definition>,
  initializer: FreshRecordInitializer,
): string[] {
  const keys = call.args.slice(1, FRESH_RECORD_VALUES[initializer].length + 1).map((value) => {
    const key = original(value, definitions)?.instruction;
    if (key?.kind !== "string.const") fail("fresh record initializer needs literal keys");
    return key.value;
  });
  const packed = freshOrdinaryRecordSlots(keys, initializer);
  if (packed === undefined || selectorOf(call, definitions) !== packed)
    fail("fresh record initializer has no matching ordinary slot plan");
  return keys;
}

function definitionsFor(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  unitId: IrUnitId,
  view: "program" | "projection",
  representation: NativeValueRepresentation,
) {
  return indexNativeValueDefinitions(
    demands,
    index,
    unitId,
    view,
    () => fail("ambiguous prepared SSA definition"),
    representation,
  ).definitions;
}

function descriptorHalfIdentity(
  demands: NativeStringValueDemands,
  value: IrValueId,
  definitions: ReadonlyMap<IrValueId, Definition>,
) {
  const row = original(value, definitions)?.instruction;
  if (row?.kind === "const") return { kind: "constant", value: row.value };
  if (row?.kind !== "closure.new") return undefined;
  if (row.alloc === undefined) fail("descriptor closure is missing its allocation identity");
  const allocation = preparedAllocationSites(demands.allocations).resolve(row.alloc);
  if (!allocation || allocation.kind !== "closure") fail("descriptor closure allocation is not live");
  return {
    kind: "closure",
    allocation: allocation.id,
    lifted: row.liftedFunc.binding,
    signature: row.signature,
    captures: row.captureFieldTypes,
  };
}

function operationRows(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  unitId: IrUnitId,
  view: "program" | "projection",
  representation: NativeValueRepresentation,
) {
  return index.occurrences.get(unitId)!.flatMap((occurrence) => {
    const row = demands.occurrences[occurrence]!;
    const buffer = demands.buffers[row.bufferIndex]!;
    if (
      buffer.view !== view ||
      row.instruction.kind !== "call" ||
      !nativeValueBufferSelected(index, buffer, representation)
    )
      return [];
    const declaration = irOrdinaryObjectCallableDeclaration(row.instruction.target);
    if (!declaration) return [];
    return [{ occurrence, call: row.instruction, feature: declaration.feature, buffer }];
  });
}

/** Where a buffer's operations are, with an async runtime body named as the plan it projects. */
function bufferRegion({ root, path }: NativeStringValueBuffer) {
  return { root: root.kind === "async-runtime" ? { ...root, kind: "async-plan" } : root, path };
}

function pairOperations(
  demands: NativeStringValueDemands,
  semantic: ReturnType<typeof operationRows>,
  projected: ReturnType<typeof operationRows>,
  semanticDefs: ReadonlyMap<IrValueId, Definition>,
  projectedDefs: ReadonlyMap<IrValueId, Definition>,
): readonly (readonly [number, number])[] {
  if (semantic.length !== projected.length) fail("semantic/projection property operation population differs");
  const compared = new Map<NativeStringValueBuffer, NativeStringValueBuffer>();
  return projected.map((row, index) => {
    const original = semantic[index]!;
    if (row.feature !== original.feature) fail("semantic/projection property operation order differs");
    // All operations of a buffer share its region, so only a new pair of buffers needs the comparison.
    if (compared.get(row.buffer) !== original.buffer) {
      same(
        bufferRegion(row.buffer),
        bufferRegion(original.buffer),
        "property operation region changed across projection",
      );
      compared.set(row.buffer, original.buffer);
    }
    same(row.call.target.binding, original.call.target.binding, "property binding changed across projection");
    same(row.call.site, original.call.site, "property source site changed across projection");
    if (row.feature === "js.object.bind-argument") {
      const indexKey = (call: IrInstrCall, defs: ReadonlyMap<IrValueId, Definition>): string => {
        const owner = nativeValueOriginal(call.args[0]!, defs, () => fail("cyclic arguments object"));
        const key = nativeValueOriginal(call.args[1]!, defs, () => fail("cyclic arguments index"))?.instruction;
        if (createFeature(owner) !== "js.object.create-arguments" || key?.kind !== "string.const")
          fail("parameter map requires the invocation's own arguments object and its literal index");
        const index = Number(key.value);
        if (!Number.isInteger(index) || index < 0 || index >= 0xffffffff || String(index) !== key.value)
          fail("parameter map requires a canonical argument position");
        return key.value;
      };
      same(
        indexKey(original.call, semanticDefs),
        indexKey(row.call, projectedDefs),
        "parameter map position changed across projection",
      );
    }
    if (row.feature === "js.object.has-resolved") {
      const hasValueOfKey = (call: IrInstrCall, definitions: ReadonlyMap<IrValueId, Definition>): boolean => {
        const key = nativeValueOriginal(call.args[1]!, definitions, () =>
          fail("cyclic resolved presence key"),
        )?.instruction;
        return key?.kind === "string.const" && key.value === "valueOf";
      };
      if (!hasValueOfKey(original.call, semanticDefs) || !hasValueOfKey(row.call, projectedDefs))
        fail("resolved HasProperty needs its exact valueOf key");
    }
    if (row.feature === SHARED_RECORD_INITIALIZER || row.feature === DISTINCT_RECORD_INITIALIZER) {
      same(
        requireFreshRecordKeys(original.call, semanticDefs, row.feature),
        requireFreshRecordKeys(row.call, projectedDefs, row.feature),
        "fresh record initializer keys changed across projection",
      );
    }
    if (row.feature.startsWith("js.object.define-")) {
      const originalMask = mask(original.call, semanticDefs),
        projectedMask = mask(row.call, projectedDefs);
      if (originalMask !== projectedMask) fail("descriptor presence/attribute mask changed across projection");
      if (row.feature === "js.object.define-accessor" && originalMask !== undefined) {
        for (const [bit, argument] of [
          [256, 2],
          [512, 3],
        ] as const) {
          if (!(originalMask & bit)) continue;
          same(
            descriptorHalfIdentity(demands, original.call.args[argument]!, semanticDefs),
            descriptorHalfIdentity(demands, row.call.args[argument]!, projectedDefs),
            "descriptor callable allocation changed across projection",
          );
        }
      }
    }
    return [row.occurrence, original.occurrence] as const;
  });
}

/** Authenticate the retained semantic plan and its execution separately against the original. */
function pairOwnerOperations(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  unitId: IrUnitId,
  executionDefs: ReadonlyMap<IrValueId, Definition>,
) {
  const semanticDefs = definitionsFor(demands, index, unitId, "program", "semantic");
  const semantic = operationRows(demands, index, unitId, "program", "semantic");
  const projectedDefs = definitionsFor(demands, index, unitId, "projection", "semantic");
  const projected = operationRows(demands, index, unitId, "projection", "semantic");
  pairOperations(demands, semantic, projected, semanticDefs, projectedDefs);
  const execution = operationRows(demands, index, unitId, "projection", "execution");
  return pairOperations(demands, semantic, execution, semanticDefs, executionDefs);
}

function getterAllocation(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  ownerUnitId: IrUnitId,
  getterValue: IrValueId,
  definitions: ReadonlyMap<IrValueId, Definition>,
) {
  const row = original(getterValue, definitions);
  if (!row || row.instruction.kind !== "closure.new") return undefined;
  const instruction = row.instruction;
  const binding = instruction.liftedFunc.binding;
  if (binding.kind !== "unit") return undefined;
  const liftedUnitId = binding.unitId;
  const lifted = index.owners.get(liftedUnitId)?.projectedFunction;
  if (!lifted?.closureSubtype || instruction.alloc === undefined) fail("getter has no actual lifted body/allocation");
  same(lifted.closureSubtype.signature, instruction.signature, "getter allocation/lifted signature differs");
  same(lifted.closureSubtype.captureFieldTypes, instruction.captureFieldTypes, "getter capture shape differs");
  if (instruction.captures.length !== instruction.captureFieldTypes.length) fail("getter capture operands incomplete");
  const allocation = preparedAllocationSites(demands.allocations).resolve(instruction.alloc);
  if (!allocation || allocation.kind !== "closure") fail("getter allocation lacks a live closure registry record");
  const site = demands.allocations.entries[allocation.id];
  if (site?.state !== "live" || site.site.id !== allocation.id) fail("getter canonical allocation row differs");
  same(site.site.type, instruction.resultType, "getter registry/occurrence type differs");
  const aliases = index.occurrences.get(ownerUnitId)!.filter((occurrence) => {
    const candidate = demands.occurrences[occurrence]!;
    const buffer = demands.buffers[candidate.bufferIndex]!;
    return (
      buffer.view === "projection" && nativeValueBufferSelected(index, buffer) && candidate.instruction === instruction
    );
  });
  if (aliases.length !== 1) fail("getter allocation occurrence is not unique in its selected owner");
  return {
    allocationOccurrence: row.occurrence,
    rawAllocationId: instruction.alloc,
    allocationId: allocation.id,
    liftedUnitId,
    signature: instruction.signature,
    captures: instruction.captures,
    captureTypes: instruction.captureFieldTypes,
  };
}

/** The operand of a [[Get]] that is the `this` of a getter it calls. */
const GET_RECEIVER: Readonly<Partial<Record<OrdinaryObjectRuntimeFeature, number>>> = {
  "js.object.get": 2,
  "js.object.get-index": 0,
};

function calculate(demands: NativeStringValueDemands) {
  const uses: NativeObjectAccessUse[] = [],
    getters: NativeObjectGetterDemand[] = [],
    gaps: NativeObjectAccessRequirements["gaps"][number][] = [];
  const index = indexNativeStringValueOwners(demands);
  const paired = new Map<number, number>();
  const ownerData = new Map<
    IrUnitId,
    { definitions: Map<IrValueId, Definition>; types: ReadonlyMap<IrValueId, IrType> }
  >();
  for (const owner of demands.owners) {
    const definitions = definitionsFor(demands, index, owner.unitId, "projection", "execution");
    for (const [current, original] of pairOwnerOperations(demands, index, owner.unitId, definitions))
      paired.set(current, original);
    ownerData.set(owner.unitId, { definitions, types: preparedValueTypes(owner.projectedFunction) });
  }
  for (const [occurrence, row] of demands.occurrences.entries()) {
    const buffer = demands.buffers[row.bufferIndex]!,
      call = row.instruction;
    if (buffer.view !== "projection" || call.kind !== "call" || !nativeValueBufferSelected(index, buffer)) continue;
    const declaration = irOrdinaryObjectCallableDeclaration(call.target);
    if (!declaration) continue;
    const feature = declaration.feature as OrdinaryObjectRuntimeFeature,
      unitId = buffer.ownerUnitId;
    const { definitions, types } = ownerData.get(unitId)!;
    const gap = (detail: string) => gaps.push({ occurrence, unitId, detail });
    const mismatch = nativeAsyncCallMismatch(call, declaration, types);
    if (mismatch) fail("ordinary callable differs from canonical declaration: " + mismatch);
    const creation = createsObject(feature) ? { instruction: call, occurrence } : original(call.args[0]!, definitions);
    const creationOccurrence = createFeature(creation) ? creation!.occurrence : undefined;
    if (creationOccurrence === undefined)
      gap("receiver needs its actual ordinary creation/alias provenance (slots and external flows are unresolved)");
    if (feature === "js.object.create-default")
      gap("default prototype requires its actual implicit-prototype companion");
    if (feature === "js.object.create-with-prototype" && !createFeature(original(call.args[0]!, definitions)))
      gap("explicit prototype needs its actual ordinary/null receiver provenance");
    let descriptorMask: number | undefined;
    if (feature.startsWith("js.object.define-")) {
      descriptorMask = mask(call, definitions);
      if (descriptorMask === undefined) gap("descriptor mask needs its actual exact-integer producer");
      else if (feature === "js.object.define-accessor" && !(descriptorMask & 768))
        fail("accessor descriptor has no explicit getter/setter presence");
    }
    let constantKey: string | undefined;
    // An element index is its own canonical key.
    if (!createsObject(feature) && !takesIndex(feature)) {
      const binding = feature === "js.object.global-binding-object";
      const key = original(call.args[binding ? 0 : 1]!, definitions)?.instruction;
      if (binding && key?.kind !== "string.const") fail("global binding key requires a literal name");
      if (key?.kind === "string.const") constantKey = key.value;
      const keyType = key?.resultType;
      if (
        key?.kind !== "string.const" &&
        keyType?.kind !== "string" &&
        !(keyType?.kind === "val" && keyType.val.kind === "i32" && keyType.val.symbol)
      )
        gap("property key needs its actual canonical String/Symbol producer");
    }
    const selector = selectorOf(call, definitions);
    const receiver = creation?.instruction;
    const receiverSelector =
      receiver?.kind === "call" &&
      irOrdinaryObjectCallableDeclaration(receiver.target)?.feature === "js.object.intrinsic"
        ? selectorOf(receiver, definitions)
        : undefined;
    const ownMisses =
      receiverSelector === undefined || constantKey === undefined
        ? undefined
        : constructorOwnMisses(NATIVE_INTRINSIC_SELECTORS[receiverSelector]!, constantKey);
    const receiverIntrinsicSelector =
      WHOLE_KEY_LIST_CONTRACTS.includes(feature) ||
      (constantKey === "prototype" && (feature === "js.object.set" || feature === "js.object.delete")) ||
      ((constantKey === "prototype" || constantKey === undefined) &&
        (feature === "js.object.get" || feature === "js.object.own-descriptor"))
        ? receiverSelector
        : undefined;
    uses.push({
      occurrence,
      semanticOccurrence: paired.get(occurrence)!,
      ownerUnitId: unitId,
      feature,
      ...(creationOccurrence === undefined ? {} : { creationOccurrence }),
      ...(descriptorMask === undefined ? {} : { descriptorMask }),
      ...(constantKey === undefined ? {} : { constantKey }),
      ...(selector === undefined ? {} : { selector }),
      ...(receiverIntrinsicSelector === undefined ? {} : { receiverIntrinsicSelector }),
      ...(ownMisses?.length ? { ownMisses } : {}),
    });
  }
  const descriptorsByOwner = new Map<IrUnitId, (NativeObjectAccessUse & { creationOccurrence: number })[]>();
  for (const descriptor of uses) {
    if (descriptor.feature !== "js.object.define-accessor" || descriptor.creationOccurrence === undefined) continue;
    const items = descriptorsByOwner.get(descriptor.ownerUnitId) ?? [];
    items.push({ ...descriptor, creationOccurrence: descriptor.creationOccurrence });
    descriptorsByOwner.set(descriptor.ownerUnitId, items);
  }
  for (const use of uses) {
    const receiver = GET_RECEIVER[use.feature];
    if (receiver === undefined || use.creationOccurrence === undefined) continue;
    const call = demands.occurrences[use.occurrence]!.instruction as IrInstrCall;
    const { definitions } = ownerData.get(use.ownerUnitId)!;
    const roots = new Set<number>();
    let current: number | undefined = use.creationOccurrence;
    while (current !== undefined) {
      if (roots.has(current)) fail("cyclic ordinary creation/prototype association");
      roots.add(current);
      const creation = demands.occurrences[current]!.instruction as IrInstrCall;
      if (irOrdinaryObjectCallableDeclaration(creation.target)?.feature !== "js.object.create-with-prototype") break;
      const parent = original(creation.args[0]!, definitions);
      current = createFeature(parent) ? parent!.occurrence : undefined;
    }
    const descriptors = descriptorsByOwner.get(use.ownerUnitId);
    if (descriptors === undefined) continue;
    for (const descriptor of descriptors) {
      if (!roots.has(descriptor.creationOccurrence) || !((descriptor.descriptorMask ?? 0) & 256)) continue;
      const definition = demands.occurrences[descriptor.occurrence]!.instruction as IrInstrCall,
        getterValue = definition.args[2]!;
      const allocation = getterAllocation(demands, index, use.ownerUnitId, getterValue, definitions);
      if (!allocation) {
        const value = original(getterValue, definitions)?.instruction;
        if (value?.kind === "const" && value.value.kind === "undefined") continue;
        gaps.push({
          occurrence: descriptor.occurrence,
          unitId: use.ownerUnitId,
          detail: "getter needs its actual selected source closure allocation/undefined provenance",
        });
        continue;
      }
      getters.push({
        getOccurrence: use.occurrence,
        ownerUnitId: use.ownerUnitId,
        receiver: call.args[receiver]!,
        creationOccurrence: descriptor.creationOccurrence,
        definitionOccurrence: descriptor.occurrence,
        getterValue,
        ...allocation,
        actualArity: 0,
      });
    }
  }
  return { uses, getters, gaps };
}

/** Issued descriptive demands; the parent still must close every receiver/provider gap. */
export function deriveNativeObjectAccessRequirements(
  program: PreparedIrProgram,
  projection: PreparedIrProgramRuntimeProjection,
): NativeObjectAccessRequirements {
  const demands = collectNativeStringValueDemands(program, projection);
  return packs.check(demands, () => issueRequirements(demands));
}
function issueRequirements(demands: NativeStringValueDemands): NativeObjectAccessRequirements {
  const { program } = demands,
    data = calculate(demands);
  const snapshot = freezePreparedIrValue(data) as typeof data;
  const pack = Object.freeze({
    key: "native-object-access",
    demands,
    ...snapshot,
    completionScope: "ordinary-object-read-prerequisite" as const,
  });
  issued.set(pack, {
    demands,
    dataSnapshot: snapshot,
    authentication: settledAtIssue(pack),
  });
  return pack;
}
export function assertNativeObjectAccessRequirementsCurrent(pack: NativeObjectAccessRequirements): void {
  const owner = issued.get(pack);
  if (!owner || owner.demands !== pack.demands) fail("unissued or detached object-access requirements");
  checkUnlessSettled(owner.authentication, pack, () => checkCurrent(pack, owner));
}
function checkCurrent(pack: NativeObjectAccessRequirements, owner: Issued): void {
  const fresh = collectNativeStringValueDemands(pack.demands.program, pack.demands.projection);
  same(fresh, pack.demands, "complete occurrence census changed");
  if (
    fresh.allocations !== pack.demands.allocations ||
    fresh.owners.some(
      (row, i) =>
        row.programFunction !== pack.demands.owners[i]?.programFunction ||
        row.projectedFunction !== pack.demands.owners[i]?.projectedFunction,
    ) ||
    fresh.buffers.some((row, i) => row.instructions !== pack.demands.buffers[i]?.instructions) ||
    fresh.occurrences.some((row, i) => row.instruction !== pack.demands.occurrences[i]?.instruction)
  )
    fail("borrowed source identities changed");
  // The pack's own rows are the snapshot's own objects, so only a re-derivation can differ from it (#7828).
  same(calculate(fresh), owner.dataSnapshot, "current object requirements differ");
}
