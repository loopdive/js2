// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serialize } from "node:v8";

export function fingerprint(data) {
  return { bytes: data.length, sha256: hash("sha256", data) };
}

// Hash the same wire format as compileInOwnProcess, including resolutions,
// guest files and field-order options. No program text goes into the manifest.
export function workerInput(program, options) {
  return fingerprint(serialize({ program, options }));
}

export function checkpointInputs({ identity, training }, program, options, expected, tool) {
  return {
    schema: 1,
    identity,
    training: training ?? null,
    worker: workerInput(program, options),
    answer: fingerprint(Buffer.from(expected, "utf16le")),
    tool,
  };
}

function manifest(inputs, binary, metrics) {
  const { graphMs, compilerProcessMs, compileMs, abortSites } = metrics;
  for (const ms of [graphMs, compilerProcessMs, compileMs]) assert(Number.isFinite(ms) && ms >= 0);
  assert(Number.isSafeInteger(abortSites) && abortSites >= 0);
  const record = {
    inputs,
    module: fingerprint(binary),
    metrics: { graphMs, compilerProcessMs, compileMs, abortSites },
  };
  return { ...record, sha256: hash("sha256", JSON.stringify(record)) };
}

export function saveCheckpoint(dir, inputs, binary, metrics) {
  const record = manifest(inputs, binary, metrics);
  writeFileSync(join(dir, "checkpoint.json"), JSON.stringify(record, null, 2), { flag: "wx" });
  return record.module;
}

export function readCheckpoint(dir, inputs) {
  assert(!existsSync(join(dir, "build.json")), "already built, use compare");
  const saved = JSON.parse(readFileSync(join(dir, "checkpoint.json")));
  assert.deepEqual(saved.inputs, inputs, "checkpoint inputs changed");
  const binary = readFileSync(join(dir, "raw.wasm"));
  assert.deepEqual(saved, manifest(inputs, binary, saved.metrics), "checkpoint module or metrics changed");
  return { binary, ...saved.metrics };
}
