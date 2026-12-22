// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export interface PreparedCallProfileIdentity {
  readonly unitId: string;
  readonly sourceId: string;
  readonly sourceSha256: string;
}

export interface CallTargetProfile {
  readonly schema: "prepared-call-targets-v1";
  readonly sites: readonly (PreparedCallProfileIdentity & {
    /** Evaluated callee SSA id for a method; call result SSA id for an exact Unit. */
    readonly value: number;
    readonly kind?: "guarded" | "unit";
    readonly targets: readonly (PreparedCallProfileIdentity & { readonly hits: number })[];
  })[];
}

export type CallProfileSources = ReadonlyMap<string, Omit<PreparedCallProfileIdentity, "unitId">>;
export type CallProfileHeat = Map<string, Map<number, Map<string, number>>>;

export function readCallProfile(
  profile: CallTargetProfile,
  sources: CallProfileSources,
  kind: CallTargetProfile["sites"][number]["kind"],
): CallProfileHeat {
  if (profile.schema !== "prepared-call-targets-v1") throw new Error("Invalid Prepared call-target profile");
  const matches = ({ unitId, sourceId, sourceSha256 }: PreparedCallProfileIdentity) => {
    const source = sources.get(unitId);
    return source?.sourceId === sourceId && source.sourceSha256 === sourceSha256;
  };
  const sites: CallProfileHeat = new Map();
  for (const site of profile.sites) {
    if (site.kind !== kind || !matches(site)) continue;
    if (!Number.isSafeInteger(site.value) || site.value < 0) throw new Error("Invalid Prepared call-target operand");
    const values = sites.get(site.unitId) ?? new Map<number, Map<string, number>>();
    const targets = values.get(site.value) ?? new Map<string, number>();
    for (const target of site.targets) {
      if (!matches(target)) continue;
      if (!Number.isSafeInteger(target.hits) || target.hits < 0) throw new Error("Invalid Prepared call-target hits");
      if (target.hits < 16) continue;
      targets.set(target.unitId, Math.max(target.hits, targets.get(target.unitId) ?? 0));
    }
    if (!targets.size) continue;
    values.set(site.value, targets);
    sites.set(site.unitId, values);
  }
  return sites;
}
