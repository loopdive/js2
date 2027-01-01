// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Prior observations rank existing calls. They never supply definitions, types or values.
import type { LlvmFunction } from "./llvm-definitions.js";
import { importedBodies, offerBody } from "./unit-imports.js";

export interface NativeCallWeight {
  /** LLVM symbols without @ or a platform prefix, from an earlier optimized object. */
  readonly caller: string;
  readonly callee: string;
  readonly weight: number;
}

// Only the unannotated, direct integer calls emitted by the native backend.
// If some calls to a candidate have other syntax, leave the whole callee out.
const DIRECT = /\bcall (?:tailcc|fastcc) i(?:32|64) (@[\w.$-]+)\([^()\n]*\)$/gm;

interface Pair {
  readonly order: number;
  readonly weight: number;
  count: number;
  hot: boolean;
}

interface Candidate {
  readonly name: string;
  readonly fn: LlvmFunction;
  readonly pairs: Map<string, Pair>;
  count: number;
  weight: number;
}

// A short leaf or one conditional call. Unconditional wrappers would still
// have to call through and usually displace a useful field reader.
function eligible(body: string) {
  if (body.length > 1200) return false;
  const call = body.indexOf(" call ");
  if (call < 0) return true;
  const branch = body.indexOf("br i1 ");
  return branch >= 0 && branch < call && body.lastIndexOf(" call ") === call;
}

function rank(
  candidates: Map<string, Candidate>,
  profiles: Map<string, Map<string, number>>,
  own: Set<string>,
  uses: Map<string, number>,
  definitions: string[],
  callers: string[],
) {
  let order = 0;
  const wrappers = new Map<string, Set<string>>();
  for (const [i, definition] of definitions.entries()) {
    const caller = callers[i]!;
    // A call can be attributed to an outer function after LLVM inlines
    // a wrapper. Count only one verified direct step in this same unit,
    // and only for ranking. It cannot grant an unmeasured site a copy.
    const here = new Set<string>();
    for (const [, target] of definition.matchAll(/\bcall [^@%\n]*(@[\w.$-]+)\(/g))
      if (own.has(target!)) here.add(target!);
    if (here.size) wrappers.set(caller, here);
    for (const [, name] of definition.matchAll(DIRECT)) {
      const c = candidates.get(name!);
      if (!c) continue;
      let pair = c.pairs.get(caller);
      if (!pair) {
        const weight = profiles.get(c.name)!.get(caller) ?? 0;
        c.pairs.set(caller, (pair = { order: order++, weight, count: 0, hot: false }));
        c.weight += weight;
      }
      pair.count++;
      c.count++;
    }
  }
  for (const c of candidates.values()) {
    if (!c.weight) continue;
    for (const [caller, weight] of profiles.get(c.name)!) {
      const via = wrappers.get(caller);
      if (via && !c.pairs.has(caller) && [...via].some((name) => c.pairs.has(name))) c.weight += weight;
    }
  }
  return [...candidates.values()]
    .filter((c) => c.weight > 0 && Number.isFinite(c.weight) && c.count === uses.get(c.name))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4);
}

/** Limit copies at the actual call sites, not just the size of a single import.
 * LLVM's profile has no way to distinguish sites of the same pair. */
function choose(picks: Candidate[]) {
  const sites = picks.reduce((n, c) => n + c.count, 0);
  let remaining = sites < 100 ? sites : Math.floor(sites / 20);
  let expansion = 2 * 1024 * 1024;
  const pairs = picks.flatMap(({ fn, pairs }) =>
    [...pairs.values()].map((pair) => ({
      pair,
      density: pair.weight / pair.count,
      bytes: pair.count * fn.body.length,
    })),
  );
  for (const { pair, density, bytes } of pairs.sort((a, b) => b.density - a.density || a.pair.order - b.pair.order)) {
    if (!density || pair.count > remaining || bytes > expansion) continue;
    remaining -= pair.count;
    expansion -= bytes;
    pair.hot = true;
  }
}

export function trainedImports(
  weights: readonly NativeCallWeight[],
  small: ReadonlyMap<string, LlvmFunction>,
  declarations: ReadonlyMap<string, string>,
) {
  const profiles = new Map<string, Map<string, number>>();
  for (const { caller, callee, weight } of weights) {
    if (!Number.isFinite(weight) || weight <= 0 || caller === callee) continue;
    const name = "@" + callee;
    const fn = small.get(name);
    if (!fn || !eligible(fn.body)) continue;
    let callers = profiles.get(name);
    if (!callers) profiles.set(name, (callers = new Map()));
    const from = "@" + caller;
    callers.set(from, (callers.get(from) ?? 0) + weight);
  }

  return (base: Map<string, string>, own: Set<string>, uses: Map<string, number>, definitions: string[]) => {
    const candidates = new Map<string, Candidate>();
    // Missing edges can mean LLVM already inlined a helper. Keep those imports.
    // Only reconsider an existing body if charging for every copy would exclude it.
    const paid = importedBodies(small, uses, own, declarations, 0);
    for (const [name, count] of uses) {
      if (!count || !profiles.has(name) || !base.has(name)) continue;
      if (paid.has(name) && base.get(name)!.startsWith("define ")) continue;
      candidates.set(name, { name, fn: small.get(name)!, pairs: new Map(), count: 0, weight: 0 });
    }
    if (!candidates.size) return;
    const callers = [...own];
    const picks = rank(candidates, profiles, own, uses, definitions, callers);
    if (!picks.length) return;
    choose(picks);

    const out = new Map(base);
    let budget = 512 * 1024;
    const offered = new Map<string, Candidate>();
    for (const c of picks) {
      const cold = [...c.pairs.values()].filter((p) => !p.hot);
      if (cold.length === c.pairs.size) continue;
      const cost = cold.reduce((n, p) => n + p.count * " noinline".length, 0);
      const bytes = offerBody(c.name, c.fn, out, declarations, uses, own, budget - cost);
      if (!bytes) continue;
      budget -= bytes + cost;
      offered.set(c.name, c);
    }
    if (!offered.size) return;
    // Do not open up another, unbudgeted call from inside an imported body.
    for (const definition of out.values()) {
      if (!definition.startsWith("define ")) continue;
      const body = definition.slice(definition.indexOf("\n"));
      for (const [, target] of body.matchAll(/(@[\w.$-]+)\(/g)) if (offered.has(target!)) return;
    }
    return [
      ...out.values(),
      ...definitions.map((text, i) =>
        text.replace(DIRECT, (call, name) =>
          offered.get(name)?.pairs.get(callers[i]!)?.hot === false ? call + " noinline" : call,
        ),
      ),
    ];
  };
}
