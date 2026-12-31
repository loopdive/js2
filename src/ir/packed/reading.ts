// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9868) The packed form of each function, read once for all who ask. */
import { KnownByFunction } from "../analysis/function-answers.js";
import { observedBound } from "../analysis/observed-bound.js";
import type { IrFunction } from "../core/nodes.js";
import { FixedParts } from "./fixed-parts.js";
import type { PackedFunction } from "./packed-function.js";
import { readFunction } from "./read-function.js";
import { unpackFunction } from "./unpack-function.js";
import { Users } from "./users.js";

/** How large the parts may get, in characters and words. */
const LARGEST_PARTS = 10_000_000;

class Readings {
  readonly functions = new KnownByFunction<PackedFunction>();
  /** User rows belong to the same packed function. */
  readonly users = new KnownByFunction<Users>();
  parts = new FixedParts();
}

const shared = new Readings();
const observations = new WeakMap<NonNullable<typeof observedBound>, Readings>();

// Lowering may already have interned the literal under observation. A prior
// answer can hide a read or look like a second constant of equal value.
// All functions in this optimization must share one fresh set of tables.
function current(): Readings {
  if (!observedBound) return shared;
  let local = observations.get(observedBound);
  if (!local) observations.set(observedBound, (local = new Readings()));
  return local;
}

/** `fn` as columns. Nobody may write to them, except for `onPacked`. */
export function readingOf(fn: IrFunction): PackedFunction {
  const cache = current();
  const reading = cache.functions.get(fn);
  if (reading) return reading.known;
  if (cache.parts.size > LARGEST_PARTS) cache.parts = new FixedParts();
  return cache.functions.set(fn, readFunction(fn, cache.parts)).known;
}

/** Where `fn` uses its values and its slots, by the rows of `readingOf(fn)`. */
export function usersIn(fn: IrFunction): Users {
  const { users } = current();
  return (users.get(fn) ?? users.set(fn, new Users(readingOf(fn)))).known;
}

/**
 * `fn` as `change` leaves it, which answers whether it changed anything. The same reference if not, and for a function
 * whose blocks are out of order: the packed form goes by their places and would hide that from the verifier.
 *
 * Nothing is copied. The columns of `fn` become those of the answer; `fn` is read anew should anyone still ask about it.
 */
export function onPacked(fn: IrFunction, change: (packed: PackedFunction) => boolean): IrFunction {
  if (fn.blocks.some(({ id }, place) => (id as number) !== place)) return fn;
  const packed = readingOf(fn);
  const { functions, users } = current();
  functions.forget(fn);
  users.forget(fn);
  const after = change(packed) ? unpackFunction(packed) : fn;
  functions.set(after, packed);
  return after;
}
