// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { callbackHitPrefix, guardedHitPrefix } from "../../src/backend/wasmgc/program/call-target-profile.js";
import type {
  CallTargetProfile,
  PreparedCallProfileIdentity,
} from "../../src/shared/contracts/prepared-call-profile.js";
import { externalAcornWorkloads } from "./wasmgc-cold-if.js";

function identity(input: unknown): PreparedCallProfileIdentity {
  assert(input && typeof input === "object");
  assert("unitId" in input && typeof input.unitId === "string");
  assert("sourceId" in input && typeof input.sourceId === "string");
  assert(
    "sourceSha256" in input && typeof input.sourceSha256 === "string" && /^[a-f0-9]{64}$/.test(input.sourceSha256),
  );
  return { unitId: input.unitId, sourceId: input.sourceId, sourceSha256: input.sourceSha256 };
}

const counterNames = (module: WebAssembly.Module, includeCallbacks: boolean): string[] =>
  WebAssembly.Module.exports(module)
    .filter(
      (e) =>
        e.kind === "global" &&
        (e.name.startsWith(guardedHitPrefix) || (includeCallbacks && e.name.startsWith(callbackHitPrefix))),
    )
    .map((e) => e.name);

/** Whether an instrumented build has calls to count. Where the types are known, every call may be direct. */
export const countsCalls = (binary: Uint8Array): boolean =>
  counterNames(new WebAssembly.Module(Uint8Array.from(binary)), true).length > 0;

/** Run only external training inputs. Each gets its own instance, and
 * initialization and the first call are excluded from the profile. */
export function recordGuardedCalls(
  binary: Uint8Array,
  workloads: readonly ((exports: WebAssembly.Exports) => void)[],
  initialize?: (exports: WebAssembly.Exports) => void,
  includeCallbacks = false,
): CallTargetProfile {
  const module = new WebAssembly.Module(Uint8Array.from(binary));
  const names = counterNames(module, includeCallbacks);
  assert(names.length, "expected an instrumented guarded call module");
  const counts = new Map<string, bigint>();
  for (const run of workloads) {
    const { exports } = new WebAssembly.Instance(module);
    initialize?.(exports);
    run(exports);
    const counters = names.map((name) => {
      const counter = exports[name];
      assert(counter instanceof WebAssembly.Global && typeof counter.value === "bigint");
      return { name, counter, cold: counter.value };
    });
    run(exports);
    for (const { name, counter, cold } of counters) {
      const delta = counter.value - cold;
      assert(delta >= 0n);
      const previous = counts.get(name);
      // Ordinary callbacks must occur in every warm workload. Retain the existing
      // aggregate count for authenticated method sites, including mixed profiles.
      if (includeCallbacks && name.startsWith(callbackHitPrefix))
        counts.set(name, previous === undefined || delta < previous ? delta : previous);
      else counts.set(name, (previous ?? 0n) + delta);
    }
  }

  const sites: CallTargetProfile["sites"][number][] = [];
  for (const [name, count] of counts) {
    if (!count) continue;
    const callback = includeCallbacks && name.startsWith(callbackHitPrefix);
    const prefix = callback ? callbackHitPrefix : guardedHitPrefix;
    const label: unknown = JSON.parse(decodeURIComponent(name.slice(prefix.length)));
    assert(Array.isArray(label) && label.length === 3);
    const [caller, value, target] = label;
    assert(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
    const hits = Number(count);
    assert(Number.isSafeInteger(hits));
    sites.push({
      ...identity(caller),
      value,
      ...(!callback && { kind: "guarded" as const }),
      targets: [{ ...identity(target), hits }],
    });
  }
  return { schema: "prepared-call-targets-v1", sites };
}

/** How many calls of each kind the workloads made. */
export function callCoverage(profile: CallTargetProfile) {
  let guarded = 0;
  let callbacks = 0;
  for (const site of profile.sites) {
    if (!site.targets.some((target) => target.hits > 0)) continue;
    if (site.kind === "guarded") guarded++;
    else if (site.kind === undefined) callbacks++;
  }
  return { guarded, callbacks };
}

/** The mixed CLI must never silently write a single-lane profile. */
export function mixedCallCoverage(profile: CallTargetProfile) {
  const { guarded, callbacks } = callCoverage(profile);
  assert(guarded && callbacks, `expected warm hits in both lanes (guarded=${guarded}, callbacks=${callbacks})`);
  return { guarded, callbacks };
}

// Build with callTargetProfiling set to {schema:"prepared-call-targets-v1",
// sites:[],instrumentGuardedCalls:true}. To also measure dynamic callback
// targets add instrumentCallbackCalls:true and pass --include-callbacks.
// Pass the output back as callTargetProfiling.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output, mode] = process.argv.slice(2);
  assert(input && output && (!mode || mode === "--include-callbacks"), "expected input output [--include-callbacks]");
  const profile = recordGuardedCalls(
    readFileSync(input),
    externalAcornWorkloads(undefined, "parseSource"),
    undefined,
    mode === "--include-callbacks",
  );
  if (mode === "--include-callbacks") {
    const { guarded, callbacks } = mixedCallCoverage(profile);
    console.log(`Warm profile rows (guarded=${guarded}, callbacks=${callbacks})`);
  } else assert(profile.sites.length, "no guarded method hits");
  writeFileSync(output, JSON.stringify(profile), { flag: "wx" });
}
