// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Give LLVM small callees across unit boundaries. Each address and all mutable
// state remain in their original unit. A missed inline is still a normal call.
import { type LlvmFunction, defineFunction } from "./llvm-definitions.js";

export function importedBodies(
  small: ReadonlyMap<string, LlvmFunction>,
  uses: ReadonlyMap<string, number>,
  own: ReadonlySet<string>,
  declarations: ReadonlyMap<string, string>,
): Map<string, string> {
  const output = new Map<string, string>();
  let budget = 64 * 1024;
  // A definition crosses the boundary once, but it can expand at thousands of
  // sites. Charge helpers containing calls for each possible inlined copy.
  let nestedBudget = 64 * 1024;
  const candidates = [...uses.keys()].filter((name) => uses.get(name)! > 0 && !own.has(name) && small.has(name));
  candidates.sort((a, b) => uses.get(b)! - uses.get(a)!);
  for (const name of candidates) {
    if (budget < 32) break;
    const fn = small.get(name)!;
    if (fn.body.length > budget) continue;
    const cost = fn.body.includes(" call ") ? uses.get(name)! * fn.body.length : 0;
    if (cost > nestedBudget) continue;
    const def = defineFunction(fn, "available_externally hidden");
    const extra = new Map<string, string>();
    let bytes = def.length + 1;
    // The usual frame supplies runtime and intrinsic declarations. New program
    // references also need declarations, even for calls LLVM does not inline.
    for (const [symbol] of fn.body.matchAll(/@[\w.$-]+/g)) {
      if (own.has(symbol) || uses.has(symbol) || output.has(symbol) || extra.has(symbol)) continue;
      const decl = declarations.get(symbol);
      if (!decl) continue;
      extra.set(symbol, decl);
      bytes += decl.length + 1;
    }
    if (bytes > budget) continue;
    budget -= bytes;
    nestedBudget -= cost;
    output.set(name, def);
    // A transitive target has no call count in this unit. Import its declaration only.
    for (const [symbol, decl] of extra) output.set(symbol, decl);
  }
  return output;
}
