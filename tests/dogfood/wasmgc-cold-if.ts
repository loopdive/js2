// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Train on the two standalone dogfood cases or remap previously recorded edges:
 * node --import tsx tests/dogfood/wasmgc-cold-if.ts training.wasm evaluation.wasm [edges.json]
 * node --import tsx tests/dogfood/wasmgc-cold-if.ts --branch-hints training.wasm evaluation.wasm output.wasm
 * node --import tsx tests/dogfood/wasmgc-cold-if.ts --branch-profile training.wasm profile.json
 * node --import tsx tests/dogfood/wasmgc-cold-if.ts --external-cold-profile raw.wasm profile.json
 * node --import tsx tests/dogfood/wasmgc-cold-if.ts --external-branch-profile optimized.wasm profile.json [--inline-hot] [--typed-branches] [--outline-cold]
 * The external modes accept either the corpus driver or the standalone benchmark
 * compiled with preserveNames. Both get only the pinned external sources.
 * Only the training module can be instantiated. Counts guide layout, never semantics.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as counts from "../../src/emit/branch-counts.js";
import {
  applyWasmBranchProfile,
  inspectWasmCode,
  type WasmBranchProfile,
  withoutBranchHints,
} from "../../src/emit/branch-hints.js";
import * as training from "../../src/emit/branch-training.js";
import { loadRuntimeInput } from "./acorn-runtime-input.mjs";

const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
// The linker renumbers generated helpers. Require a unique normalized name,
// relocation pattern and ordered list of direct callee shapes in BOTH modules.
const baseFamily = (name: string) => name.replace(/^(__[a-zA-Z_]+)_[0-9]+(?=_|$)/, "$1_#");
function inspect(bytes: Uint8Array) {
  const { parts, functions: decoded } = inspectWasmCode(bytes, false);
  const clones = new Set<number>();
  const families = decoded.map(({ name, j }) => {
    const clone = /^__reference_context_([0-9]+)_([0-9]+)$/.exec(name);
    if (!clone) return baseFamily(name);
    clones.add(j);
    // Both indices precede linking. Only trust the original when the clone
    // still occupies its recorded slot and points to an earlier function.
    const index = Number(clone[1]);
    const original = Number(clone[2]) === j && index < j ? decoded[index]?.name : undefined;
    return "__reference_context_#_#" + (original ? ":" + baseFamily(original) : "");
  });
  const functions = decoded.map(({ name, j, body, offsets, refs }) => {
    const called: number[] = [],
      shape: string[] = [],
      ids = new Map<string, number>();
    let at = 0;
    for (const { kind, value, offset, width } of refs) {
      const key = kind + "#" + value;
      if (!ids.has(key)) ids.set(key, ids.size);
      if (kind === "func") called.push(value);
      shape.push(
        Buffer.from(body.subarray(at, offset)).toString("hex"),
        kind + ":" + ids.get(key) + (kind === "func" ? ":" + families[value] : ""),
      );
      at = offset + width;
    }
    shape.push(Buffer.from(body.subarray(at)).toString("hex"));
    return { j, name, body, bodySha256: sha(body), offsets, called, shape: sha(JSON.stringify(shape)) };
  });
  const keys = functions.map(
    (f) => families[f.j] + "|" + sha(JSON.stringify([f.shape, f.called.map((i) => functions[i]!.shape)])),
  );
  const unique = new Map<string, number | undefined>();
  for (const f of functions)
    for (const k of ["name:" + f.name, keys[f.j]!]) unique.set(k, unique.has(k) ? undefined : f.j);
  function lookup(key: string) {
    const i = unique.get(key),
      f = i === undefined ? undefined : functions[i];
    if (!f || unique.get("name:" + f.name) !== i) return undefined;
    // A caller can itself be unique while its normalized variant is not.
    for (const id of f.called)
      if (clones.has(id) && (unique.get(keys[id]!) !== id || unique.get("name:" + functions[id]!.name) !== id))
        return undefined;
    return f;
  }
  return { parts, functions, keys, lookup };
}

