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
import {
  hottestOutlinedCalls,
  inlineHotCalls,
  isProfiledCall,
  MAX_HOT_BODY_BYTES,
  MAX_OUTLINED_BODY_BYTES,
  type HotCall,
  type InlineProbe,
  type HotPath,
} from "../../src/emit/hot-calls.js";
import { specializeTypedBranches, typedBranchSites, type TypedBranch } from "../../src/emit/typed-branches.js";
import { Reader } from "../../src/wasm/code-immediates.js";
import {
  applyWasmBranchProfile,
  inspectWasmCode,
  outlineProfiledArms,
  type WasmBranchProfile,
  withoutBranchHints,
} from "../../src/emit/branch-hints.js";
import { loadRuntimeInput } from "./acorn-runtime-input.mjs";

const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const cat = (...buffers: Uint8Array[]) => Buffer.concat(buffers);
function leb(value: number, signed = false) {
  const out = [];
  for (; value >= (signed ? 64 : 128); value >>>= 7) out.push(128 | (value & 127));
  return Buffer.from([...out, value]);
}
const blob = (b: Uint8Array) => cat(leb(b.length), b);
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

type Edge = { then: number[]; otherwise: number[] };
export type EdgeRow = {
  j: number;
  name: string;
  bodySha256?: string;
  edges: Edge[];
};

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

// The original condition is on the stack. A value-producing if increments
// exactly one private i64 counter and passes the same truth value to the real if.
function probe(index: number, calls: boolean, memory: number) {
  // memarg bit 6 inserts a memory index before the offset. Keep the compact
  // encoding for modules whose only memory is the counter array.
  const immediate = memory ? cat(Buffer.of(0x43), leb(memory), Buffer.of(0)) : Buffer.of(3, 0);
  function increment(bit: number) {
    const p = cat(Buffer.of(0x41), leb((index * 2 + bit) * 8, true));
    return cat(p, p, Buffer.of(0x29), immediate, Buffer.of(0x42, 1, 0x7c, 0x37), immediate);
  }
  if (calls) return increment(1);
  return cat(Buffer.of(4, 0x7f), increment(1), Buffer.of(0x41, 1, 5), increment(0), Buffer.of(0x41, 0, 11));
}

type Run = (exports: WebAssembly.Exports) => void;
type Initialization = Run | "start";
const counters = "__training_if_counts";

function collectLanes(mod: WebAssembly.Module, workloads: readonly Run[], count: number, initialize?: Run) {
  const lanes: BigUint64Array[] = [];
  for (const run of workloads) {
    const e = new WebAssembly.Instance(mod).exports;
    initialize?.(e);
    const values = new BigUint64Array((e[counters] as WebAssembly.Memory).buffer, 0, count * 2);
    for (let pass = 0; pass < 2; pass++) {
      // First lane includes initialization. Only the second starts warm.
      if (pass) values.fill(0n);
      run(e);
      lanes.push(values.slice());
    }
  }
  return lanes;
}

