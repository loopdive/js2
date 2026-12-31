// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Run a verified CPython Lib/test in the project's embedded C runtime. See tests/dogfood/cpython/README.md. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { PROGRAM_SUFFIX } from "../src/native/clang.ts";
import { buildNative } from "../tests/dogfood/cpython/native.mjs";
import { measure, selection, summary } from "../tests/dogfood/cpython/report.mjs";
import { readLibrary, snapshot, VERSION } from "../tests/dogfood/cpython/snapshot.mjs";
import { nativeRunner, wasmRunner } from "../tests/dogfood/cpython/targets.mjs";

const {
  values,
  positionals: [root, ...requested],
} = parseArgs({
  allowPositionals: true,
  options: {
    interpreter: { type: "string" },
    target: { type: "string", default: "both" },
    "timeout-ms": { type: "string", default: "60000" },
    "test-modules": { type: "string" },
    "hashlib-data": { type: "string" },
    all: { type: "boolean" },
  },
});
const timeout = Number(values["timeout-ms"]);
if (
  !root ||
  values.interpreter === "" ||
  values["test-modules"] === "" ||
  values["hashlib-data"] === "" ||
  !["native", "wasm", "both"].includes(values.target) ||
  Boolean(values.all) === Boolean(requested.length) ||
  !Number.isSafeInteger(timeout) ||
  timeout <= 0 ||
  timeout > 2147483647
)
  throw new Error(
    "Usage: node --import tsx scripts/check-cpython.mjs <Lib> [--test-modules DIR | --interpreter DIR] [--hashlib-data DIR] " +
      "[--target wasm|native|both] [--timeout-ms N] (--all | test.test_bool ...)",
  );
const program = await snapshot(readLibrary(root, values["hashlib-data"]), values["test-modules"], values.interpreter);
const folder = mkdtempSync(join(tmpdir(), "js2-cpython-"));
try {
  for (const target of values.target === "both" ? ["wasm", "native"] : [values.target]) {
    const file = join(folder, "cpython" + PROGRAM_SUFFIX);
    if (target === "native") buildNative(program, file);
    const run = target === "wasm" ? wasmRunner(program, timeout) : nativeRunner(file, timeout);
    const selected = selection(await run(""), requested);
    const rows = [];
    for (const name of selected.names) {
      const row = await measure(run, name);
      rows.push(row);
      console.error(target, name, row.status);
    }
    const result = summary(selected, rows);
    const { testModules, prelinked, tzdataVersion } = program;
    console.log(
      JSON.stringify({
        version: VERSION,
        engine: "embedded-cpython",
        target,
        testModules,
        tzdataVersion,
        hashlibData: values["hashlib-data"] !== undefined,
        prelinked,
        timeout,
        ...result,
        rows,
      }),
    );
    if (!result.selectedPassed) process.exitCode = 1;
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
