// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { firstAppendedBy } from "./appended.js";
import {
  preparedIrTypeKeys,
  preparedIrCallableSignature,
  preparedIrClassLayoutKey,
} from "../program/abi-signatures.js";
export {
  preparedIrTypeKey,
  preparedIrDataKey,
  preparedIrClassLayoutKey,
  preparedIrCallableSignature,
} from "../program/abi-signatures.js";
import { createIrBindingId } from "../identity-values.js";
import { callablePlanAbi } from "../program/callable-results.js";
import { preparedIrProgramCallableResults } from "../program-callable-contract.js";
import type { IrBindingId, IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitInventory } from "../../shared/contracts/ir-unit-inventory.js";
import { irCallableBindingKey, irUnitCallableBindingId, irUnitFuncRef } from "../callable-bindings.js";
import { irClassTypeRef, irGlobalBindingKey, irTypeBindingKey } from "../abi-bindings.js";
import type { PreparedIrModule as IrModule } from "../runtime/contracts/prepared.js";
import { irVal, type IrType } from "../core/types.js";
import type { IrGlobalRef } from "../core/value-references.js";
import type { IrModuleInitPlan } from "../program/startup.js";
import type { ProgramAbiDerivedUnitRecord } from "../program/abi.js";
import { isDeeplyFrozenPreparedIrValue, PreparedIrProgramInvariantError } from "./program.js";
import { sameAliasEntry, sameFunctionEntry, sameGlobalEntry } from "./program-abi-reuse.js";
import { sealedClasses } from "./program-sealed-classes.js";
import type { PreparedIrAbiEntry } from "../program/prepared-contracts.js";
import type { TypedIrProgramGlobal } from "../program/input-contracts.js";
import type { IrProgramCallableBindingRecord } from "../program/callable-bindings.js";
import type { IrRuntimeCallableDeclaration } from "../runtime-callable-declarations.js";
import { irRuntimeCallableHasNoSlot } from "../runtime/native-async-callables.js";
import type { IrRuntimeSupport } from "../program/runtime-support.js";
import { numberFormatRadixSupportDeclarations } from "../program/formatter-support.js";
import {
  assertPreparedIrRuntimeCallableDeclaration,
  preparedIrRuntimeAbiAnchor,
  preparedIrRuntimeCallableBindingId,
} from "../program-runtime-abi.js";

export { preparedIrDraftAbiLookup } from "../program/draft-abi-lookup.js";

export interface PrepareIrProgramAbiInput {
  readonly inventory: IrUnitInventory;
  readonly ir: IrModule;
  readonly derivedUnits: readonly ProgramAbiDerivedUnitRecord[];
  readonly globals: readonly TypedIrProgramGlobal[];
  readonly startup: readonly IrModuleInitPlan[];
  readonly callables: readonly IrProgramCallableBindingRecord[];
  readonly runtimeSupport?: IrRuntimeSupport;
}

/**
 * (#9375) Only after the whole-program producer has frozen its functions.
 * The plans below contain primitive keys and fresh records. Source callables
 * also own their parameter list and refer only to the frozen function's
 * types, results and plan ABI. An alias shares its target's contract.
 * Share global contracts only when both borrowed parts already qualify for reuse.
 */
export function sealSourceEntries(entries: readonly PreparedIrAbiEntry[]) {
  for (const entry of entries) {
    if (Object.isFrozen(entry)) continue;
    const { plan, contract } = entry;
    const { intent } = plan;
    if (intent.kind === "callable" && (intent.origin === "source" || intent.origin === "module-alias")) {
      const { signature } = intent;
      Object.freeze(signature.params);
      Object.freeze(signature.results);
      Object.freeze(signature);
      // Optimization can replace an equal result list. Only the list
      // still owned by a frozen body is safe to keep without copying.
      if (intent.origin === "source" && contract.kind === "callable" && Object.isFrozen(contract.results)) {
        Object.freeze(contract.params);
        Object.freeze(contract);
      }
    } else if (intent.kind === "global" && intent.origin === "source") {
      if (
        contract.kind === "global" &&
        isDeeplyFrozenPreparedIrValue(contract.ref) &&
        isDeeplyFrozenPreparedIrValue(contract.type)
      )
        Object.freeze(contract);
    } else continue;
    Object.freeze(plan.order);
    Object.freeze(intent);
    Object.freeze(plan);
    if (Object.isFrozen(contract)) Object.freeze(entry);
  }
}

