// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Convert the call graph from optimized Mach-O objects, before linking.
// node scripts/native-call-weights.mjs /path/to/llvm-readobj program*.o > edges.json
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const [reader, ...files] = process.argv.slice(2);
assert(reader && files.length, "expected llvm-readobj and at least one optimized Mach-O object");
const seen = new Set();
const edges = [];
for (const path of files) {
  const digest = createHash("sha256").update(readFileSync(path)).digest("hex");
  assert(!seen.has(digest), "duplicate object " + path);
  seen.add(digest);
  const text = execFileSync(reader, ["--cg-profile", path], { maxBuffer: 128 * 1024 * 1024, encoding: "utf8" });
  assert.match(text, /Format: Mach-O/);
  const entries = [...text.matchAll(/From: _(\S+) \(\d+\)\s+To: _(\S+) \(\d+\)\s+Weight: (\d+)/g)];
  assert.equal(entries.length, text.split("CGProfileEntry {").length - 1, "unsupported record format");
  for (const [, caller, callee, n] of entries) {
    const weight = Number(n);
    assert(Number.isSafeInteger(weight) && weight >= 0);
    if (weight) edges.push({ caller, callee, weight });
  }
  console.error(JSON.stringify({ path, digest, records: entries.length }));
}
assert(edges.length, "no nonzero LLVM call weights");
console.log(JSON.stringify(edges));
