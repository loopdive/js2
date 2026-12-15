// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Run in a fresh Node process with --expose-gc. Give a validated corpus report,
// the pinned acorn.mjs, or --allocation-only and the historical direct Wasm.
// Keep forced collections out of the separate paired timing harness.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getHeapStatistics } from "node:v8";

const sourceHash = "efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const [input, direct] = process.argv.slice(2);
assert.equal(typeof global.gc, "function", "use --expose-gc");
assert.equal(typeof getHeapStatistics().total_allocated_bytes, "number", "use Node with total_allocated_bytes");

async function load() {
  if (input.endsWith(".mjs")) {
    const bytes = readFileSync(input);
    assert.equal(hash(bytes), sourceHash);
    const { parse } = await import(pathToFileURL(resolve(input)));
    const source = bytes.toString("utf8"),
      options = { ecmaVersion: 2025, sourceType: "module" };
    const saved = [];
    return {
      sha256: sourceHash,
      parse: () => parse(source, options).body.length,
      retain: () => saved.push(parse(source, options)) - 1,
    };
  }
  const report = input === "--allocation-only" ? null : JSON.parse(readFileSync(input, "utf8"));
  const bytes = readFileSync(report ? report.binary.path : direct);
  const sha256 = hash(bytes);
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const api = new WebAssembly.Instance(module).exports;
  api.__module_init();
  if (!report) return { sha256, parse: api.parseSelf };
  assert.equal(sha256, report.binary.sha256);
  assert.equal(report.acornSha256, sourceHash);
  assert.equal(report.passed, report.total);
  assert.ok(report.cases.length === report.total && report.cases.every((c) => c.ok));
  assert.ok(report.publicApiCases?.length === 2 && report.publicApiCases.every((c) => c.ok));
  const index = report.cases.findIndex((c) => c.name === "real/acorn.mjs" && c.sourceSha256 === sourceHash);
  assert.ok(index >= 0);
  assert.equal(typeof api["case" + index], "function");
  return { sha256, parse: api.parseSelf, retain: api["case" + index] };
}

function liveBytes() {
  for (let i = 0; i < 4; i++) global.gc();
  return process.memoryUsage().heapUsed;
}

const { parse, retain, sha256 } = await load();
for (let i = 0; i < 18; i++) assert.equal(parse(), 422);
const allocated = [];
for (let window = 0; window < 2; window++) {
  liveBytes();
  const start = getHeapStatistics().total_allocated_bytes;
  for (let i = 0; i < 12; i++) assert.equal(parse(), 422);
  allocated.push((getHeapStatistics().total_allocated_bytes - start) / 12);
}
const live = [];
if (retain) {
  live.push(liveBytes());
  for (let i = 0; i < 6; i++) {
    assert.equal(retain(), i);
    live.push(liveBytes());
  }
}
console.log(
  JSON.stringify({
    node: process.version,
    v8: process.versions.v8,
    sha256,
    allocatedBytesPerParse: allocated,
    liveHeapBytes: live,
    retainedBytesPerAST: retain ? (live.at(-1) - live[0]) / 6 : null,
  }),
);