/** Produce semantic contracts from declared bodies/storage, never from a call's guessed usage. */
export function prepareIrProgramAbiEntries(
  input: PrepareIrProgramAbiInput,
  runtimeDeclarations: readonly IrRuntimeCallableDeclaration[] = [],
  previous?: readonly PreparedIrAbiEntry[],
): readonly PreparedIrAbiEntry[] {
  return completeAbi(input, runtimeDeclarations, sourceAbi(input, previous));
}

/** The optimizer can change bodies without changing a single signature.
 * Retain only the declarations, never the input bodies. The private draft
 * keeps its inventory, globals and aliases. The class, export, support and
 * runtime entries always come from the current program. */
export function draftProgramAbi(
  source: PrepareIrProgramAbiInput,
  declarations: readonly IrRuntimeCallableDeclaration[],
  previous?: readonly PreparedIrAbiEntry[],
) {
  const part = sourceAbi(source, previous);
  const { inventory, globals, callables } = source;
  const count = source.ir.functions.length;
  const ordinary = !source.derivedUnits.length;
  const draft = completeAbi(source, declarations, part);
  return {
    draft,
    finish(input: PrepareIrProgramAbiInput, runtime: readonly IrRuntimeCallableDeclaration[]) {
      if (
        ordinary &&
        !input.derivedUnits.length &&
        input.inventory === inventory &&
        input.globals === globals &&
        input.callables === callables &&
        input.ir.functions.length === count &&
        input.ir.functions.every((fn, i) => sameFunctionEntry(part.entries[i]!, fn))
      )
        return completeAbi(input, runtime, part);
      return prepareIrProgramAbiEntries(input, runtime, previous);
    },
  };
}

