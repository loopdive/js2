// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { PreparedCallEdge } from "../../../ir/analysis/prepared-call-plan.js";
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
}

type Types = PhysicalModuleStorage["types"];
type Sites = ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>;
export type CallTargetPlan = Sites & { readonly training?: CallProfileSources };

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
  if (request.instrumentGuardedCalls === true) {
    if (request.sites.length) throw new Error("Guarded call training requires an empty profile");
    profiles.set(types, Object.assign(new Map<string, Map<number, string[]>>(), { training: sources }));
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
      const first = [...targets].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a === b ? 0 : 1)).slice(0, 3);
      return { unitId, value, first, hits: first[0]![1] };
    }),
  );
  ranked.sort((a, b) => b.hits - a.hits || (a.unitId < b.unitId ? -1 : a.unitId === b.unitId ? a.value - b.value : 1));
  const plan = new Map<string, Map<number, string[]>>();
  for (const { unitId, value, first } of ranked.slice(0, 64)) {
    const values = plan.get(unitId) ?? new Map<number, string[]>();
    values.set(
      value,
      first.map(([id]) => id),
    );
    plan.set(unitId, values);
  }
  if (plan.size) profiles.set(types, plan);
  if (guarded.size) guardedHeat.set(types, guarded);
}

export const guardedHitPrefix = "__js2_guarded_hit_";

/** A private numeric global per source edge, shared by copies of its wrapper.
 * The export name transports the two source identities across offline builds. */
export function guardedHitCounters(mod: PhysicalModuleStorage<NeutralInstr>, sources: CallProfileSources) {
  if (mod.exports.some((e) => e.name.startsWith(guardedHitPrefix)))
    throw new Error("Guarded call training export collision");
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
    const index = imported + globals.length;
    globals.push({
      name: "guardedHit" + ids.size,
      type: { kind: "i64" },
      mutable: true,
      init: [{ op: "i64.const", value: 0n }],
    });
    exports.push({ name: guardedHitPrefix + encodeURIComponent(label), desc: { kind: "global", index } });
    ids.set(label, index);
    return index;
  }
  return { reserve, storage: { globals, exports } };
}