type Run = counts.Workload;
type Initialization = counts.Initialization;
/** With the digest of the body, so that recorded counts can be checked later. */
export type EdgeRow = counts.EdgeRow & { readonly bodySha256?: string };

export function recordIfEdges(module: Uint8Array, workloads: readonly Run[], start?: Initialization): EdgeRow[] {
  const code = inspectWasmCode(module, false);
  return counts
    .recordEdges(module, code, workloads, start)
    .map((row) => ({ ...row, bodySha256: sha(code.functions[row.j]!.body) }));
}

export const recordBranchProfile = (
  module: Uint8Array,
  workloads: readonly Run[],
  start?: Initialization,
  outlineCold = false,
  inlineHot = false,
  typedBranches = false,
): WasmBranchProfile =>
  training.recordBranchProfile(module, { workloads, start }, { outlineCold, inlineHot, typedBranches });

export function coldRegionProfile(training: Uint8Array, evaluation: Uint8Array, rows: readonly EdgeRow[]) {
  const from = inspect(training),
    to = inspect(evaluation);
  const seen = new Set<number>();
  const lanes = rows[0]?.edges[0]?.then.length ?? 0;
  assert(lanes >= 4 && lanes % 2 === 0, "expected paired training runs");
  const functions = [];
  for (const row of [...rows].sort((a, b) => a.j - b.j)) {
    const source = from.functions[row.j];
    assert(source && Number.isInteger(row.j) && !seen.has(row.j), "duplicate or invalid source");
    seen.add(row.j);
    assert.equal(row.name, source.name);
    if (row.bodySha256 !== undefined) assert.equal(row.bodySha256, source.bodySha256, "stale training body");
    assert.equal(row.edges.length, source.offsets.length, "if count mismatch");
    const sites = row.edges
      .map(({ then: thenHits, otherwise: elseHits }, ifIndex) => {
        for (const counts of [thenHits, elseHits])
          assert(
            Array.isArray(counts) && counts.length === lanes && counts.every((n) => Number.isSafeInteger(n) && n >= 0),
            "invalid counts",
          );
        return { ifIndex, thenHits, elseHits };
      })
      .filter(
        ({ thenHits: a, elseHits: b }) =>
          (a.every((n) => n === 0) && b.every((n) => n >= 32)) || (b.every((n) => n === 0) && a.every((n) => n >= 32)),
      );
    const key = from.keys[row.j]!,
      target = to.lookup(key);
    if (!sites.length || from.lookup(key) !== source || !target || target.offsets.length !== source.offsets.length)
      continue;
    functions.push({ name: target.name, bodySha256: target.bodySha256, sites });
  }
  return { schema: "wasmgc-cold-if-v1" as const, functions };
}

export function withBranchHints(
  training: Uint8Array,
  evaluation: Uint8Array,
  workloads: readonly Run[],
  initialize?: Initialization,
) {
  const { binary, hints, functions } = applyWasmBranchProfile(
    withoutBranchHints(evaluation),
    recordBranchProfile(training, workloads, initialize),
  );
  return { bytes: Buffer.from(binary), hints, functions };
}

// The pinned files and module body counts are independent of the Acorn
// artifact under training. Never use its own source as a profiling workload.
const externalAcornInputs = [
  ["esbuild/lib/main.js", "0d1241812c443111d39475dfc66836003e9ef8b87e54d990dd67df29d20010e1", 123],
  ["axios/dist/axios.js", "f8128957fe65003ecff648f68c75861e2dd174684ccda980c1909b76de840f13", 1],
] as const;

export function externalAcornSamples(
  readInput: (file: string) => Uint8Array = (file) =>
    readFileSync(new URL("../../node_modules/" + file, import.meta.url)),
) {
  return externalAcornInputs.map(([file, digest, bodyCount]) => {
    const bytes = readInput(file);
    assert.equal(sha(bytes), digest, `training input digest differs for ${file}`);
    const source = Buffer.from(bytes).toString("utf8");
    return { file, source, bodyCount };
  });
}