export function recordIfEdges(training: Uint8Array, workloads: readonly Run[], initialize?: Initialization): EdgeRow[] {
  return recordEdges(training, inspectWasmCode(training, false), workloads, initialize);
}
function recordEdges(
  training: Uint8Array,
  { parts: original, functions }: ReturnType<typeof inspectWasmCode>,
  workloads: readonly Run[],
  initialize?: Initialization,
  instrument: (i: number, memory: number) => Uint8Array = (i, memory) => probe(i, false, memory),
): EdgeRow[] {
  const parts = original.map((part) => ({ ...part }));
  assert(workloads.length >= 2);
  // Only a caller that explicitly requested automatic initialization can run a start.
  assert.equal(
    parts.some((p) => p.id === 8),
    initialize === "start",
    "unexpected training initialization mode",
  );
  // inspectWasmCode rejects imports. Appending a definition keeps every
  // existing load, store, memory.grow and data segment on its original heap.
  const existing = parts.find((p) => p.id === 5);
  const defs = existing && new Reader(existing.payload);
  const memory = defs?.u32() ?? 0;
  let count = 0;
  const bodies = functions.map(({ body, offsets }) => {
    let pos = 0;
    const chunks: Uint8Array[] = [];
    for (const offset of offsets) {
      chunks.push(body.subarray(pos, offset), instrument(count++, memory));
      pos = offset;
    }
    return blob(cat(...chunks, body.subarray(pos)));
  });
  const first = parts.findIndex((p) => [13, 6, 7, 9, 10, 12].includes(p.id));
  const region = cat(Buffer.of(0), leb(Math.ceil((count * 16) / 65536)));
  if (existing && defs) existing.payload = cat(leb(memory + 1), defs.bytes.subarray(defs.pos), region);
  else parts.splice(first, 0, { offset: 0, id: 5, payload: cat(leb(1), region) });
  const section = parts.find((p) => p.id === 7)!;
  const exports = new Reader(section.payload);
  section.payload = cat(
    leb(exports.u32() + 1),
    exports.bytes.subarray(exports.pos),
    blob(Buffer.from(counters)),
    Buffer.of(2),
    leb(memory),
  );
  parts.find((p) => p.id === 10)!.payload = cat(leb(bodies.length), ...bodies);
  const mod = new WebAssembly.Module(
    cat(training.subarray(0, 8), ...parts.map((p) => cat(Buffer.of(p.id), blob(p.payload)))),
  );
  const lanes = collectLanes(mod, workloads, count, initialize === "start" ? undefined : initialize);
  let at = 0;
  return functions
    .filter((f) => f.offsets.length)
    .map(({ j, name, body, offsets }) => ({
      j,
      name,
      bodySha256: sha(body),
      edges: offsets.map(() => {
        const i = at++ * 2;
        return { then: lanes.map((l) => Number(l[i + 1])), otherwise: lanes.map((l) => Number(l[i])) };
      }),
    }));
}

// A call profile guides copying only. Recompute branch directions and
// cold masks on the expanded training module so inserted arms stay aligned.
function worthCopying(edge: Edge, bytes: number, outlined = false) {
  const hits = Math.min(edge.then[1]!, edge.then[3]!);
  return hits >= (outlined ? 4096 : 40) && hits >= bytes * (outlined ? 2 : 0.65) ? hits : 0;
}

function trainCalls(training: Uint8Array, workloads: readonly Run[], initialize?: Initialization, outlined = false) {
  const code = inspectWasmCode(training, false);
  for (const f of code.functions) {
    f.offsets = f.refs
      .filter((r) => r.kind === "func" && isProfiledCall(f.body[r.offset - 1], outlined))
      .map((r) => r.offset - 1);
  }
  const sites: { edge: HotCall; hits: number }[] = [];
  const maxBytes = outlined ? MAX_OUTLINED_BODY_BYTES : MAX_HOT_BODY_BYTES;
  for (const { j, edges } of recordEdges(training, code, workloads, initialize, (i, memory) =>
    probe(i, true, memory),
  )) {
    const caller = code.functions[j]!;
    const reader = new Reader(caller.body);
    for (const [i, edge] of edges.entries()) {
      const off = caller.offsets[i]!;
      reader.pos = off + 1;
      const target = reader.u32(),
        size = code.functions[target]!.body.length;
      const hits = worthCopying(edge, size, outlined);
      if (j === target || size > maxBytes || !hits) continue;
      sites.push({ edge: [j, off, target], hits });
    }
  }
  return outlined ? hottestOutlinedCalls(code, sites) : sites.map((site) => site.edge);
}

// Measure each copied descendant at the entry of its own typed block.
// Record the route in the original binary, since removing one copy shifts
// the later offsets in the expanded training binary.
function trainPaths(training: Uint8Array, sites: HotCall[], workloads: readonly Run[], initialize?: Initialization) {
  const code = inspectWasmCode(training);
  const collect = new Map<number, InlineProbe[]>();
  const trial = inlineHotCalls(training, code, sites, { collect });
  if (!collect.size) return { binary: trial, hotPaths: [] };
  const sample = inspectWasmCode(trial, false);
  for (const f of sample.functions) f.offsets = collect.get(f.j)?.map((p) => p.offset) ?? [];
  const hotPaths: HotPath[] = [];
  for (const { j, edges } of recordEdges(trial, sample, workloads, initialize, (i, memory) => probe(i, true, memory))) {
    for (const [k, edge] of edges.entries()) {
      const { path } = collect.get(j)![k]!;
      if (worthCopying(edge, code.functions[path.at(-1)!]!.body.length)) hotPaths.push(path);
    }
  }
  return { binary: inlineHotCalls(training, code, sites, { hotPaths }), hotPaths };
}