function sourceAbi(input: PrepareIrProgramAbiInput, previous?: readonly PreparedIrAbiEntry[]) {
  const entries: PreparedIrAbiEntry[] = [];
  const typeKey = preparedIrTypeKeys();
  const sourceOrders = new Map(input.inventory.sources.map((source) => [source.id, source.order]));
  const nextOrder = new Map<IrSourceId, number>();
  const order = (sourceId: IrSourceId, counts = nextOrder) => {
    const sourceOrder = sourceOrders.get(sourceId);
    if (sourceOrder === undefined)
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `ABI owner ${sourceId} is not a program source`,
      );
    const declarationOrder = counts.get(sourceId) ?? nextOrder.get(sourceId) ?? 0;
    counts.set(sourceId, declarationOrder + 1);
    return { sourceOrder, declarationOrder };
  };
  const sourceIds = new Map(
    [...input.derivedUnits, ...input.inventory.allUnits].map((unit): [IrUnitId, IrSourceId] => [
      unit.id,
      unit.sourceId,
    ]),
  );
  const sourceOf = (unitId: IrUnitId): IrSourceId => {
    const sourceId = sourceIds.get(unitId);
    if (!sourceId)
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `ABI body ${unitId} has no declared provenance`,
      );
    return sourceId;
  };
  for (const fn of input.ir.functions) {
    const position = order(sourceOf(fn.unitId));
    const prior = previous?.[entries.length];
    if (prior && sameFunctionEntry(prior, fn, position)) {
      entries.push(prior);
      continue;
    }
    const ref = irUnitFuncRef(fn);
    const params = fn.params.map((param) => param.type);
    const results = preparedIrProgramCallableResults(fn);
    entries.push({
      plan: {
        id: irUnitCallableBindingId(fn.unitId),
        order: position,
        displayName: fn.name,
        structuralReferenceKey: irCallableBindingKey(ref.binding),
        slotPolicy: "required",
        slotSpace: "function",
        intent: {
          kind: "callable",
          origin: "source",
          unitId: fn.unitId,
          signature: preparedIrCallableSignature(params, results, typeKey),
        },
      },
      contract: {
        kind: "callable",
        ref,
        params,
        results,
        ...callablePlanAbi(fn.asyncPlan),
      },
    });
  }
  for (const { binding, identity } of input.globals) {
    const storage: [IrGlobalRef, IrType][] = [[binding.globalRef, binding.type]];
    if (binding.tdzGlobalRef) storage.push([binding.tdzGlobalRef, irVal({ kind: "i32" })]);
    for (const [ref, type] of storage) {
      const position = order(identity.sourceId);
      const prior = previous?.[entries.length];
      if (prior && sameGlobalEntry(prior, position, identity, ref, type)) {
        entries.push(prior);
        continue;
      }
      entries.push({
        plan: {
          id: ref.binding.bindingId,
          order: position,
          displayName: ref.name,
          structuralReferenceKey: irGlobalBindingKey(ref.binding),
          slotPolicy: "required",
          slotSpace: "global",
          intent: {
            kind: "global",
            origin: "source",
            sourceId: identity.sourceId,
            unitId: identity.storageOwnerUnitId,
            valueType: typeKey(type),
            mutable: true,
          },
        },
        contract: { kind: "global", ref, type, mutable: true },
      });
    }
  }
  const priorTarget = previous && firstAppendedBy(previous, (entry) => entry.plan.id);
  const declared = firstAppendedBy(entries, (entry) => entry.plan.id);
  for (const alias of input.callables) {
    if (alias.kind === "source") continue;
    const target = declared(alias.canonicalBindingId);
    if (!target || target.contract.kind !== "callable")
      throw new PreparedIrProgramInvariantError(
        "invalid-prepared-data",
        `callable alias ${alias.bindingId} has no declared body contract`,
      );
    const position = order(alias.sourceId);
    const prior = previous?.[entries.length];
    if (prior && priorTarget?.(alias.canonicalBindingId) === target && sameAliasEntry(prior, position, alias)) {
      entries.push(prior);
      continue;
    }
    entries.push({
      plan: {
        id: alias.bindingId,
        order: position,
        displayName: alias.localName,
        slotPolicy: "alias",
        aliasOf: alias.canonicalBindingId,
        intent: {
          kind: "callable",
          origin: "module-alias",
          sourceId: alias.sourceId,
          aliasKind: alias.kind,
          targetUnitId: alias.targetUnitId,
          signature: preparedIrCallableSignature(target.contract.params, target.contract.results, typeKey),
        },
      },
      contract: target.contract,
    });
  }
  return { entries, sourceOf, order };
}

