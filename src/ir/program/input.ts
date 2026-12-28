// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { AllocSiteRegistry, copyIrPreparationData } from "../analysis/alloc-registry.js";
import { preparedIrDataMismatch } from "./data.js";
import { PreparedIrProgramInvariantError } from "./errors.js";
import type { TypedIrProgramInput, TypedIrProgramOptions } from "./input-contracts.js";
import { assertPreparedSourceMap } from "./validation.js";
import { assertIrRuntimeSupport } from "./runtime-support.js";

function invalid(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", detail);
}

function fields(value: object, required: readonly string[], optional: readonly string[] = []): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("typed input requires a data record");
  const actual = Reflect.ownKeys(value);
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    actual.some((key) => typeof key !== "string" || (!required.includes(key) && !optional.includes(key)))
  )
    invalid(`typed input has missing or foreign fields (expected ${required.join(",")})`);
  if (actual.some((key) => !("value" in Object.getOwnPropertyDescriptor(value, key)!)))
    invalid("typed input has an accessor field");
}

function dense(value: readonly unknown[]): void {
  if (!Array.isArray(value)) invalid("typed input requires an array");
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) invalid("typed input has a missing population slot");
}

/** Ambiguity is a miss. A duplicate on an unrelated key must not hide a valid owner. */
function uniqueBy<T, K>(rows: readonly T[], keyOf: (row: T) => K): ReadonlyMap<K, T | undefined> {
  const index = new Map<K, T | undefined>();
  for (const row of rows) {
    const key = keyOf(row);
    index.set(key, index.has(key) ? undefined : row);
  }
  return index;
}

type Startup = TypedIrProgramInput["startup"][number];
function declarationsOf(plan: Startup) {
  dense(plan.bindings);
  return uniqueBy(plan.bindings, (entry) => entry.globalBindingId);
}

/** A string-shaped owner is not evidence of ownership by this source's startup. */
function assertGlobalStorage(input: TypedIrProgramInput): void {
  if (!input.globals.length) return;
  const sources = uniqueBy(input.inventory.sources, (record) => record.id);
  const startups = uniqueBy(input.startup, (plan) => plan.sourceId);
  const originals = uniqueBy(input.inventory.allUnits, (unit) => unit.id);
  const terminals = uniqueBy(input.inventory.terminalUnits, (unit) => unit.id);
  const declarations = new Map<Startup, ReturnType<typeof declarationsOf>>();
  const storageIds = new Set<string>();
  for (const { binding, identity } of input.globals) {
    const plan = startups.get(identity.sourceId);
    const owner = originals.get(identity.storageOwnerUnitId);
    const terminal = terminals.get(identity.storageOwnerUnitId);
    if (
      !sources.get(identity.sourceId) ||
      !plan ||
      plan.unitId !== identity.storageOwnerUnitId ||
      !owner ||
      !terminal ||
      owner.kind !== "module-init" ||
      owner.sourceId !== identity.sourceId ||
      !owner.terminal ||
      owner.terminalOwnerId !== identity.storageOwnerUnitId ||
      preparedIrDataMismatch(owner, terminal) !== undefined
    )
      invalid("typed global lacks its exact inventoried source storage owner");
    const value = binding.globalRef;
    const tdz = binding.tdzGlobalRef;
    if (
      value?.kind !== "global" ||
      value.binding?.kind !== "source" ||
      typeof value.binding.bindingId !== "string" ||
      (tdz !== null &&
        (tdz?.kind !== "global" || tdz.binding?.kind !== "source" || typeof tdz.binding.bindingId !== "string"))
    )
      invalid("typed global requires source-owned value/TDZ references");
    let entries = declarations.get(plan);
    if (!entries) {
      entries = declarationsOf(plan);
      declarations.set(plan, entries);
    }
    const declaration = entries.get(value.binding.bindingId);
    if (!declaration || declaration.tdzBindingId !== (tdz?.binding.bindingId ?? null))
      invalid("typed global value/TDZ pair contradicts its same-source startup binding");
    for (const ref of [value, tdz]) {
      if (ref === null) continue;
      if (storageIds.has(ref.binding.bindingId)) invalid("typed global duplicates a storage binding");
      storageIds.add(ref.binding.bindingId);
    }
  }
}

/**
 * Admits `input` and returns the registry over its allocation sites. Admission is structural; population and allocation
 * semantics are checked later. `input` is not copied: no pass of the preparation writes to it (#8726).
 */
export function admitTypedIrProgramInput(input: TypedIrProgramInput): AllocSiteRegistry {
  fields(
    input,
    ["inventory", "ir", "derivedUnits", "startup", "callables", "globals", "allocations"],
    ["runtimeSupport", "sourceMap"],
  );
  fields(input.inventory, ["sources", "classes", "allUnits", "terminalUnits"]);
  for (const values of [
    input.inventory.sources,
    input.inventory.classes,
    input.inventory.allUnits,
    input.inventory.terminalUnits,
    input.derivedUnits,
    input.startup,
    input.callables,
    input.globals,
  ])
    dense(values);
  fields(input.ir, ["functions"], ["declaredSignatures", "declaredGlobals"]);
  dense(input.ir.functions);
  for (const fn of input.ir.functions) {
    if (!fn || typeof fn !== "object" || Object.hasOwn(fn, "asyncRuntime"))
      invalid("typed input cannot carry prepared runtime attachments");
  }
  for (const global of input.globals) {
    fields(global, ["binding", "identity"]);
    fields(global.binding, ["globalRef", "tdzGlobalRef", "type"]);
    fields(global.identity, ["sourceId", "storageOwnerUnitId"]);
    if (typeof global.identity.sourceId !== "string" || typeof global.identity.storageOwnerUnitId !== "string")
      invalid("typed global lacks source/storage ownership");
  }
  assertGlobalStorage(input);
  if (Object.hasOwn(input, "runtimeSupport")) {
    if (input.runtimeSupport === undefined) invalid("typed input must omit absent runtime support");
    assertIrRuntimeSupport(input, input.runtimeSupport);
  }
  assertPreparedSourceMap(input);
  return AllocSiteRegistry.overSnapshot(input.allocations);
}

export function ownTypedIrProgramOptions(options: TypedIrProgramOptions): TypedIrProgramOptions {
  const captured = copyIrPreparationData(options);
  fields(captured, ["policy", "runtimePolicies", "controls"], ["wholeRuntime", "askedKeys", "ownsFunctions"]);
  const controls = captured.controls;
  fields(
    controls,
    ["gvnMode", "ownership", "escape", "verifyIntermediateAllocations", "verifyDominanceNaive"],
    ["prefer", "laneWidth", "threads", "checkProofs"],
  );
  if (
    !["off", "on", "poison"].includes(controls.gvnMode) ||
    [controls.ownership, controls.escape, controls.verifyIntermediateAllocations, controls.verifyDominanceNaive].some(
      (value) => typeof value !== "boolean",
    )
  )
    invalid("typed preparation requires complete explicit controls");
  dense(captured.runtimePolicies);
  const keys = new Set(captured.runtimePolicies.map((policy) => `${policy.backend}:${policy.target}`));
  if (
    keys.size !== captured.runtimePolicies.length ||
    !captured.runtimePolicies.some((policy) => preparedIrDataMismatch(policy, captured.policy) === undefined)
  )
    invalid("runtime policies duplicate a backend/target pair or omit the source preparation policy");
  return captured;
}
