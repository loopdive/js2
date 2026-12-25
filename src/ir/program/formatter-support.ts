// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createDerivedIrUnitId } from "../../shared/contracts/identity-values.js";
import type { IrSourceId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import { irCallableBindingKey, irSupportFuncRef } from "../core/callable-bindings.js";
import type { IrFuncRef } from "../core/value-references.js";
import { irSupportTypeRef } from "../core/type-references.js";
import { irSupportRef, type IrType } from "../core/types.js";
import type { IrUnitInventory } from "../../shared/contracts/ir-unit-inventory.js";
import {
  NATIVE_ASYNC_CALLABLE_DECLARATIONS,
  NUMBER_TO_STRING_RUNTIME_FEATURE,
  irNativeAsyncCallableDeclaration,
} from "../runtime/native-async-callables.js";
import { irRuntimeCallableDeclaration, type IrRuntimeCallableDeclaration } from "../runtime/callable-declarations.js";
import { freezePreparedIrValue } from "./data.js";
import { F64, STRING } from "./dynamic-value-types.js";
import { preparedIrRuntimeAbiAnchor, preparedIrRuntimeCallableBindingId } from "./runtime-abi-identity.js";
import type { IrFormatterKernelRole, IrNumberFormatRadixSupport, IrRuntimeSupportCallable } from "./runtime-support.js";

const NUMBER_TO_STRING = NATIVE_ASYNC_CALLABLE_DECLARATIONS.find(
  (row) => row.feature === NUMBER_TO_STRING_RUNTIME_FEATURE,
)!;

interface NumberFormatRadixDeclarations {
  readonly ownerUnitId: IrUnitId;
  readonly scratch: IrNumberFormatRadixSupport["scratch"];
  readonly kernels: IrNumberFormatRadixSupport["kernels"];
  readonly implementation: IrRuntimeSupportCallable;
}

/** The answer given last. A compile asks for the same source again and again, and the answer depends on nothing else. */
let latest: { readonly sourceId: IrSourceId; readonly declarations: NumberFormatRadixDeclarations } | undefined;

/** One signature authority shared by the frontend producer and program validation. The result is deeply frozen. */
export function numberFormatRadixSupportDeclarations(sourceId: IrSourceId): NumberFormatRadixDeclarations {
  if (latest?.sourceId !== sourceId) latest = { sourceId, declarations: declareNumberFormatRadixSupport(sourceId) };
  return latest.declarations;
}

function declareNumberFormatRadixSupport(sourceId: IrSourceId): NumberFormatRadixDeclarations {
  const scratch = {
    type: irSupportRef(irSupportTypeRef(sourceId, "number-format-radix:scratch", "__nfd_buffer"), true),
    storage: { kind: "array" as const, element: "i16" as const, mutable: true as const },
    stringDataRole: ["string-type", "data"] as const,
  };
  const kernel = <R extends IrFormatterKernelRole>(
    role: R,
    name: string,
    params: readonly IrType[],
    results: readonly IrType[],
  ): IrRuntimeSupportCallable & { readonly role: R } => ({
    role,
    ref: irSupportFuncRef(sourceId, "number-format-radix:" + role, name),
    params,
    results,
  });
  const declarations = {
    ownerUnitId: createDerivedIrUnitId({
      parentId: sourceId,
      role: "runtime-support:number-format-radix",
      ordinal: 0,
    }),
    scratch,
    kernels: [
      kernel("new", "__nfd_new", [F64], [scratch.type]),
      kernel("get", "__nfd_get", [scratch.type, F64], [F64]),
      kernel("set", "__nfd_set", [scratch.type, F64, F64], []),
      kernel("fin", "__nfd_fin", [scratch.type, F64], [STRING]),
    ] as const,
    implementation: {
      ref: irSupportFuncRef(sourceId, "number-format-radix:body", "__sh_num_toString_radix"),
      params: [F64, F64],
      results: [STRING],
    },
  };
  return freezePreparedIrValue(declarations) as typeof declarations;
}

/**
 * (#7354 Str2) The formatter setup functions bound to a canonical callable rather than a setup-derived binding, by
 * setup role: the batch's kernels and radix body (support callables), and the native adapter (intrinsic). One table
 * for the physical plan, which binds them, and the Prepared provider census, which authenticates those bindings.
 */
export function numberFormatSetupAssociations(inventory: IrUnitInventory) {
  const canonical = numberFormatRadixSupportDeclarations(preparedIrRuntimeAbiAnchor(inventory).id);
  return [
    ...canonical.kernels.map((row) => ({ ...row, origin: "support" as const })),
    { ...canonical.implementation, role: "radix-body", origin: "support" as const },
    { ...NUMBER_TO_STRING, role: "native-to-string", origin: "intrinsic" as const },
  ].map((row) => ({
    ...row,
    role: ["number-format", row.role] as const,
    bindingId:
      row.ref.binding.kind === "support"
        ? row.ref.binding.bindingId
        : preparedIrRuntimeCallableBindingId(inventory, row.ref),
  }));
}

/** The canonical declaration of a formatter entry a call reaches. */
type NumberFormatEntry = Pick<IrRuntimeSupportCallable, "ref" | "params" | "results">;

/**
 * (#7350 B3e) The formatter entry a primary unit's call of `ref` reaches, if any: the native adapter (ToString), or
 * (Number.prototype.toString with a radix other than 10) the radix body of the runtime ABI anchor's batch. One answer
 * for the demand census and the requirements that authenticate each call. A scan of `inventory` asks the one function
 * returned here, which derives the radix body once, at the first support call it is asked about.
 */
export function numberFormatEntries(inventory: IrUnitInventory): (ref: IrFuncRef) => NumberFormatEntry | undefined {
  let radix: { readonly body: NumberFormatEntry; readonly key: string } | undefined;
  return (ref) => {
    const adapter = irNativeAsyncCallableDeclaration(ref);
    if (adapter?.feature === NUMBER_TO_STRING_RUNTIME_FEATURE) return adapter;
    if (ref.binding.kind !== "support") return undefined;
    if (radix === undefined) {
      const body = numberFormatRadixSupportDeclarations(preparedIrRuntimeAbiAnchor(inventory).id).implementation;
      radix = { body, key: irCallableBindingKey(body.ref.binding) };
    }
    return irCallableBindingKey(ref.binding) === radix.key ? radix.body : undefined;
  };
}

/**
 * (#9159) The runtime callable a call of `ref` needs in the program, if any: the one it names, or for the radix body
 * the native ToString, since one formatter provides both.
 */
export function programRuntimeCallables(
  inventory: IrUnitInventory,
): (ref: IrFuncRef) => IrRuntimeCallableDeclaration | undefined {
  const formatterEntryOf = numberFormatEntries(inventory);
  return (ref) => irRuntimeCallableDeclaration(ref) ?? (formatterEntryOf(ref) ? NUMBER_TO_STRING : undefined);
}
