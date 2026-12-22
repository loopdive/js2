// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385) The rows of the private element contracts over `private-element-bodies.ts`, in a realm whose object layouts
 * hold the elements ({@link usesPrivateElements}).
 */
import {
  buildPrivateElementsAddDefinition,
  buildPrivateElementsFindDefinition,
  type PrivateElementOperands,
} from "../../../runtime/wasmgc/values/private-element-bodies.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { ProxyDependencies } from "./native-realm-proxies.js";

/** Whether the objects of a realm that uses `features` hold private elements. */
export const usesPrivateElements = (features: readonly string[]): boolean =>
  features.some((feature) => feature.startsWith("js.object.private-elements-"));

/** What the rows read of the source objects' dependencies. */
export interface PrivateElementDependencies extends ProxyDependencies {
  readonly kernel: NativeBuiltinFunctionReservations;
}

function operands(
  { layouts, kernel, proxies }: PrivateElementDependencies,
  tx: PhysicalModuleReservations,
): PrivateElementOperands {
  if (!layouts.privateElements) throw new Error("native realm private elements: the layouts hold none");
  return {
    nodeTypeIdx: layouts.privateElements.typeIndex,
    objectTypeIdx: layouts.object.typeIndex,
    closureRootTypeIdx: nativeBuiltinFunctionOperands(tx, kernel).rootTypeIdx,
    ...(proxies ? { proxyTypeIdx: tx.physicalIndex(proxies) } : {}),
  };
}

const row = (definition: typeof buildPrivateElementsFindDefinition) => ({
  signature: { params: [{ kind: "externref" }, { kind: "externref" }], results: [{ kind: "i32" }] } as const,
  body: (dependencies: PrivateElementDependencies, tx: PhysicalModuleReservations) =>
    definition(operands(dependencies, tx)),
});

/** The rows of `js.object.private-elements-*`. */
export const PRIVATE_ELEMENT_ROWS = {
  "js.object.private-elements-find": row(buildPrivateElementsFindDefinition),
  "js.object.private-elements-add": row(buildPrivateElementsAddDefinition),
} as const;