export function externalAcornWorkloads(
  readInput?: (file: string) => Uint8Array,
  entry: "parseSelf" | "parseSource" = "parseSelf",
): Run[] {
  return externalAcornSamples(readInput).map(({ file, source, bodyCount }) => {
    return (exports) => {
      const parse = exports[entry];
      assert(typeof parse === "function", `missing runtime ${entry} export`);
      loadRuntimeInput(exports, source);
      assert.equal(parse(), bodyCount, `training input body count differs for ${file}`);
    };
  });
}

const initialize = (exports: WebAssembly.Exports) => (exports.__module_init as CallableFunction)();

/** Build a cold profile for the exact raw module, before field ordering.
 * Branch training instead uses the named, optimized module. */
export function recordExternalAcornProfile(
  training: Uint8Array,
  kind: "cold" | "branch",
  outlineCold = false,
  inlineHot = false,
  trainTypes = false,
) {
  // The standalone benchmark starts at instantiation. The corpus driver uses an explicit initializer.
  const standalone = WebAssembly.Module.exports(new WebAssembly.Module(Uint8Array.from(training))).some(
    (entry) => entry.kind === "function" && entry.name === "parseSource",
  );
  const init = standalone ? "start" : initialize;
  const workloads = externalAcornWorkloads(undefined, standalone ? "parseSource" : "parseSelf");
  return kind === "cold"
    ? coldRegionProfile(training, training, recordIfEdges(training, workloads, init))
    : recordBranchProfile(training, workloads, init, outlineCold, inlineHot, trainTypes);
}

function main(args: string[]) {
  const [mode, train, output, ...extra] = args;
  if (mode === "--external-cold-profile" || mode === "--external-branch-profile") {
    const outlineCold = extra.includes("--outline-cold"),
      inlineHot = extra.includes("--inline-hot"),
      trainTypes = extra.includes("--typed-branches");
    assert(
      train &&
        output &&
        (!extra.length ||
          (mode === "--external-branch-profile" &&
            extra.length === Number(outlineCold) + Number(inlineHot) + Number(trainTypes))),
      `expected ${mode} training.wasm profile.json`,
    );
    const profile = recordExternalAcornProfile(
      readFileSync(train),
      mode === "--external-cold-profile" ? "cold" : "branch",
      outlineCold,
      inlineHot,
      trainTypes,
    );
    writeFileSync(output, JSON.stringify(profile), { flag: "wx" });
    return;
  }

  const hints = mode === "--branch-hints";
  const profile = mode === "--branch-profile";
  const [legacyTrain, target, file] = args.slice(hints || profile ? 1 : 0);
  assert(
    legacyTrain && target && (!hints || file),
    "expected training.wasm evaluation.wasm [edges.json] or --branch-hints training.wasm evaluation.wasm output.wasm",
  );
  const bytes = readFileSync(legacyTrain);
  const runs = ["case0", "case1"].map((name) => (e: WebAssembly.Exports) => {
    assert.equal((e.kind as CallableFunction)((e[name] as CallableFunction)()), 6);
  });
  if (profile) {
    assert(!file, "expected --branch-profile training.wasm profile.json");
    writeFileSync(target, JSON.stringify(recordBranchProfile(bytes, runs, initialize)), { flag: "wx" });
  } else if (hints) {
    const result = withBranchHints(bytes, readFileSync(target), runs, initialize);
    writeFileSync(file!, result.bytes, { flag: "wx" });
    console.log(JSON.stringify({ functions: result.functions, hints: result.hints }));
  } else {
    const rows = file ? JSON.parse(readFileSync(file, "utf8")) : recordIfEdges(bytes, runs, initialize);
    console.log(JSON.stringify(coldRegionProfile(bytes, readFileSync(target), rows)));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
