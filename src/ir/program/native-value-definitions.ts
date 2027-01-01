// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NONE } from "../packed/packed-function.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import {
  occurrenceAt,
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

/** The instruction that produces each value of one owner in one representation. */
export interface NativeValueDefinitions {
  get(value: IrValueId): NativeValueOccurrence | undefined;
}

interface OwnerDefinitions extends NativeValueDefinitions {
  /** Whether two instructions produce one value. */
  readonly isAmbiguous: boolean;
}

/** Asked for the same owner by several requirements, and for each value that one of them has to prove. */
const known = new WeakMap<NativeStringValueOwnerIndex, Map<string, OwnerDefinitions>>();

/** Index value-producing instructions in one owner's current representation. */
export function indexNativeValueDefinitions(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  unit: IrUnitId,
  view: NativeStringValueView,
  ambiguous: () => never,
  representation: NativeValueRepresentation = "execution",
): NativeValueDefinitions {
  let ofIndex = known.get(index);
  if (!ofIndex) known.set(index, (ofIndex = new Map()));
  const key = `${view}:${representation}:${unit}`;
  let definitions = ofIndex.get(key);
  if (!definitions) ofIndex.set(key, (definitions = definitionsOfOwner(demands, index, unit, view, representation)));
  if (definitions.isAmbiguous) ambiguous();
  return definitions;
}

function definitionsOfOwner(
  demands: NativeStringValueDemands,
  index: NativeStringValueOwnerIndex,
  unit: IrUnitId,
  view: NativeStringValueView,
  representation: NativeValueRepresentation,
): OwnerDefinitions {
  const values: IrValueId[] = [];
  const occurrences: number[] = [];
  let highest = -1;
  // Neighbouring instructions share their buffer, so the buffer is asked once per run of them.
  const { bufferIndices, instructionIndices } = demands.occurrences;
  let bufferIndex: number | undefined,
    instructions: readonly IrInstr[] = [],
    selected = false;
  const range = index.ranges.get(unit)!;
  const start = view === "program" ? range.start : range.projection;
  const end = view === "program" ? range.projection : range.end;
  for (let occurrence = start; occurrence < end; occurrence++) {
    const next = bufferIndices.at(occurrence)!;
    if (next !== bufferIndex) {
      const buffer = demands.buffers.at((bufferIndex = next))!;
      instructions = buffer.instructions;
      selected = nativeValueBufferSelected(index, buffer, representation);
    }
    if (!selected) continue;
    const { result } = instructions[instructionIndices.at(occurrence)!]!;
    if (result === null) continue;
    values.push(result);
    occurrences.push(occurrence);
    if (result > highest) highest = result;
  }
  /** For each value the occurrence that produces it; numbers, since they stay for all owners of a large program. */
  const producers = new Int32Array(highest + 1).fill(NONE);
  let isAmbiguous = false;
  for (let row = 0; row < values.length; row++) {
    const value = values[row]!;
    isAmbiguous ||= producers[value] !== NONE;
    producers[value] = occurrences[row]!;
  }
  const get = (value: IrValueId): NativeValueOccurrence | undefined => {
    const occurrence = producers[value];
    return occurrence === undefined || occurrence === NONE ? undefined : occurrenceAt(demands, occurrence);
  };
  return { isAmbiguous, get };
}

/** Follow representation erasure only; a storage read or call needs a separate producer proof. */
export function nativeValueOriginal(
  value: IrValueId,
  definitions: NativeValueDefinitions,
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
