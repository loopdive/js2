// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import type { IrBindingId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { irCallableBindingKey, irUnitCallableBindingId, irUnitFuncRef } from "../core/callable-bindings.js";
import type { PreparedIrFunction as IrFunction } from "../runtime/contracts/prepared.js";
import type { IrFuncRef } from "../core/value-references.js";
import { verifyIrAsyncPlan } from "../analysis/async-plan.js";
import { functionContents } from "../analysis/function-contents.js";
import type { ProgramAbiDerivedUnitRecord } from "./abi.js";
import { PreparedIrProgramInvariantError } from "./errors.js";
import type {
  PreparedIrAbiEntry,
  PreparedIrAbiSnapshot,
  PreparedIrProgramProducerInput,
} from "./prepared-contracts.js";
import { preparedIrCallableSignature } from "./abi-signatures.js";
import { preparedIrProgramCallableResults } from "./callable-results.js";
import { settledChecks } from "./settled-verdict.js";
import { preparedIrDataMismatch } from "./data.js";

type Population = Pick<PreparedIrProgramProducerInput, "inventory" | "ir" | "derivedUnits">;

function invalid(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", detail);
}

function assertLiftedSourceBody(fn: IrFunction, unit: IrUnitRecord, units: ReadonlyMap<IrUnitId, IrUnitRecord>): void {
  const parent = fn.parentId === undefined ? undefined : units.get(fn.parentId);
  if (
    fn.sourceUnit !== true ||
    fn.role !== "lifted-closure" ||
    fn.parentId !== unit.lexicalOwnerId ||
    fn.ordinal !== unit.ordinal ||
    !parent ||
    parent.sourceId !== unit.sourceId ||
    parent.terminalOwnerId !== unit.terminalOwnerId ||
    ![
      "nested-function",
      "function-expression",
      "arrow-function",
      "object-method",
      "object-getter",
      "object-setter",
    ].includes(unit.kind)
  )
    invalid(`body ${fn.unitId} lacks its exact original source provenance`);
}

/** The ABI is not yet present at the initial typed-input population boundary. */
function indexAbi(abi: PreparedIrAbiSnapshot) {
  // A duplicate is not an authoritative answer, even when both contracts agree.
  const entries = new Map<IrBindingId, PreparedIrAbiEntry | undefined>();
  for (const entry of abi.entries) {
    const id = entry.plan.id;
    entries.set(id, entries.has(id) ? undefined : entry);
  }
  return entries;
}

function assertLiftedSourceAbi(fn: IrFunction, own: PreparedIrAbiEntry | undefined): void {
  const signature = preparedIrCallableSignature(
    fn.params.map((param) => param.type),
    preparedIrProgramCallableResults(fn),
  );
  if (
    !own ||
    own.plan.slotPolicy !== "required" ||
    own.plan.slotSpace !== "function" ||
    own.plan.intent.kind !== "callable" ||
    own.plan.intent.origin !== "source" ||
    own.plan.intent.unitId !== fn.unitId ||
    own.plan.structuralReferenceKey !== irCallableBindingKey(irUnitFuncRef(fn).binding) ||
    own.contract.kind !== "callable" ||
    own.contract.ref.binding.kind !== "unit" ||
    own.contract.ref.binding.unitId !== fn.unitId ||
    preparedIrDataMismatch(own.plan.intent.signature, signature) !== undefined ||
    preparedIrDataMismatch(preparedIrCallableSignature(own.contract.params, own.contract.results), signature) !==
      undefined
  )
    invalid(`body ${fn.unitId} lacks its exact declared source ABI`);
}

type Inventory = Population["inventory"];
const indexed = settledChecks<Inventory, ReturnType<typeof checkInventory>>();

/** The scanner freezes the inventory bottom up. A draft can also supply mutable
 * records, even under a frozen root. Never retain indexes for those or during
 * the compiler's self-checks. Only the original units are shared between passes. */
function originalUnits(inventory: Inventory) {
  if (preparedValidationEnabled() || !Object.isFrozen(inventory)) return checkInventory(inventory);
  for (const rows of [inventory.sources, inventory.allUnits, inventory.terminalUnits]) {
    if (!Object.isFrozen(rows) || !rows.every(Object.isFrozen)) return checkInventory(inventory);
  }
  return indexed.check(inventory, () => checkInventory(inventory));
}

