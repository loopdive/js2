// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType, WasmModule } from "../ir/types.js";

export interface DataObservation {
  readonly value: object;
  /** At offset: prototype, extensibility, key count, then key/value/flags in own-key order. */
  readonly descriptorData: readonly unknown[];
  readonly offset: number;
  readonly map?: readonly (readonly [unknown, unknown])[];
  readonly set?: readonly unknown[];
  readonly bytes?: Uint8Array;
  readonly buffer?: ArrayBufferLike;
  readonly byteOffset?: number;
  readonly byteLength?: number;
}

export function finalizationFailure(code: string): never {
  throw new Error(`prepared presentation finalization: ${code}`);
}

// Bound growth of shared backing stores; an oversized object gets its own block.
const DESCRIPTOR_BLOCK_SLOTS = 4096;

function descriptorFlags({ writable, enumerable, configurable }: PropertyDescriptor): number {
  return Number(writable === true) | (Number(enumerable === true) << 1) | (Number(configurable === true) << 2);
}
export function observeModuleData(module: WasmModule): readonly DataObservation[] {
  const observations: DataObservation[] = [],
    visited = new Set<object>();
  let block: unknown[] = [];
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== "object" || visited.has(value)) return;
    visited.add(value);
    const keys = Reflect.ownKeys(value);
    const width = 3 + keys.length * 3;
    if (block.length + width > DESCRIPTOR_BLOCK_SLOTS) block = [];
    const descriptorData = block,
      offset = block.length;
    block.length += width;
    for (let index = 0; index < keys.length; index++) {
      const slot = offset + 3 + index * 3,
        key = keys[index]!;
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!Object.hasOwn(descriptor, "value")) finalizationFailure("unsupported-accessor");
      descriptorData[slot] = key;
      descriptorData[slot + 1] = descriptor.value;
      descriptorData[slot + 2] = descriptorFlags(descriptor);
      visit(descriptor.value);
    }
    const map = value instanceof Map ? [...Map.prototype.entries.call(value)] : undefined;
    const set = value instanceof Set ? [...Set.prototype.values.call(value)] : undefined;
    for (const [key, entry] of map ?? []) {
      visit(key);
      visit(entry);
    }
    for (const entry of set ?? []) visit(entry);
    descriptorData[offset] = Object.getPrototypeOf(value);
    descriptorData[offset + 1] = Object.isExtensible(value);
    descriptorData[offset + 2] = keys.length;
    observations.push({
      value,
      offset,
      descriptorData,
      ...(map ? { map } : {}),
      ...(set ? { set } : {}),
      ...(value instanceof Uint8Array
        ? {
            bytes: new Uint8Array(value.buffer).slice(),
            buffer: value.buffer,
            byteOffset: value.byteOffset,
            byteLength: value.byteLength,
          }
        : {}),
    });
  };
  visit(module);
  return observations;
}
function sameSequence(before: readonly unknown[], after: readonly unknown[]): boolean {
  return before.length === after.length && before.every((value, index) => Object.is(value, after[index]));
}
const { getOwnPropertyDescriptor: ownDescriptor, hasOwn } = Object;
const getCandidate = Function.prototype.call.bind(Map.prototype.get) as (
  candidates: Map<object, boolean>,
  value: object,
) => boolean | undefined;

function includesObservedIdentity(rows: readonly DataObservation[], value: object): boolean {
  for (let index = 0; index < rows.length; index++) if (rows[index]!.value === value) return true;
  return false;
}

/** Index only observed identities that could be used as replacements at a widening slot. */
export function observedWideningMembership(
  original: readonly DataObservation[],
  output: readonly DataObservation[],
  widening: ReadonlyMap<object, ReadonlyMap<PropertyKey, ValType>>,
): ((value: object) => boolean) | undefined {
  if (!widening.size) return undefined;
  const candidates = new Map<object, boolean>();
  for (const [parent, slots] of widening)
    for (const [key, type] of slots) {
      // The parent is an actual detached clone; skip accessors without reading their property values.
      const descriptor = ownDescriptor(parent, key);
      if (!descriptor || !hasOwn(descriptor, "value")) continue;
      const value: unknown = descriptor.value;
      if (value !== type && value !== null && typeof value === "object") candidates.set(value, false);
    }
  if (candidates.size)
    for (const rows of [original, output])
      for (const { value } of rows) if (candidates.has(value)) candidates.set(value, true);
  return (value) => {
    const indexed = getCandidate(candidates, value);
    // A reflective callback can change a slot after indexing. Check its actual value at verification time.
    return indexed ?? (includesObservedIdentity(original, value) || includesObservedIdentity(output, value));
  };
}
export function verifyDataObservation(
  observation: DataObservation,
  allowed?: ReadonlyMap<PropertyKey, ValType>,
  isObserved?: (value: object) => boolean,
  replacements?: Set<object>,
): void {
  const { value, offset, descriptorData } = observation;
  if (
    Object.getPrototypeOf(value) !== descriptorData[offset] ||
    Object.isExtensible(value) !== descriptorData[offset + 1]
  )
    finalizationFailure("output-changed");
  const keys = Reflect.ownKeys(value);
  if (
    keys.length !== descriptorData[offset + 2] ||
    keys.some((key, index) => key !== descriptorData[offset + 3 + index * 3])
  )
    finalizationFailure("output-changed");
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index]!,
      slot = offset + 3 + index * 3;
    const after = Object.getOwnPropertyDescriptor(value, key)!;
    if (!Object.hasOwn(after, "value") || descriptorFlags(after) !== descriptorData[slot + 2])
      finalizationFailure("output-changed");
    const type = allowed?.get(key);
    if (type?.kind === "ref") {
      const widened: unknown = after.value;
      if (
        !widened ||
        typeof widened !== "object" ||
        Object.getPrototypeOf(widened) !== Object.prototype ||
        !Object.isExtensible(widened) ||
        !sameSequence(Reflect.ownKeys(widened), ["kind", "typeIdx"])
      )
        finalizationFailure("output-changed");
      if (widened === type || isObserved?.(widened) || replacements?.has(widened))
        finalizationFailure("output-changed");
      replacements?.add(widened);
      const kind = Object.getOwnPropertyDescriptor(widened, "kind"),
        index = Object.getOwnPropertyDescriptor(widened, "typeIdx");
      if (
        !kind ||
        !index ||
        !Object.hasOwn(kind, "value") ||
        !Object.hasOwn(index, "value") ||
        descriptorFlags(kind) !== 7 ||
        descriptorFlags(index) !== 7 ||
        kind.value !== "ref_null" ||
        index.value !== type.typeIdx
      )
        finalizationFailure("output-changed");
    } else if (!Object.is(descriptorData[slot + 1], after.value)) finalizationFailure("output-changed");
  }
  if (
    observation.map &&
    (!(value instanceof Map) ||
      value.size !== observation.map.length ||
      observation.map.some(([key, entry], index) => {
        const current = [...Map.prototype.entries.call(value)][index]!;
        return !Object.is(key, current[0]) || !Object.is(entry, current[1]);
      }))
  )
    finalizationFailure("output-changed");
  if (
    observation.set &&
    (!(value instanceof Set) || !sameSequence(observation.set, [...Set.prototype.values.call(value)]))
  )
    finalizationFailure("output-changed");
  if (
    observation.bytes &&
    (!(value instanceof Uint8Array) ||
      value.buffer !== observation.buffer ||
      value.byteOffset !== observation.byteOffset ||
      value.byteLength !== observation.byteLength ||
      !sameSequence([...observation.bytes], [...new Uint8Array(value.buffer)]))
  )
    finalizationFailure("output-changed");
}
