// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Run against the --threads build without adding any cases to CPython's test inventory.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROGRAM_SUFFIX } from "../../../src/native/clang.ts";
import { buildNative } from "./native.mjs";
import { programSnapshot, testRuntime } from "./snapshot.mjs";
import { nativeRunner, wasmRunner } from "./targets.mjs";

const [, , directory, target = "both"] = process.argv;
if (!directory || !["both", "native", "wasm"].includes(target))
  throw new Error("Usage: node --import tsx tests/dogfood/cpython/streams.mjs <threaded> [both|native|wasm]");

const guest = testRuntime(undefined, directory);
const program = await programSnapshot(guest, new Map(), new URL("./streams.py", import.meta.url));
const timeout = 30000;

function check(platform, text) {
  assert.equal(text.trim(), "11");
  console.log(platform, "passed", text.trim(), "guest stream tests");
}

if (target !== "native") check("wasm", await wasmRunner(program, timeout)(""));
if (target !== "wasm") {
  const folder = mkdtempSync(join(tmpdir(), "js2-streams-"));
  try {
    const file = join(folder, "cpython" + PROGRAM_SUFFIX);
    buildNative(program, file);
    check("native", nativeRunner(file, timeout)(""));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
