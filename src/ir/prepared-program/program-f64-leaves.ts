// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The pure f64 leaf callables of one Prepared projection as a physical resource: which leaves the projection
// demands, under which ABI entries, and their bodies once the function space is reserved.

import { irCallableBindingKey } from "../core/callable-bindings.js";
import type { IrType } from "../core/types.js";
import {
  f64LeafCallable,
  f64LeafClosure,
  f64LeafGlobals,
  f64LeafSymbol,
  isF64LeafRef,
  type F64LeafCallable,
} from "./f64-leaf-callables.js";
import type { ProgramAbiPlanEntry } from "../program/abi.js";
import { canonicalProvider, preparedIrDataMismatch } from "../program/data.js";
import { preparedIrCallableSignature } from "./program-abi-contracts.js";
import { preparedIrRuntimeAbiAnchor, preparedIrRuntimeCallableBindingId } from "../program-runtime-abi.js";
import {
  PreparedIrProgramInvariantError,
  type PreparedIrAbiEntry,
  type PreparedIrProgram,
  type PreparedIrProgramRuntimeProjection,
} from "./program.js";
import { RUNTIME_PROVIDERS } from "../runtime/manifest.js";
import { lowerLibraryFunction, mathLibrarySource } from "../self-hosted-ir.js";
import type { ValType } from "../types.js";
import type {
  FunctionReservation,
  PhysicalFunctionDefinition,
  PhysicalModuleReservations,
} from "../../wasm/physical/module-reservations.js";
import {
  fillMathStorage,
  reserveMathStorage,
  type MathStorage,
  type MathStorageReservations,
} from "../../wasm/physical/math-storage.js";

/** One demanded pure f64 leaf callable: its ABI entry and the signature of the function that owns it. */
export interface PhysicalF64Leaf {
  /** The program's own entry when its IR calls the leaf; a supplemental one when only a provider or a leaf does. */
  readonly entry: ProgramAbiPlanEntry & { readonly structuralReferenceKey: string };
  readonly symbol: string;
  readonly params: readonly ValType[];
  readonly results: readonly ValType[];
}

const F64: ValType = { kind: "f64" };
const F64_IR: IrType = { kind: "val", val: F64 };

function contradictory(): PreparedIrProgramInvariantError {
  return new PreparedIrProgramInvariantError(
    "invalid-prepared-data",
    "f64 leaf has a contradictory ABI/provider resource join",
  );
}

/**
 * The leaves the projection's providers select by symbol, with their callees, callees first. A leaf the program's
 * IR calls keeps the program's ABI entry; the others take the runtime ABI anchor's declaration orders after the
 * program's and the `supplemental` entries planned before them.
 */
export function planF64Leaves(
  program: PreparedIrProgram,
  projection: PreparedIrProgramRuntimeProjection,
  entries: ReadonlyMap<ProgramAbiPlanEntry["id"], PreparedIrAbiEntry>,
  supplemental: readonly ProgramAbiPlanEntry[],
): readonly PhysicalF64Leaf[] {
  const selecting = projection.prepared.manifest.providers.filter((provider) => f64LeafSymbol(provider) !== undefined);
  const symbols = new Set(selecting.map(f64LeafSymbol));
  const canonical = selecting.every((provider) => canonicalProvider(RUNTIME_PROVIDERS, provider));
  if (symbols.size !== selecting.length || !canonical) throw contradictory();
  const anchor = preparedIrRuntimeAbiAnchor(program.inventory);
  let order = 0;
  if (symbols.size) {
    for (const { plan } of program.abi.entries)
      if (plan.order.sourceOrder === anchor.order) order = Math.max(order, plan.order.declarationOrder + 1);
    for (const { order: position } of supplemental)
      if (position.sourceOrder === anchor.order) order = Math.max(order, position.declarationOrder + 1);
  }
  const leaves = f64LeafClosure(symbols).map(({ ref, arity }): PhysicalF64Leaf => {
    const id = preparedIrRuntimeCallableBindingId(program.inventory, ref);
    const existing = entries.get(id);
    const contract = {
      kind: "callable",
      ref,
      params: Array.from({ length: arity }, () => F64_IR),
      results: [F64_IR],
    };
    const entry: PhysicalF64Leaf["entry"] = {
      id,
      order: existing?.plan.order ?? { sourceOrder: anchor.order, declarationOrder: order++ },
      displayName: ref.name,
      structuralReferenceKey: irCallableBindingKey(ref.binding),
      slotPolicy: "required",
      slotSpace: "function",
      intent: {
        kind: "callable",
        origin: "intrinsic",
        signature: preparedIrCallableSignature(contract.params, contract.results),
      },
    };
    if (existing && preparedIrDataMismatch(existing, { plan: entry, contract }) !== undefined) throw contradictory();
    const params = Array.from({ length: arity }, () => F64);
    return { entry, symbol: ref.name, params, results: [F64] };
  });
  const planned = new Set(leaves.map((leaf) => leaf.entry.id));
  for (const { plan, contract } of program.abi.entries)
    if (contract.kind === "callable" && isF64LeafRef(contract.ref) && !planned.has(plan.id)) throw contradictory();
  return leaves;
}

/** The storage the planned leaves address, if one of them is an accessor. */
export function reserveF64LeafStorage(
  leaves: readonly PhysicalF64Leaf[],
  reservations: PhysicalModuleReservations,
): MathStorageReservations | undefined {
  const globals = f64LeafGlobals(leaves.map((leaf) => leaf.symbol));
  return globals.length > 0 ? reserveMathStorage(reservations, globals) : undefined;
}

/**
 * The body of a pure f64 leaf in a module that reserved its callees: `calleeHandle` answers the function of a
 * callee by name, `storage` is the module's Math storage when a leaf addresses it.
 */
function f64LeafBody(
  { body }: F64LeafCallable,
  calleeHandle: (name: string) => number,
  storage: MathStorage | undefined,
): PhysicalFunctionDefinition {
  if (typeof body === "function") return body();
  if ("build" in body) return body.build();
  if ("buildOver" in body) return body.buildOver(storage!);
  return lowerLibraryFunction(mathLibrarySource(body), calleeHandle);
}

/**
 * Fill every planned leaf and the storage reserved for them; `reserved` answers the function reserved for a leaf of
 * the same plan.
 */
export function fillF64Leaves(
  leaves: readonly PhysicalF64Leaf[],
  reservations: PhysicalModuleReservations,
  reserved: (leaf: PhysicalF64Leaf) => FunctionReservation,
  storage: MathStorageReservations | undefined,
): void {
  const filled = storage && fillMathStorage(reservations, storage);
  const tokens = new Map(leaves.map((leaf) => [leaf.symbol, reserved(leaf)]));
  for (const [symbol, token] of tokens) {
    const body = f64LeafBody(f64LeafCallable(symbol)!, (callee) => tokens.get(callee)!.handle, filled);
    reservations.fillFunction(token, body);
  }
}