// Four independent lanes must agree. Hints influence layout only, even when
// the opposite arm was never observed in training.
function direction(edge: Edge) {
  const agrees = (hits: number[]) =>
    hits.every((n, i) => {
      const total = edge.then[i]! + edge.otherwise[i]!;
      return Number.isSafeInteger(total) && total >= 32 && total - n <= Math.floor(total / 20);
    });
  return agrees(edge.then) ? 1 : agrees(edge.otherwise) ? 0 : undefined;
}

// Re-read the same local above the original operand. Training leaves it
// intact for the real test, including the output of a preceding local.tee.
function trainBranches(training: Uint8Array, workloads: readonly Run[], initialize?: Initialization) {
  const code = inspectWasmCode(training, false);
  const candidates: { hint: TypedBranch; local: number }[] = [];
  for (const f of code.functions) f.offsets = [];
  for (const { j, off, base, leaves, local } of typedBranchSites(code)) {
    const { offsets } = code.functions[j]!;
    if (offsets.length + leaves.length > 8192 || candidates.length + leaves.length > 200000) continue;
    for (const leaf of leaves) {
      offsets.push(off);
      candidates.push({ hint: [j, off, base, leaf], local });
    }
  }
  if (!candidates.length) return [];
  const rows = recordEdges(training, code, workloads, initialize, (i, memory) => {
    const { hint, local } = candidates[i]!;
    return cat(
      Buffer.of(0x20),
      leb(local),
      Buffer.of(0xfb, 20),
      leb(hint[3], true),
      probe(i, false, memory),
      Buffer.of(0x1a),
    );
  });
  const result: TypedBranch[] = [];
  let i = 0;
  for (const { edges } of rows)
    for (const { then, otherwise } of edges) {
      const { hint } = candidates[i++]!;
      if ([1, 3].every((k) => then[k]! >= 50 && then[k]! >= 0.98 * (then[k]! + otherwise[k]!))) result.push(hint);
    }
  return result;
}

export function recordBranchProfile(
  training: Uint8Array,
  workloads: readonly Run[],
  initialize?: Initialization,
  outlineCold = false,
  inlineHot = false,
  trainTypes = false,
): WasmBranchProfile {
  assert.equal(workloads.length, 2, "expected two training cases");
  // An optimized module carries static hints. Training counts the directions itself.
  training = withoutBranchHints(training);
  const hotCalls = inlineHot ? trainCalls(training, workloads, initialize) : undefined;
  const copies = hotCalls?.length ? trainPaths(training, hotCalls, workloads, initialize) : undefined;
  if (copies) training = copies.binary;
  const typedBranches = trainTypes ? trainBranches(training, workloads, initialize) : undefined;
  if (typedBranches?.length) training = specializeTypedBranches(training, inspectWasmCode(training), typedBranches);
  const source = inspectWasmCode(training);
  const rows = new Map(recordEdges(training, source, workloads, initialize).map((row) => [row.j, row.edges]));
  const functions = new Map<string, WasmBranchProfile["functions"][number]>();
  for (const { j, name, opcodes, body, offsets } of source.functions) {
    if (!name) continue;
    const key = JSON.stringify([name, opcodes]);
    const edges = rows.get(j) ?? [];
    // Keep an ambiguous training identity as a veto, including for partial matches.
    const directions = functions.has(key) ? edges.map(() => null) : edges.map((edge) => direction(edge) ?? null);
    const sample = { name, opcodes, directions };
    if (outlineCold && !functions.has(key) && edges.some((e) => e.then.every((n, i) => n + e.otherwise[i]! >= 32))) {
      // Only move whole arms unseen in every lane, including initialization.
      const coldArms = edges.map(({ then, otherwise }, i) =>
        body[offsets[i]!] === 4 ? Number(then.every((n) => !n)) + 2 * Number(otherwise.every((n) => !n)) : 0,
      );
      functions.set(key, { ...sample, coldArms });
    } else functions.set(key, sample);
  }
  const split = inlineHot && outlineCold && outlineProfiledArms(training, source, functions);
  const outlinedCalls = split && trainCalls(split.binary, workloads, initialize, true);
  return {
    schema: "wasmgc-branch-hints-v1",
    ...(outlinedCalls && outlinedCalls.length && { outlinedCalls }),
    functions: [...functions.values()],
    ...(hotCalls?.length && { hotCalls }),
    ...(copies?.hotPaths && { hotPaths: copies.hotPaths }),
    ...(typedBranches?.length && { typedBranches }),
  };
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
