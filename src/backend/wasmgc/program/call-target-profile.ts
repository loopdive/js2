// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { PreparedCallEdge } from "../../../ir/analysis/prepared-call-plan.js";
import { walkInstructionMultiplicity } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  readCallProfile,
  type CallTargetProfile as RecordedCalls,
  type CallProfileSources,
} from "../../../shared/contracts/prepared-call-profile.js";
/** Request counters only on the separate training compile. */
export interface CallTargetProfile extends RecordedCalls {
  readonly instrumentGuardedCalls?: true;
  /** Sample ordinary, dynamically selected callbacks separately from guarded methods. */
  readonly instrumentCallbackCalls?: true;
}

type Types = PhysicalModuleStorage["types"];
type Sites = ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>;
export type CallTargetPlan = Sites & {
  readonly training?: CallProfileSources;
  readonly callbackTraining?: CallProfileSources;
};

/** Shared minimum for expanding a private typed guard and its method. */
export const MIN_TYPED_HITS = 4096;

const profiles = new WeakMap<Types, CallTargetPlan>();
interface GuardedInlineFacts {
  readonly arity: number;
  readonly irCost: number;
  readonly escapingParameters: number;
  /** Candidate descriptor reuse on this exact guarded edge. */
  readonly reusableEdgeDescriptors: number;
}
interface GuardedCallFacts {
  /** An edge in a recursive component can carry reads but has no inlining evidence. */
  readonly inline?: GuardedInlineFacts;
  /** Only the authenticated receiver and method hit may reuse this live data read. */
  readonly conditionalReadKey?: string;
  /** A false exit guarded by a single data read on the method receiver.
   * The backend must still authenticate the exact predicate and call. */
  readonly falseExitReadKey?: string;
  readonly readPairKeys?: readonly [string, string];
}
type ObservedGuard = GuardedCallFacts & { readonly hits: number };
/** One entry for each guarded edge: by the caller, the evaluated callee and the target. */
type ByEdge<T> = Map<string, Map<number, Map<string, T>>>;
type GuardedFactLookup = (caller: string, value: number, target: string) => GuardedCallFacts | undefined;
const guardedHeat = new WeakMap<Types, ByEdge<ObservedGuard>>();

export const preparedGuardedCallHeat = (types: Types) => guardedHeat.get(types);

export const preparedCallTargets = (types: Types) => profiles.get(types);

export function copyCallTargetProfile(from: Types, to: Types): void {
  const plan = profiles.get(from);
  if (plan) profiles.set(to, plan);
  const heat = guardedHeat.get(from);
  if (heat) guardedHeat.set(to, heat);
}

function setEdge<T>(edges: ByEdge<T>, caller: string, value: number, target: string, entry: T): void {
  const byValue = edges.get(caller) ?? new Map<number, Map<string, T>>();
  const byTarget = byValue.get(value) ?? new Map<string, T>();
  byTarget.set(target, entry);
  byValue.set(value, byTarget);
  edges.set(caller, byValue);
}

/** What the authenticated hit of one guarded edge proves. A recursive edge without a known read proves nothing. */
function guardedEdgeFacts(edge: PreparedCallEdge): GuardedCallFacts | undefined {
  const transferred = edge.carry?.sharedFields;
  const readPairKeys =
    transferred?.length === 2 &&
    transferred.every(({ source, use, value }) => source.kind === "read" && use.kind === "read" && value !== undefined)
      ? ([transferred[0]!.use.key, transferred[1]!.use.key] as const)
      : undefined;
  const falseExit = edge.guardedExits.find(
    ({ result, reads }) => result.kind === "boolean" && !result.value && reads.length === 1 && reads[0]!.isReceiver,
  );
  const reads = {
    readPairKeys,
    conditionalReadKey: edge.conditionalRead?.key,
    falseExitReadKey: falseExit?.reads[0]?.key,
  };
  if (edge.recursive) return Object.values(reads).some((key) => key !== undefined) ? reads : undefined;
  return {
    inline: {
      irCost: edge.cost,
      arity: edge.actualArity,
      escapingParameters: edge.summary.escapes.size,
      reusableEdgeDescriptors: edge.trialCost.reusedDescriptorReads,
    },
    ...reads,
  };
}

/** The facts of every guarded edge. `edges` is asked only when `request` profiles a guarded site at all. */
export function guardedCallFacts(
  request: CallTargetProfile,
  edges: () => Iterable<PreparedCallEdge>,
): GuardedFactLookup | undefined {
  if (!request.sites.some((site) => site.kind === "guarded")) return undefined;
  const facts: ByEdge<GuardedCallFacts> = new Map();
  for (const edge of edges()) {
    const proof = edge.kind === "guarded" ? guardedEdgeFacts(edge) : undefined;
    if (proof) setEdge(facts, edge.caller.unitId, edge.call.args[1]!, edge.target.unitId, proof);
  }
  return (caller, value, target) => facts.get(caller)?.get(value)?.get(target);
}

