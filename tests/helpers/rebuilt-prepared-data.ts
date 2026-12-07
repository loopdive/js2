// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { freezePreparedIrRuntimeValue } from "../../src/ir/program/data.js";
import type { PreparedIrProgram } from "../../src/ir/program/prepared-contracts.js";

/**
 * An equal prepared-data tree in which every object is new.
 *
 * Tests that check an owner or attachment is authenticated by identity, not by equal data, need such a copy.
 * `freezePreparedIrValue` alone no longer makes one: since #7354 Perf6 (480572a14e, effbcccab7) it returns data that is
 * already deeply frozen unchanged, so the "copy" keeps every identity. Rebuild first, then freeze.
 *
 * Prepared data is acyclic (outside IR class shapes, which these callers do not hold) and contains only arrays,
 * null-prototype records and frozen maps/sets.
 * Every rebuilt property is enumerable; prepared data holds no non-enumerable properties.
 */
export function rebuiltPreparedData<T>(value: T): T {
  return rebuild(value) as T;
}

function rebuild(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(rebuild);
  const tag = Object.prototype.toString.call(value);
  if (value instanceof Map || tag === "[object FrozenMap]")
    return new Map([...(value as Iterable<[unknown, unknown]>)].map(([key, item]) => [rebuild(key), rebuild(item)]));
  if (value instanceof Set || tag === "[object FrozenSet]")
    return new Set([...(value as Iterable<unknown>)].map(rebuild));
  const copy = Object.create(null) as Record<PropertyKey, unknown>;
  for (const key of Reflect.ownKeys(value)) copy[key] = rebuild((value as Record<PropertyKey, unknown>)[key]);
  return copy;
}

/**
 * `value` (a fixture assembled from prepared data: a spread program, edited bodies, derivation options) frozen in
 * place, children before parents, as every producer of prepared data must freeze (#7704). A requirement record frozen
 * over a fixture that can still change throws with the self-checks on. Identities are kept, so a projection passed
 * beside its program stays the program's own. Mutate a fixture before this, never after.
 */
export function frozenFixture<T>(value: T): T {
  return freezePreparedIrRuntimeValue(value);
}

/**
 * A copy of `original` whose bodies (both views) and allocation snapshot are its own, to edit for a corruption probe.
 * The rest is shared with `original`. Freeze it with `frozenFixture` before anything derives from it.
 */
export function isolatedProgramCopy(original: PreparedIrProgram) {
  const projection = {
    ...original.runtime[0]!,
    prepared: { ...original.runtime[0]!.prepared, functions: structuredClone(original.runtime[0]!.prepared.functions) },
  };
  const program = {
    ...original,
    ir: { ...original.ir, functions: structuredClone(original.ir.functions) },
    allocations: structuredClone(original.allocations),
    runtime: [projection],
  };
  return { program, projection };
}
