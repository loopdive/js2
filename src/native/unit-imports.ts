// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Give LLVM small callees across unit boundaries. Each address and all mutable
// state remain in their original unit. A missed inline is still a normal call.
import { type LlvmFunction, defineFunction } from "./llvm-definitions.js";

/** The text one unit may take in, and what the copies of bodies with a call in them may add up to. */
const UNIT_BYTES = 128 * 1024;
const NESTED_BYTES = 64 * 1024;
/**
 * (#10713) A body this short is a test in front of a rare call: a proxy test, the stack depth, a fixed field. Inlined, it
 * is about as long as the call it replaces, so its copies are not charged. Without it TypeScript's checker makes 36 %
 * more calls.
 */
const TINY_BODY = 1536;

/** `tiny` is 0 for the unit that measured call weights are tried on: they choose the sites of such bodies themselves. */
export function importedBodies(
  small: ReadonlyMap<string, LlvmFunction>,
  uses: ReadonlyMap<string, number>,
  own: ReadonlySet<string>,
  declarations: ReadonlyMap<string, string>,
  tiny = TINY_BODY,
): Map<string, string> {
  const output = new Map<string, string>();
  let budget = UNIT_BYTES;
  // A definition crosses the boundary once, but it can expand at thousands of
  // sites. Charge helpers containing calls for each possible inlined copy.
  let nestedBudget = NESTED_BYTES;
  const candidates = [...uses].filter(([name, count]) => count > 0 && !own.has(name) && small.has(name));
  for (const [name, count] of candidates.sort(([, a], [, b]) => b - a)) {
    if (budget < 32) break;
    const fn = small.get(name)!;
    const cost = fn.body.length > tiny && fn.body.includes(" call ") ? count * fn.body.length : 0;
    if (cost > nestedBudget) continue;
    const bytes = offerBody(name, fn, output, declarations, uses, own, budget);
    budget -= bytes;
    if (bytes) nestedBudget -= cost;
  }
  return output;
}

/** The frame supplies runtime and intrinsic declarations. A cross-unit body
 * must bring declarations for all its other references, including cold calls. */
export function offerBody(
  name: string,
  fn: LlvmFunction,
  output: Map<string, string>,
  declarations: ReadonlyMap<string, string>,
  uses: ReadonlyMap<string, number>,
  own: ReadonlySet<string>,
  budget: number,
): number {
  const def = defineFunction(fn, "available_externally hidden");
  let bytes = def.length + 1;
  const extra = new Map<string, string>();
  for (const [symbol] of fn.body.matchAll(/@[\w.$-]+/g)) {
    if (own.has(symbol) || uses.has(symbol) || output.has(symbol) || extra.has(symbol)) continue;
    const decl = declarations.get(symbol);
    if (!decl) continue;
    extra.set(symbol, decl);
    bytes += decl.length + 1;
  }
  if (bytes > budget) return 0;
  output.set(name, def);
  for (const [symbol, decl] of extra) output.set(symbol, decl);
  return bytes;
}
