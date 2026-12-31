// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { TruthinessProfile } from "../../src/index.js";
import { externalAcornWorkloads, recordIfEdges } from "./wasmgc-cold-if.js";

/** recordIfEdges returns cold, warm for each input. Exclude initialization and first-use traffic. */
function warm(counts: readonly number[]) {
  let total = 0;
  for (let i = 1; i < counts.length; i += 2) total += counts[i]!;
  assert(Number.isSafeInteger(total));
  return total;
}

export function decodeTruthinessSite(name: string) {
  const hex = /^__truth_pgo_((?:[a-f0-9]{2})+)$/.exec(name)?.[1];
  assert(hex, "expected a truthiness site name");
  const key: unknown = JSON.parse(Buffer.from(hex, "hex").toString("utf8"));
  assert(Array.isArray(key) && key.length === 4);
  const [sourceId, sourceSha256, unitId, value] = key;
  assert(typeof sourceId === "string" && typeof unitId === "string");
  assert(typeof sourceSha256 === "string" && /^[a-f0-9]{64}$/.test(sourceSha256));
  assert(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return { sourceId, sourceSha256, unitId, value };
}

/** Train on the named raw output of truthinessProfiling mode "map".
 * Each wrapper has one chain of mutually exclusive carrier tests. */
export function recordTruthinessProfile(...args: Parameters<typeof recordIfEdges>): TruthinessProfile {
  const sites: TruthinessProfile["sites"][number][] = [];
  for (const { name, edges } of recordIfEdges(...args)) {
    if (!name.startsWith("__truth_pgo_")) continue;
    const site = decodeTruthinessSite(name);
    assert(edges.length >= 3 && edges.length <= 5, "expected raw truthiness probes");
    const samples = warm(edges[0]!.then) + warm(edges[0]!.otherwise);
    assert(Number.isSafeInteger(samples));
    let remaining = samples;
    const hits = edges.map((edge) => {
      const count = warm(edge.then);
      remaining -= count;
      assert.equal(remaining, warm(edge.otherwise), "inconsistent truthiness probes");
      return count;
    });
    if (!samples) continue;
    const [booleanSamples, nullSamples, i31Samples, ordinarySamples = 0, anyValueSamples = 0] = hits;
    sites.push({
      ...site,
      samples,
      booleanSamples: booleanSamples!,
      nullSamples: nullSamples!,
      i31Samples: i31Samples!,
      ordinarySamples,
      ...(edges.length === 5 && { anyValueSamples }),
    });
  }
  assert(sites.length, "no trained truthiness sites, expected a raw map build");
  return { schema: "prepared-truthiness-v1", sites };
}

// Standalone Acorn benchmark. Pass the JSON back as the truthinessProfiling option.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output] = process.argv.slice(2);
  assert(input && output, "expected raw-map.wasm truthiness.json");
  const profile = recordTruthinessProfile(
    readFileSync(input),
    externalAcornWorkloads(undefined, "parseSource"),
    "start",
  );
  writeFileSync(output, JSON.stringify({ mode: "use", profile }), { flag: "wx" });
}