function checkInventory(inventory: Inventory) {
  const sources = new Set(inventory.sources.map((source) => source.id));
  const units = new Map(inventory.allUnits.map((unit) => [unit.id, unit]));
  const terminals = new Map(inventory.terminalUnits.map((unit) => [unit.id, unit]));
  if (sources.size !== inventory.sources.length || units.size !== inventory.allUnits.length) {
    invalid("program inventory contains duplicate source or unit identities");
  }
  if (terminals.size !== inventory.terminalUnits.length) invalid("program inventory duplicates a terminal");
  for (const unit of units.values()) {
    if (!sources.has(unit.sourceId)) invalid(`unit ${unit.id} has no source record`);
    if (unit.terminal !== terminals.has(unit.id)) invalid(`unit ${unit.id} has inconsistent terminal membership`);
    if (unit.terminalOwnerId !== null && !terminals.has(unit.terminalOwnerId)) {
      invalid(`unit ${unit.id} has no original terminal owner`);
    }
  }
  for (const terminal of terminals.values()) {
    const original = units.get(terminal.id);
    if (
      !original?.terminal ||
      original.sourceId !== terminal.sourceId ||
      original.kind !== terminal.kind ||
      original.terminalOwnerId !== terminal.terminalOwnerId ||
      original.declarationStart !== terminal.declarationStart ||
      original.declarationEnd !== terminal.declarationEnd ||
      terminal.terminalOwnerId !== terminal.id
    ) {
      invalid(`terminal ${terminal.id} contradicts the original inventory`);
    }
  }

  return { units, terminals };
}

/** When the two lists match, the inventory has already proved uniqueness, ownership
 * and completeness. Still check every reference in the current bodies. */
function inTerminalOrder(input: Population) {
  const bodies = input.ir.functions;
  const terminals = input.inventory.terminalUnits;
  if (input.derivedUnits.length || bodies.length !== terminals.length) return false;
  for (let i = 0; i < bodies.length; i++) {
    const fn = bodies[i]!;
    if (fn.asyncPlan || fn.unitId !== terminals[i]!.id) return false;
  }
  return true;
}

function checkReferences(bodies: readonly IrFunction[], functions: ReadonlyMap<IrUnitId, unknown>) {
  const checkReference = (owner: IrUnitId, reference: IrFuncRef): void => {
    if (reference.binding.kind === "unit" && !functions.has(reference.binding.unitId)) {
      invalid(`body ${owner} references missing body ${reference.binding.unitId}`);
    }
  };
  for (const fn of bodies) for (const { ref } of functionContents(fn).callables) checkReference(fn.unitId, ref);
}

/**
 * One population check shared by preparation, semantic producers and replay.
 * These indexes are local verification state, not another ownership ledger.
 */
export function assertPreparedIrProgramPopulation(input: Population, abi?: PreparedIrAbiSnapshot): void {
  const { units, terminals } = originalUnits(input.inventory);
  if (!preparedValidationEnabled() && inTerminalOrder(input)) {
    checkReferences(input.ir.functions, terminals);
    return;
  }
  let entries: ReturnType<typeof indexAbi> | undefined;
  const derived = new Map<IrUnitId, ProgramAbiDerivedUnitRecord>();
  for (const record of input.derivedUnits) {
    if (units.has(record.id) || derived.has(record.id)) invalid(`derived unit ${record.id} is duplicated`);
    if (record.id !== createDerivedIrUnitId(record)) invalid(`derived unit ${record.id} has noncanonical provenance`);
    const owner = record.terminalOwnerId === null ? undefined : terminals.get(record.terminalOwnerId);
    if (!owner || record.sourceId !== owner.sourceId) invalid(`derived unit ${record.id} has no exact source owner`);
    derived.set(record.id, record);
  }
  const checkParent = (record: ProgramAbiDerivedUnitRecord, ancestors: ReadonlySet<IrUnitId>): void => {
    if (ancestors.has(record.id)) invalid(`derived unit ${record.id} has cyclic provenance`);
    const parent = units.get(record.parentId) ?? derived.get(record.parentId);
    if (!parent || parent.sourceId !== record.sourceId || parent.terminalOwnerId !== record.terminalOwnerId) {
      invalid(`derived unit ${record.id} has a missing or contradictory parent`);
    }
    const derivedParent = derived.get(record.parentId);
    if (derivedParent) checkParent(derivedParent, new Set([...ancestors, record.id]));
  };
  for (const record of derived.values()) checkParent(record, new Set());

  const functions = new Map<IrUnitId, IrFunction>();
  for (const fn of input.ir.functions) {
    if (functions.has(fn.unitId)) invalid(`program body ${fn.unitId} is duplicated`);
    const original = units.get(fn.unitId);
    const owner = original ?? derived.get(fn.unitId);
    if (!owner || owner.terminalOwnerId === null) invalid(`program body ${fn.unitId} has no original owner`);
    if (original && !original.terminal) {
      assertLiftedSourceBody(fn, original, units);
      if (abi) assertLiftedSourceAbi(fn, (entries ??= indexAbi(abi)).get(irUnitCallableBindingId(fn.unitId)));
    }
    functions.set(fn.unitId, fn);
    if (fn.asyncPlan) {
      if (fn.asyncPlan.ownerUnitId !== fn.unitId) invalid(`async plan ${fn.unitId} has a foreign owner`);
      const errors = verifyIrAsyncPlan(fn.asyncPlan);
      if (errors.length > 0) invalid(`async plan ${fn.unitId}: ${errors.map((error) => error.message).join("; ")}`);
    }
  }
  for (const required of [terminals, derived])
    for (const unitId of required.keys()) {
      if (!functions.has(unitId)) invalid(`complete program is missing body ${unitId}`);
    }
  checkReferences(input.ir.functions, functions);
}