export function registerCallTargetProfile(
  types: Types,
  request: CallTargetProfile,
  sources: CallProfileSources,
  guardedFacts?: GuardedFactLookup,
): void {
  const sites = readCallProfile(request, sources, undefined);
  if (request.instrumentGuardedCalls === true || request.instrumentCallbackCalls === true) {
    if (request.sites.length) throw new Error("Guarded call training requires an empty profile");
    profiles.set(
      types,
      Object.assign(new Map<string, Map<number, string[]>>(), {
        ...(request.instrumentGuardedCalls === true && { training: sources }),
        ...(request.instrumentCallbackCalls === true && { callbackTraining: sources }),
      }),
    );
    return;
  }
  const guarded: ByEdge<ObservedGuard> = new Map();
  if (guardedFacts) {
    for (const [caller, values] of readCallProfile(request, sources, "guarded")) {
      for (const [value, targets] of values) {
        for (const [target, hits] of targets) {
          const proof = guardedFacts(caller, value, target);
          if (proof) setEdge(guarded, caller, value, target, { ...proof, hits });
        }
      }
    }
  }
  const ranked = [...sites].flatMap(([unitId, values]) =>
    [...values].map(([value, targets]) => {
      const sorted = [...targets].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a === b ? 0 : 1));
      return { unitId, value, sorted, hits: sorted[0]![1] };
    }),
  );
  ranked.sort((a, b) => b.hits - a.hits || (a.unitId < b.unitId ? -1 : a.unitId === b.unitId ? a.value - b.value : 1));
  const plan = new Map<string, Map<number, string[]>>();
  // Reserve the existing three choices per site first. Spend spare tag/arm
  // capacity on a hot site's misses only when each next target accounts for
  // at least half the remaining observations. Keep even a skewed chain short.
  const siteLimit = 64;
  const width = 3;
  const selected = ranked.slice(0, siteLimit);
  let spare = siteLimit * width - selected.reduce((sum, { sorted }) => sum + Math.min(width, sorted.length), 0);
  for (const { unitId, value, sorted, hits } of selected) {
    const values = plan.get(unitId) ?? new Map<number, string[]>();
    const targets = sorted.slice(0, width).map(([id]) => id);
    if (hits >= MIN_TYPED_HITS && spare && sorted.length > width) {
      const tail = sorted.slice(width);
      let misses = tail.reduce((sum, [, count]) => sum + count, 0);
      for (const [id, count] of tail) {
        if (!spare || targets.length === 2 * width || count * 2 < misses || count < MIN_TYPED_HITS / 16) break;
        targets.push(id);
        spare--;
        misses -= count;
      }
    }
    values.set(value, targets);
    plan.set(unitId, values);
  }
  if (plan.size) profiles.set(types, plan);
  if (guarded.size) guardedHeat.set(types, guarded);
}

export const guardedHitPrefix = "__js2_guarded_hit_";
export const callbackHitPrefix = "__js2_callback_hit_";

// Bound additional tagged allocation sites, emitted comparisons and counters independently.
// A callback export name is percent-encoded ASCII. At most 1 MiB of labels per module.
export const callbackProbeLimit = 512;
const maxCallbackLabel = 2048;

/** Decline repeated sites, including one instruction reused across functions. */
export function uniqueCallbackSites(mod: PhysicalModuleStorage<NeutralInstr>) {
  const seen = new Set<NeutralInstr>();
  const unique = new Set<NeutralInstr>();
  walkInstructionMultiplicity(
    mod.functions.map((fn) => fn.body),
    (op) => {
      if ((op.op !== "record.new" || !op.sourceClosure) && (op.op !== "call" || !op.callTargetProfile)) return;
      if (seen.has(op)) unique.delete(op);
      else {
        seen.add(op);
        unique.add(op);
      }
    },
  );
  return unique;
}

function knownUnit(sources: CallProfileSources, unit: string) {
  const source = sources.get(unit);
  return !!unit && !!source?.sourceId && /^[a-f0-9]{64}$/.test(source.sourceSha256);
}

/** A name alone cannot identify code. Reject ambiguous units even if one of their
 * signatures happens to fit. The dispatcher must still authenticate each actual tag. */
export function callbackUnits(
  targets: readonly { readonly unitId?: string; readonly arity: number }[],
  sources: CallProfileSources,
) {
  const units = new Set<string>();
  const seen = new Set<string>();
  for (const { unitId, arity } of targets) {
    if (!unitId || !knownUnit(sources, unitId)) continue;
    if (seen.has(unitId)) units.delete(unitId);
    else if (arity === 0 || arity === 1) units.add(unitId);
    seen.add(unitId);
    if (units.size > callbackProbeLimit) return new Set<string>();
  }
  return units;
}

/** A private numeric global per source edge, shared by copies of its wrapper.
 * The export name transports the two source identities across offline builds. */
export function guardedHitCounters(
  mod: PhysicalModuleStorage<NeutralInstr>,
  sources: CallProfileSources,
  prefix = guardedHitPrefix,
) {
  if (mod.exports.some((e) => e.name.startsWith(prefix))) throw new Error("Guarded call training export collision");
  const globals = mod.globals.slice();
  const exports = mod.exports.slice();
  const imported = mod.imports.filter((i) => i.desc.kind === "global").length;
  const ids = new Map<string, number>();
  function reserve(site: { unitId: string; value: number } | undefined, targetId: string | undefined) {
    if (!site || !targetId) return;
    const caller = sources.get(site.unitId),
      target = sources.get(targetId);
    if (!caller || !target) return;
    const label = JSON.stringify([{ ...caller, unitId: site.unitId }, site.value, { ...target, unitId: targetId }]);
    const old = ids.get(label);
    if (old !== undefined) return old;
    const name = prefix + encodeURIComponent(label);
    if (
      prefix === callbackHitPrefix &&
      (ids.size >= callbackProbeLimit ||
        name.length > maxCallbackLabel ||
        !Number.isSafeInteger(site.value) ||
        site.value < 0 ||
        !knownUnit(sources, site.unitId) ||
        !knownUnit(sources, targetId))
    )
      return;
    const index = imported + globals.length;
    globals.push({
      name: (prefix === callbackHitPrefix ? "callbackHit" : "guardedHit") + ids.size,
      type: { kind: "i64" },
      mutable: true,
      init: [{ op: "i64.const", value: 0n }],
    });
    exports.push({ name, desc: { kind: "global", index } });
    ids.set(label, index);
    return index;
  }
  return { reserve, storage: { globals, exports } };
}
