// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9868) The packed form of each function, read once for all who ask. */
import { KnownByFunction } from "../analysis/function-answers.js";
import type { IrFunction } from "../core/nodes.js";
import { FixedParts } from "./fixed-parts.js";
import type { PackedFunction } from "./packed-function.js";
import { readFunction } from "./read-function.js";
import { unpackFunction } from "./unpack-function.js";
import { Users } from "./users.js";

/** How large the parts may get, in characters and words. */
const LARGEST_PARTS = 10_000_000;

const readings = new KnownByFunction<PackedFunction>();
/** They hold rows of the reading, so they are forgotten with it. */
const users = new KnownByFunction<Users>();
/** What the functions of a compiler that keeps running have in common; started anew before it gets too large. */
let parts = new FixedParts();

/** `fn` as columns. Nobody may write to them, except for `onPacked`. */
export function readingOf(fn: IrFunction): PackedFunction {
  const reading = readings.get(fn);
  if (reading) return reading.known;
  if (parts.size > LARGEST_PARTS) parts = new FixedParts();
  return readings.set(fn, readFunction(fn, parts)).known;
}

/** Where `fn` uses its values and its slots, by the rows of `readingOf(fn)`. */
export function usersIn(fn: IrFunction): Users {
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
  readings.forget(fn);
  users.forget(fn);
  const after = change(packed) ? unpackFunction(packed) : fn;
  readings.set(after, packed);
  return after;
}
