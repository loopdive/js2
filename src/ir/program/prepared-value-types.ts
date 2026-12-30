// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8539) Every requirement check and native ABI plan asks for the SSA types of a prepared function. They come from a
// walk of the whole body and are a pure function of it, so the walk runs once per function that can no longer change.
import type { IrFunction, IrType, IrValueId } from "../core/nodes.js";
import { nativeAsyncCallableValueTypes } from "../runtime/native-async-callables.js";
import type { PreparedIrProgram, PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";
import { isIssuedTypedIrProgram, settledChecks } from "./settled-verdict.js";

const valueTypes = settledChecks<IrFunction, ReadonlyMap<IrValueId, IrType>>();

export function preparedValueTypes(fn: IrFunction): ReadonlyMap<IrValueId, IrType> {
  return valueTypes.check(fn, () => compact(nativeAsyncCallableValueTypes(fn)));
}

type Types = ReadonlyMap<IrValueId, IrType>;

/** Types for a plan that only uses some of the physical bodies. Unissued inputs still need every SSA check. */
export function physicalValueTypes(program: PreparedIrProgram, projection: PreparedIrProgramRuntimeProjection) {
  const { functions } = projection.prepared;
  const owners = new Map(functions.map((fn) => [fn.unitId, fn]));
  const known = new Map<IrFunction, Types>();
  if (!isIssuedTypedIrProgram(program) || !program.runtime.includes(projection))
    for (const fn of functions) known.set(fn, preparedValueTypes(fn));
  return (unit: IrFunction["unitId"]): Types | undefined => {
    const fn = owners.get(unit);
    if (!fn) return undefined;
    let types = known.get(fn);
    if (!types) known.set(fn, (types = preparedValueTypes(fn)));
    return types;
  };
}

/** Retain an indexed table only for dense, ordinary SSA ids. The validated map already handles sparse inputs. */
function compact(types: Types): Types {
  if (types.size < 16) return types;
  let length = 0;
  for (const [id, type] of types) {
    if (!Number.isSafeInteger(id) || id < 0 || id >= types.size * 2 || id > 0xfffffffe || !type) return types;
    if (id >= length) length = id + 1;
  }
  return new DenseTypes(types, length);
}

/** Lookup by local index, enumeration in the validator's insertion order. */
class DenseTypes implements Types {
  readonly #entries: readonly (IrType | undefined)[];
  readonly #order: Uint32Array;

  constructor(source: Types, length: number) {
    const entries: (IrType | undefined)[] = Array.from({ length }, () => undefined);
    const order = new Uint32Array(source.size);
    let at = 0;
    for (const [id, type] of source) {
      entries[id] = type;
      order[at++] = id;
    }
    this.#entries = entries;
    this.#order = order;
  }

  get size(): number {
    return this.#order.length;
  }

  get(id: IrValueId): IrType | undefined {
    return Number.isSafeInteger(id) && id >= 0 && id < this.#entries.length ? this.#entries[id] : undefined;
  }

  has(id: IrValueId): boolean {
    return this.get(id) !== undefined;
  }

  *keys(): MapIterator<IrValueId> {
    for (const key of this.#order) yield key as IrValueId;
  }

  *values(): MapIterator<IrType> {
    for (const key of this.#order) yield this.#entries[key]!;
  }

  *entries(): MapIterator<[IrValueId, IrType]> {
    for (const key of this.#order) yield [key as IrValueId, this.#entries[key]!];
  }

  [Symbol.iterator](): MapIterator<[IrValueId, IrType]> {
    return this.entries();
  }

  forEach(visit: (type: IrType, id: IrValueId, map: Types) => void, receiver?: unknown): void {
    for (const key of this.#order) Reflect.apply(visit, receiver, [this.#entries[key]!, key as IrValueId, this]);
  }
}
