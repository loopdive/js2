// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import {
  occurrenceAt,
  occurrenceBuffer,
  type NativeStringValueBuffer,
  type NativeStringValueDemands,
  type NativeStringValueOwnerIndex,
  type NativeStringValueView,
} from "./native-string-value-demands.js";

export interface NativeValueOccurrence {
  readonly instruction: IrInstr;
  readonly occurrence: number;
}

export type NativeValueRepresentation = "semantic" | "execution";

/** The runtime states implement the retained plan; they do not share its definition table. */
export function nativeValueBufferSelected(
  index: NativeStringValueOwnerIndex,
  buffer: NativeStringValueBuffer,
  representation: NativeValueRepresentation = "execution",
): boolean {
  const owner = index.owners.get(buffer.ownerUnitId);
  if (!owner) throw Error("native value definitions: missing buffer owner");
  const fn = buffer.view === "program" ? owner.programFunction : owner.projectedFunction;
  if (fn.asyncRuntime && !fn.asyncPlan)
    throw Error("native value definitions: runtime states lack their semantic plan");
  const asyncRoot = representation === "execution" && fn.asyncRuntime ? "async-runtime" : "async-plan";
  return buffer.root.kind === "block" || buffer.root.kind === asyncRoot;
}

/** Index value-producing instructions in one owner's current representation. */
export function indexNativeValueDefinitions(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  unit: IrUnitId,
  view: NativeStringValueView,
  ambiguous: () => never,
  representation: NativeValueRepresentation = "execution",
) {
  const definitions = new Map<IrValueId, NativeValueOccurrence>();
  // Neighbouring instructions share their buffer, so the buffer is asked once per run of them.
  let buffer: NativeStringValueBuffer | undefined,
    selected = false;
  for (const occurrence of index.occurrences.get(unit)!) {
    const next = occurrenceBuffer(demands, occurrence);
    if (next !== buffer) {
      buffer = next;
      selected = buffer.view === view && nativeValueBufferSelected(index, buffer, representation);
    }
    if (!selected) continue;
    const { instruction } = occurrenceAt(demands, occurrence)!;
    if (instruction.result === null) continue;
    if (definitions.has(instruction.result)) ambiguous();
    definitions.set(instruction.result, { instruction, occurrence });
  }
  return { definitions };
}

/** Follow representation erasure only; a storage read or call needs a separate producer proof. */
export function nativeValueOriginal(
  value: IrValueId,
  definitions: ReadonlyMap<IrValueId, NativeValueOccurrence>,
  cyclic: () => never,
): NativeValueOccurrence | undefined {
  const seen = new Set<IrValueId>();
  for (;;) {
    if (seen.has(value)) cyclic();
    seen.add(value);
    const row = definitions.get(value);
    if (row?.instruction.kind !== "coerce.to_externref") return row;
    value = row.instruction.value;
  }
}