function completeAbi(
  input: PrepareIrProgramAbiInput,
  runtimeDeclarations: readonly IrRuntimeCallableDeclaration[],
  part: ReturnType<typeof sourceAbi>,
) {
  const entries = part.entries.slice();
  // Only the few sources with extra declarations need new counters.
  const tail = new Map<IrSourceId, number>();
  const order = (id: IrSourceId) => part.order(id, tail);
  const { sourceOf } = part;
  const typeKey = preparedIrTypeKeys();
  for (const { shape, ownerUnitId } of sealedClasses(input.ir.functions)) {
    const ref = irClassTypeRef(shape.classId, shape.className);
    entries.push({
      plan: {
        id: ref.binding.bindingId,
        order: order(sourceOf(ownerUnitId)),
        displayName: ref.name,
        structuralReferenceKey: irTypeBindingKey(ref.binding),
        slotPolicy: "required",
        slotSpace: "type",
        intent: { kind: "class", classId: shape.classId, layoutKey: preparedIrClassLayoutKey(shape), ownerUnitId },
      },
      contract: { kind: "class", ref, shape },
    });
  }
  const entrySource =
    input.inventory.sources.find((source) => source.kind === "entry") ?? input.inventory.sources.at(-1);
  if (entrySource) {
    const exports = new Map<string, IrBindingId>();
    for (const item of input.startup.find((plan) => plan.sourceId === entrySource.id)?.exports ?? [])
      if (item.targetBindingId) exports.set(item.externalName, item.targetBindingId);
    // (#7829) The entry's own plan resolves its local exports, a function exported as its value to its home; an alias
    // adds only the targets that plan cannot name (a re-export).
    for (const alias of input.callables)
      if (alias.sourceId === entrySource.id && alias.kind === "export-alias" && !exports.has(alias.localName))
        exports.set(alias.localName, alias.canonicalBindingId);
    for (const [externalName, targetId] of exports) {
      entries.push({
        plan: {
          id: createIrBindingId({ ownerId: entrySource.id, domain: "export", role: externalName }),
          order: order(entrySource.id),
          displayName: externalName,
          slotPolicy: "alias",
          aliasOf: targetId,
          intent: { kind: "export", externalName, targetId },
        },
        contract: { kind: "export", externalName, targetId },
      });
    }
  }
  // These are real type/function declarations, never ordinary source units or
  // slotless runtime intents. Keep the canonical runtime tail after this vector.
  for (const batch of input.runtimeSupport?.batches ?? []) {
    const declaration = numberFormatRadixSupportDeclarations(batch.sourceId);
    const type = declaration.scratch.type;
    entries.push({
      plan: {
        id: type.ref.binding.bindingId,
        order: order(batch.sourceId),
        displayName: type.ref.name,
        structuralReferenceKey: irTypeBindingKey(type.ref.binding),
        slotPolicy: "required",
        slotSpace: "type",
        intent: { kind: "type", shapeKey: typeKey(type) },
      },
      contract: { kind: "type", ref: type.ref, type },
    });
    for (const callable of [...declaration.kernels, declaration.implementation]) {
      if (callable.ref.binding.kind !== "support")
        throw new PreparedIrProgramInvariantError("invalid-prepared-data", "formatter callable lacks support binding");
      entries.push({
        plan: {
          id: callable.ref.binding.bindingId,
          order: order(batch.sourceId),
          displayName: callable.ref.name,
          structuralReferenceKey: irCallableBindingKey(callable.ref.binding),
          slotPolicy: "required",
          slotSpace: "function",
          intent: {
            kind: "callable",
            origin: "support",
            sourceId: batch.sourceId,
            signature: preparedIrCallableSignature(callable.params, callable.results, typeKey),
          },
        },
        contract: { kind: "callable", ref: callable.ref, params: callable.params, results: callable.results },
      });
    }
  }
  const runtimeKeys = new Set<string>();
  for (const declaration of [...runtimeDeclarations].sort((left, right) =>
    irCallableBindingKey(left.ref.binding).localeCompare(irCallableBindingKey(right.ref.binding)),
  )) {
    assertPreparedIrRuntimeCallableDeclaration(declaration);
    const key = irCallableBindingKey(declaration.ref.binding);
    if (runtimeKeys.has(key))
      throw new PreparedIrProgramInvariantError("invalid-prepared-data", `runtime ABI duplicates declaration ${key}`);
    runtimeKeys.add(key);
    const anchor = preparedIrRuntimeAbiAnchor(input.inventory);
    entries.push({
      plan: {
        id: preparedIrRuntimeCallableBindingId(input.inventory, declaration.ref),
        order: order(anchor.id),
        displayName: declaration.ref.name,
        structuralReferenceKey: key,
        ...(irRuntimeCallableHasNoSlot(declaration.ref)
          ? { slotPolicy: "none" as const }
          : { slotPolicy: "required" as const, slotSpace: "function" as const }),
        intent: {
          kind: "callable",
          origin: declaration.ref.binding.kind === "intrinsic" ? "intrinsic" : "runtime",
          signature: preparedIrCallableSignature(declaration.params, declaration.results, typeKey),
        },
      },
      contract: { kind: "callable", ref: declaration.ref, params: declaration.params, results: declaration.results },
    });
  }
  return entries;
}
