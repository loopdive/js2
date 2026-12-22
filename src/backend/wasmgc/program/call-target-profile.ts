// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  readCallProfile,
  type CallTargetProfile,
  type CallProfileSources,
} from "../../../shared/contracts/prepared-call-profile.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
export type { CallTargetProfile } from "../../../shared/contracts/prepared-call-profile.js";

type Types = PhysicalModuleStorage<NeutralInstr>["types"];
type Sites = ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>;
export type CallTargetPlan = Sites;

/** Shared minimum for expanding a private typed guard and its method. */
export const MIN_TYPED_HITS = 4096;

const profiles = new WeakMap<Types, Sites>();
interface GuardedInlineFacts {
  readonly arity: number;
  readonly irCost: number;
  readonly escapingParameters: number;
  /** Candidate descriptor reuse on this exact guarded edge. */
  readonly reusableEdgeDescriptors: number;
}
export interface GuardedCallFacts {
  /** An edge in a recursive component can carry reads but has no inlining evidence. */
  readonly inline?: GuardedInlineFacts;
  /** Only the authenticated receiver and method hit may reuse this live data read. */
  readonly conditionalReadKey?: string;
  /** A false exit guarded by a single data read on the method receiver.
   * The backend must still authenticate the exact predicate and call. */
  readonly falseExitReadKey?: string;
  /** Exact method body on a non-null try-array-tail-read hit. Authenticate
   * the target, field key and all native array guards again before reuse. */
  readonly arrayTailReadKey?: string;
  readonly readPairKeys?: readonly [string, string];
}
type ObservedGuard = GuardedCallFacts & { readonly hits: number };
type Heat = Map<string, Map<number, Map<string, ObservedGuard>>>;
const guardedHeat = new WeakMap<Types, Heat>();

export const preparedGuardedCallHeat = (types: Types) => guardedHeat.get(types);

export const preparedCallTargets = (types: Types) => profiles.get(types);

export function copyCallTargetProfile(from: Types, to: Types): void {
  const plan = profiles.get(from);
  if (plan) profiles.set(to, plan);
  const heat = guardedHeat.get(from);
  if (heat) guardedHeat.set(to, heat);
}

export function registerCallTargetProfile(
  types: Types,
  request: CallTargetProfile,
  sources: CallProfileSources,
  guardedFacts?: (caller: string, value: number, target: string) => GuardedCallFacts | undefined,
): void {
  const sites = readCallProfile(request, sources, undefined);
  const guarded: Heat = new Map();
  if (guardedFacts) {
    for (const [caller, values] of readCallProfile(request, sources, "guarded")) {
      for (const [value, targets] of values) {
        for (const [target, hits] of targets) {
          const proof = guardedFacts(caller, value, target);
          if (!proof) continue;
          const byValue = guarded.get(caller) ?? new Map<number, Map<string, ObservedGuard>>();
          const byTarget = byValue.get(value) ?? new Map<string, ObservedGuard>();
          byTarget.set(target, { ...proof, hits });
          byValue.set(value, byTarget);
          guarded.set(caller, byValue);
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
