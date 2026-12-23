// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8385, #8458) The rows of the private element contracts over `private-element-bodies.ts`, in a realm whose object layouts
 * hold the elements ({@link usesPrivateElements}).
 */
import {
  buildPrivateElementsAddDefinition,
  buildPrivateElementsFindDefinition,
  buildPrivateFieldAddDefinition,
  buildPrivateFieldFindDefinition,
  buildPrivateFieldReadDefinition,
  buildPrivateFieldWriteDefinition,
  type PrivateElementOperands,
} from "../../../runtime/wasmgc/values/private-element-bodies.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { ProxyDependencies } from "./native-realm-proxies.js";
import { optionalFieldIndex } from "./native-slot-carriers.js";

/** Whether the objects of a realm that uses `features` hold private elements. */
export const usesPrivateElements = (features: readonly string[]): boolean =>
  features.some((feature) => feature.startsWith("js.object.private-"));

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
    listField: optionalFieldIndex(layouts.object, "privateElements"),
    propEntryTypeIdx: layouts.propEntry.typeIndex,
    propMapTypeIdx: layouts.propMap.typeIndex,
    closureRootTypeIdx: nativeBuiltinFunctionOperands(tx, kernel).rootTypeIdx,
    ...(proxies ? { proxyTypeIdx: tx.physicalIndex(proxies) } : {}),
  };
}

const EXTERNAL: ValType = { kind: "externref" };
const I32: ValType = { kind: "i32" };

const row = (
  params: readonly ValType[],
  results: readonly ValType[],
  definition: typeof buildPrivateElementsFindDefinition,
) => ({
  signature: { params, results },
  body: (dependencies: PrivateElementDependencies, tx: PhysicalModuleReservations) =>
    definition(operands(dependencies, tx)),
});

/** The rows of `js.object.private-*`. */
export const PRIVATE_ELEMENT_ROWS = {
  "js.object.private-elements-find": row([EXTERNAL, EXTERNAL], [I32], buildPrivateElementsFindDefinition),
  "js.object.private-elements-add": row([EXTERNAL, EXTERNAL], [I32], buildPrivateElementsAddDefinition),
  "js.object.private-field-find": row([EXTERNAL, EXTERNAL, I32], [EXTERNAL], buildPrivateFieldFindDefinition),
  "js.object.private-field-add": row([EXTERNAL, EXTERNAL, I32, I32, EXTERNAL], [I32], buildPrivateFieldAddDefinition),
  "js.object.private-field-read": row([EXTERNAL], [EXTERNAL], buildPrivateFieldReadDefinition),
  "js.object.private-field-write": row([EXTERNAL, EXTERNAL], [], buildPrivateFieldWriteDefinition),
} as const;
