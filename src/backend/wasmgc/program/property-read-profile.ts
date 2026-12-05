// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";

const SCHEMA = "wasmgc-own-data-reads-v1";
export const counterExport = "__js2_pgo_read_count";
export const siteCountPrefix = "__js2_pgo_read_sites_";

/** Counts from one training instance of the indicated uninstrumented module. */
export interface PropertyReadProfile {
  readonly schema: typeof SCHEMA;
  readonly moduleSha256: string;
  readonly sites: readonly (readonly [reads: number, ownHits: number])[];
}

export type PropertyReadProfiling =
  | { readonly mode: "instrument" }
  | { readonly mode: "use"; readonly profile: PropertyReadProfile };

/** Call after running a representative workload on an instrumented standalone module. */
export function collectPropertyReadProfile(instance: WebAssembly.Instance): PropertyReadProfile {
  const markers = Object.keys(instance.exports).filter((name) => name.startsWith(siteCountPrefix));
  const marker = markers[0];
  const count = marker && instance.exports[marker];
  const read = instance.exports[counterExport];
  if (markers.length !== 1 || !marker || !(count instanceof WebAssembly.Global))
    throw new Error("Missing WasmGC property-read training exports");
  const moduleSha256 = marker.slice(siteCountPrefix.length);
  if (!/^[a-f0-9]{64}$/.test(moduleSha256) || !Number.isSafeInteger(count.value) || count.value < 0)
    throw new Error("Invalid WasmGC property-read training metadata");
  if (typeof read !== "function") {
    if (count.value === 0) return { schema: SCHEMA, moduleSha256, sites: [] };
    throw new Error("Missing WasmGC property-read counters");
  }
  const sites: [number, number][] = [];
  for (let site = 0; site < count.value; site++) sites.push([read(2 * site), read(2 * site + 1)]);
  return { schema: SCHEMA, moduleSha256, sites };
}

export function hotOwnDataSites(profile: PropertyReadProfile, moduleSha256: string): Set<number> {
  if (profile.schema !== SCHEMA || profile.moduleSha256 !== moduleSha256)
    throw new Error("WasmGC property-read profile belongs to a different compiler output");
  const rows: { site: number; hits: number }[] = [];
  for (const [site, [reads, hits]] of profile.sites.entries()) {
    if (!Number.isSafeInteger(reads) || !Number.isSafeInteger(hits) || hits < 0 || hits > reads)
      throw new Error("Invalid WasmGC property-read counter");
    if (reads >= 16 && hits >= 0.98 * reads) rows.push({ site, hits });
  }
  rows.sort((a, b) => b.hits - a.hits || a.site - b.site);
  return new Set(rows.slice(0, 64).map(({ site }) => site));
}

export interface PropertyReadTrainingRequest<M> {
  readonly request: PropertyReadProfiling;
  readonly fingerprint: (baseline: M) => string;
}

export function checkTrainingExports(module: PhysicalModuleStorage): void {
  if (module.exports.some((e) => e.name === counterExport || e.name.startsWith(siteCountPrefix)))
    throw new Error("WasmGC property-read training export collision");
}

/** An explicitly trained module with no eligible property reads reports a verified empty profile. */
export function emptyPropertyReadProfile<M extends PhysicalModuleStorage>(
  module: M,
  training: PropertyReadTrainingRequest<M>,
): M {
  const digest = training.fingerprint(module);
  if (training.request.mode === "use") {
    const { profile } = training.request;
    hotOwnDataSites(profile, digest);
    if (profile.sites.length) throw new Error("WasmGC property-read site count mismatch");
    return module;
  }
  checkTrainingExports(module);
  const index = module.globals.length + module.imports.filter((i) => i.desc.kind === "global").length;
  return {
    ...module,
    globals: [
      ...module.globals,
      { name: "propertyReadSiteCount", type: { kind: "i32" }, mutable: false, init: [{ op: "i32.const", value: 0 }] },
    ],
    exports: [...module.exports, { name: siteCountPrefix + digest, desc: { kind: "global", index } }],
  };
}
