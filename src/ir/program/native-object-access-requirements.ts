// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { AllocSiteId, IrClosureSignature, IrInstrCall, IrType, IrValueId } from "../core/nodes.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { adjacentStores } from "../analysis/adjacent-stores.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { preparedAllocationSites } from "./prepared-allocations.js";
import {
  FRESH_RECORD_VALUES,
  SHARED_RECORD_INITIALIZER,
  DISTINCT_RECORD_INITIALIZER,
  type FreshRecordInitializer,
} from "../../shared/contracts/ordinary-record-layout.js";
import { freshOrdinaryRecordSlots } from "./fresh-ordinary-record-plan.js";
import { takesIndex } from "../../shared/contracts/index-operations.js";
import { calledIntrinsic } from "../core/node-questions.js";
import { IR_ASYNC_NUMBER_TO_STRING_FN } from "../core/async-callables.js";
import { createsObject, irOrdinaryObjectCallableDeclaration } from "../runtime/ordinary-object-callables.js";
import { WHOLE_KEY_LIST_CONTRACTS, type OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";
import { nativeAsyncCallMismatch } from "../runtime/native-async-callables.js";
import {
  occurrenceAt,
  occurrencesOfKind,
  borrowsSameObjects,
  collectNativeStringValueDemands,
  indexNativeStringValueOwners,
  type NativeStringValueBuffer,
  type NativeStringValueBufferPath,
  type NativeStringValueDemands,
  type NativeStringValueOwner,
  type NativeStringValueOwnerIndex,
} from "./native-string-value-demands.js";
import { freezePreparedIrValue, preparedIrDataMismatch } from "./data.js";
import type { PreparedIrProgram, PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";
import { preparedValueTypes } from "./prepared-value-types.js";
import {
  isIssuedTypedIrProgram,
  checkUnlessSettled,
  settledAtIssue,
  settledChecks,
  type PreparedIrSettlement,
} from "./settled-verdict.js";

import {
  indexNativeValueDefinitions,
  type NativeValueDefinitions,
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
  /** (#10221) The key is the text of a number, in a program whose other keys are spelled. */
  readonly isNumberKey?: true;
  /** (#7354 G1) A selector contract's constant selector, its last argument (`js.object.intrinsic`'s id). */
  readonly selector?: number;
  /** Direct realm intrinsic receiver of a potential `prototype` read or a constant write/delete of it. */
  readonly receiverIntrinsicSelector?: number;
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
function original(value: IrValueId, definitions: NativeValueDefinitions): Definition | undefined {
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
function mask(call: IrInstrCall, definitions: NativeValueDefinitions): number | undefined {
  const row = definitions.get(call.args[call.args.length - 1]!);
  if (row?.instruction.kind !== "const" || row.instruction.value.kind !== "f64") return undefined;
  const value = row.instruction.value.value;
  return Number.isInteger(value) && value >= 0 && value <= 1023 ? value : undefined;
}

function selectorOf(call: IrInstrCall, definitions: NativeValueDefinitions): number | undefined {
  const operand = call.args.at(-1);
  const last = operand === undefined ? undefined : original(operand, definitions)?.instruction;
  return last?.kind === "const" && last.value.kind === "i32" ? last.value.value : undefined;
}

/** Read the assignment order and verify that the packed slots agree with its literal keys. */
function requireFreshRecordKeys(
  call: IrInstrCall,
  definitions: NativeValueDefinitions,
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
  );
}

function descriptorHalfIdentity(
  demands: NativeStringValueDemands,
  value: IrValueId,
  definitions: NativeValueDefinitions,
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
  const rows = [];
  for (const { occurrence, bufferIndex, instruction: call } of occurrencesOfKind(demands, ["call"], unitId, index)) {
    const buffer = demands.buffers.at(bufferIndex)!;
    if (buffer.view !== view || !nativeValueBufferSelected(index, buffer, representation)) continue;
    const declaration = irOrdinaryObjectCallableDeclaration(call.target);
    if (declaration) rows.push({ occurrence, call, feature: declaration.feature, declaration, bufferIndex });
  }
  return rows;
}

/** The root of a buffer, with an async runtime body named as the plan it projects. */
const regionRoot = ({ root }: NativeStringValueBuffer) =>
  root.kind === "async-runtime" ? { ...root, kind: "async-plan" } : root;

/**
 * Whether two buffers stand at the same place below their roots. `equal` holds the pairs already found equal: buffers
 * share the path of what they are nested in, and a long `else if` chain nests as deep as it is long.
 */
function samePath(
  left: NativeStringValueBufferPath | undefined,
  right: NativeStringValueBufferPath | undefined,
  equal: Map<NativeStringValueBufferPath, NativeStringValueBufferPath>,
): boolean {
  while (left && right && equal.get(left) !== right) {
    if (left.instructionIndex !== right.instructionIndex || left.childBufferIndex !== right.childBufferIndex)
      return false;
    equal.set(left, right);
    left = left.within;
    right = right.within;
  }
  return (left === undefined) === (right === undefined);
}

function pairOperations(
  demands: NativeStringValueDemands,
  semantic: ReturnType<typeof operationRows>,
  projected: ReturnType<typeof operationRows>,
  semanticDefs: NativeValueDefinitions,
  projectedDefs: NativeValueDefinitions,
) {
  if (semantic.length !== projected.length) fail("semantic/projection property operation population differs");
  const compared = new Map<number, number>();
  const equalPaths = new Map<NativeStringValueBufferPath, NativeStringValueBufferPath>();
  return projected.map((row, index) => {
    const original = semantic[index]!;
    if (row.feature !== original.feature) fail("semantic/projection property operation order differs");
    // All operations of a buffer share its region, so only a new pair of buffers needs the comparison.
    if (compared.get(row.bufferIndex) !== original.bufferIndex) {
      const changed = "property operation region changed across projection";
      const buffer = demands.buffers.at(row.bufferIndex)!;
      const originalBuffer = demands.buffers.at(original.bufferIndex)!;
      same(regionRoot(buffer), regionRoot(originalBuffer), changed);
      if (!samePath(buffer.path, originalBuffer.path, equalPaths)) fail(changed);
      compared.set(row.bufferIndex, original.bufferIndex);
    }
    same(row.call.target.binding, original.call.target.binding, "property binding changed across projection");
    same(row.call.site, original.call.site, "property source site changed across projection");
    if (row.feature === "js.object.bind-argument") {
      const indexKey = (call: IrInstrCall, defs: NativeValueDefinitions): string => {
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
    return [row, original.occurrence] as const;
  });
}

/** Pair the execution, and with the self-checks the retained semantic plan, with the original. */
function pairOwnerOperations(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  unitId: IrUnitId,
  executionDefs: NativeValueDefinitions,
) {
  const semanticDefs = definitionsFor(demands, index, unitId, "program", "semantic");
  const semantic = operationRows(demands, index, unitId, "program", "semantic");
  // Only the execution is read later. That the retained plan is still the original one is a self-check (#7380).
  if (preparedValidationEnabled())
    pairOperations(
      demands,
      semantic,
      operationRows(demands, index, unitId, "projection", "semantic"),
      semanticDefs,
      definitionsFor(demands, index, unitId, "projection", "semantic"),
    );
  const execution = operationRows(demands, index, unitId, "projection", "execution");
  return pairOperations(demands, semantic, execution, semanticDefs, executionDefs);
}

function getterAllocation(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  ownerUnitId: IrUnitId,
  getterValue: IrValueId,
  definitions: NativeValueDefinitions,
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
  const aliases = [...occurrencesOfKind(demands, ["closure.new"], ownerUnitId, index)].filter((candidate) => {
    const buffer = demands.buffers.at(candidate.bufferIndex)!;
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

interface ObjectRows {
  readonly uses: NativeObjectAccessUse[];
  readonly getters: NativeObjectGetterDemand[];
  readonly gaps: NativeObjectAccessRequirements["gaps"][number][];
  readonly getterGaps: NativeObjectAccessRequirements["gaps"][number][];
}

function calculate(demands: NativeStringValueDemands) {
  const index = indexNativeStringValueOwners(demands);
  const typed = isIssuedTypedIrProgram(demands.program);
  const rows: ObjectRows = { uses: [], getters: [], gaps: [], getterGaps: [] };
  for (const owner of demands.owners) {
    // Both views have unique definitions and no operation to pair.
    if (typed && adjacentStores(owner.programFunction) && adjacentStores(owner.projectedFunction)) continue;
    readOwner(demands, index, owner, rows);
  }

  // Getter diagnostics follow the ordinary gaps of every owner, just as in the two whole-program walks.
  for (const gap of rows.getterGaps) rows.gaps.push(gap);
  return { uses: rows.uses, getters: rows.getters, gaps: rows.gaps };
}

function readOwner(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  { unitId, projectedFunction }: NativeStringValueOwner,
  { uses, getters, gaps, getterGaps }: ObjectRows,
): void {
  const start = uses.length;
  const definitions = definitionsFor(demands, index, unitId, "projection", "execution");
  const pairs = pairOwnerOperations(demands, index, unitId, definitions);
  // Descriptive inputs still need the conflicting-SSA-type check, even for an owner without object operations.
  if (!pairs.length && isIssuedTypedIrProgram(demands.program)) return;
  const types = preparedValueTypes(projectedFunction);
  const descriptors: (NativeObjectAccessUse & { creationOccurrence: number })[] = [];
  for (const [{ occurrence, call, declaration }, semanticOccurrence] of pairs) {
    const feature = declaration.feature as OrdinaryObjectRuntimeFeature;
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
    let isNumberKey = false;
    // An element index is its own canonical key.
    if (!createsObject(feature) && !takesIndex(feature)) {
      const binding = feature === "js.object.global-binding-object";
      const key = original(call.args[binding ? 0 : 1]!, definitions)?.instruction;
      if (binding && key?.kind !== "string.const") fail("global binding key requires a literal name");
      if (key?.kind === "string.const") constantKey = key.value;
      isNumberKey =
        Array.isArray(demands.program.askedKeys) && !!key && calledIntrinsic(key) === IR_ASYNC_NUMBER_TO_STRING_FN;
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
    const receiverIntrinsicSelector =
      WHOLE_KEY_LIST_CONTRACTS.includes(feature) ||
      feature === "js.object.test-integrity" ||
      (constantKey === "prototype" && (feature === "js.object.set" || feature === "js.object.delete")) ||
      ((constantKey === "prototype" || constantKey === undefined) &&
        (feature === "js.object.get" || feature === "js.object.own-descriptor"))
        ? receiverSelector
        : undefined;
    const use = {
      occurrence,
      semanticOccurrence,
      ownerUnitId: unitId,
      feature,
      ...(creationOccurrence === undefined ? {} : { creationOccurrence }),
      ...(descriptorMask === undefined ? {} : { descriptorMask }),
      ...(constantKey === undefined ? {} : { constantKey }),
      ...(isNumberKey ? { isNumberKey } : {}),
      ...(selector === undefined ? {} : { selector }),
      ...(receiverIntrinsicSelector === undefined ? {} : { receiverIntrinsicSelector }),
    };
    uses.push(use);
    if (feature === "js.object.define-accessor" && creationOccurrence !== undefined)
      descriptors.push({ ...use, creationOccurrence });
  }
  for (let i = start; i < uses.length; i++) {
    const use = uses[i]!;
    const receiver = GET_RECEIVER[use.feature];
    if (receiver === undefined || use.creationOccurrence === undefined) continue;
    const call = occurrenceAt(demands, use.occurrence)!.instruction as IrInstrCall;
    const roots = new Set<number>();
    let current: number | undefined = use.creationOccurrence;
    while (current !== undefined) {
      if (roots.has(current)) fail("cyclic ordinary creation/prototype association");
      roots.add(current);
      const creation = occurrenceAt(demands, current)!.instruction as IrInstrCall;
      if (irOrdinaryObjectCallableDeclaration(creation.target)?.feature !== "js.object.create-with-prototype") break;
      const parent = original(creation.args[0]!, definitions);
      current = createFeature(parent) ? parent!.occurrence : undefined;
    }
    for (const descriptor of descriptors) {
      if (!roots.has(descriptor.creationOccurrence) || !((descriptor.descriptorMask ?? 0) & 256)) continue;
      const definition = occurrenceAt(demands, descriptor.occurrence)!.instruction as IrInstrCall,
        getterValue = definition.args[2]!;
      const allocation = getterAllocation(demands, index, use.ownerUnitId, getterValue, definitions);
      if (!allocation) {
        const value = original(getterValue, definitions)?.instruction;
        if (value?.kind === "const" && value.value.kind === "undefined") continue;
        getterGaps.push({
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
}

/** These arrays are private until issue. Replace each row with its detached snapshot as we go, including any
 * borrowed getter signatures and captures, so we never hold two complete populations of rows. */
function snapshotRows<T>(rows: T[]): readonly T[] {
  for (let index = 0; index < rows.length; index++) rows[index] = freezePreparedIrValue(rows[index]) as T;
  return Object.freeze(rows);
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
  const data = calculate(demands);
  const snapshot = Object.freeze({
    uses: snapshotRows(data.uses),
    getters: snapshotRows(data.getters),
    gaps: snapshotRows(data.gaps),
  });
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
  if (!borrowsSameObjects(fresh, pack.demands)) fail("borrowed source identities changed");
  // The pack's own rows are the snapshot's own objects, so only a re-derivation can differ from it (#7828).
  same(calculate(fresh), owner.dataSnapshot, "current object requirements differ");
}
