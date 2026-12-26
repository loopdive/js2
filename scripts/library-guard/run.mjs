// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9796) What the merge queue's test262 run, which stops at ES2015 and WasmGC, does not see: Temporal and Intl on the
 * library compiled ahead, and linear memory, both run as the full runs of main do. Every file of the two lists has to pass.
 *
 *   compiled-library.txt  Temporal and Intl on WasmGC, on the compiled library
 *   both-memories.txt     WasmGC and linear memory; the latter takes the text of a library
 *
 * Usage: pnpm run check:library, which builds the bundles first.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const STAMP = `${Date.now()}`;

/** Resolves to the exit code. */
function run(command, args, env = {}) {
  return new Promise((done, reject) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } });
    child.on("error", reject).on("close", (code) => done(code ?? 1));
  });
}

const lines = (path) => readFileSync(path, "utf8").split("\n").filter(Boolean);

/** Runs the files of `list` in `lanes`, and returns what is wrong with their rows. */
async function failures(list, lanes, env) {
  const filter = join(import.meta.dirname, `${list}.txt`);
  // The values that decide a verdict are those of `test262-ir-measurement-shard` (test262-sharded.yml).
  const code = await run("scripts/test262-run-shard.sh", ["1", list], {
    RUN_TIMESTAMP: STAMP,
    TEST262_CHUNK_TOTAL: "1",
    TEST262_COMPILER_PATH: "ir",
    TEST262_INCLUDE_PROPOSALS: "1",
    TEST262_IT_TIMEOUT_MS: "300000",
    TEST262_ORACLE_MODE: "honest",
    TEST262_PATH_FILTER_FILE: filter,
    TEST262_RESULT_PREFIX: `library-guard-${list}`,
    TEST262_TARGET: "standalone",
    TEST262_WORKER_MAX_OLD_SPACE_SIZE: "1024",
    VITEST_FORK_MAX_OLD_SPACE_SIZE: "1024",
    JS2WASM_EVAL_ENGINE: "quickjs",
    ...env,
  });
  if (code !== 0) return [`${list}: the run did not finish (exit code ${code})`];
  return lanes.flatMap(({ name, suffix }) => {
    const path = join(ROOT, `benchmarks/results/library-guard-${list}${suffix}-results-${STAMP}.jsonl`);
    const rows = new Map(
      lines(path)
        .map((line) => JSON.parse(line))
        .map((row) => [row.file, row]),
    );
    return lines(filter)
      .filter((file) => rows.get(file)?.status !== "pass")
      .map((file) => `${name}: ${file}: ${rows.get(file)?.error ?? "no result"}`);
  });
}

const WASM_GC = { name: "WasmGC", suffix: "" };
const LINEAR = { name: "linear memory", suffix: "-linear" };

// The library compiles on one core for two minutes, which the files that do not take it use.
const [library, both] = await Promise.all([
  run(process.execPath, [
    "--max-old-space-size=6144",
    "--stack-size=4000",
    "scripts/prewarm-test262-realm-library.mjs",
  ]),
  failures("both-memories", [WASM_GC, LINEAR], { COMPILER_POOL_SIZE: "3", TEST262_BESIDE_LINEAR: "1" }),
]);
const onLibrary =
  library === 0
    ? await failures("compiled-library", [WASM_GC], { COMPILER_POOL_SIZE: "4", TEST262_REALM_LIBRARY: "compiled" })
    : ["The library of Temporal and Intl does not compile"];

const failed = [...both, ...onLibrary];
for (const failure of failed) console.log(`::error::${failure}`);
console.log(failed.length === 0 ? "library guard: every file passes" : `library guard: ${failed.length} failures`);
process.exitCode = failed.length === 0 ? 0 : 1;
