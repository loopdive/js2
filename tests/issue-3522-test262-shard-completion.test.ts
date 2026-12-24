// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3522 / #4402 — Test262 shard completion must fail closed.
 *
 * Vitest exits 1 both for ordinary conformance failures and when its test-file
 * fork dies. The workflow therefore cannot use the exit code to distinguish a
 * complete failing shard from a partial JSONL left by an OOM. These assertions
 * pin the independent parent heap and the afterAll marker contract on every
 * workflow that can publish or compare Test262 evidence.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
const sharded = readFileSync(resolve(ROOT, ".github/workflows/test262-sharded.yml"), "utf8");
const legacyShards = readFileSync(resolve(ROOT, ".github/workflows/test262-legacy-shards.yml"), "utf8");
const refresh = readFileSync(resolve(ROOT, ".github/workflows/refresh-baseline.yml"), "utf8");
const runner = readFileSync(resolve(ROOT, "tests/test262-shared.ts"), "utf8");
const runShard = readFileSync(resolve(ROOT, "scripts/test262-run-shard.sh"), "utf8");
const RUN_SHARD = "run: scripts/test262-run-shard.sh ${{ matrix.chunk }} ${{ matrix.target.name }}";

function job(workflow: string, name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `job ${name} missing`).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9_-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe("#3522 Test262 shard completion evidence", () => {
  it("gives every shard-producing Vitest parent a 1 GiB heap", () => {
    expect(job(legacyShards, "shard")).toContain('VITEST_FORK_MAX_OLD_SPACE_SIZE: "1024"');
    expect(job(refresh, "test262-shard")).toContain('VITEST_FORK_MAX_OLD_SPACE_SIZE: "1024"');
  });

  it("all active matrices use the dynamic runner's actual index/total contract", () => {
    const dynamic = readFileSync(resolve(ROOT, "tests/test262-chunk-dynamic.test.ts"), "utf8");
    expect(dynamic).toContain("process.env.TEST262_CHUNK_INDEX");
    expect(dynamic).toContain("process.env.TEST262_CHUNK_TOTAL");
    // (#7537) The sharded workflow's total comes from the plan: 16 shards of the
    // completed editions on push, 102 of the full corpus on schedule/dispatch.
    expect(job(sharded, "test262-shard")).toContain(
      "chunks: ${{ needs.compiler-path-measurement-plan.outputs.legacy_chunks }}",
    );
    expect(job(legacyShards, "shard")).toContain("TEST262_CHUNK_TOTAL: ${{ inputs.chunks }}");
    expect(job(refresh, "test262-shard")).toContain('TEST262_CHUNK_TOTAL: "102"');
    expect(runShard).toContain("export TEST262_CHUNK_INDEX=$((chunk - 1))");
    expect(runShard).toContain("run tests/test262-chunk-dynamic.test.ts");
    for (const workflowJob of [job(legacyShards, "shard"), job(refresh, "test262-shard")]) {
      expect(workflowJob).toContain(RUN_SHARD);
      expect(workflowJob).not.toContain("TEST262_TOTAL_CHUNKS");
    }
  });

  it("writes the completion marker only from the shard afterAll hook", () => {
    const afterAllStart = runner.indexOf("  afterAll(() => {");
    expect(afterAllStart).toBeGreaterThan(-1);
    expect(runner.slice(0, afterAllStart)).not.toContain("writeFileSync(shardCompletionPath");
    expect(runner.slice(afterAllStart)).toContain("writeFileSync(shardCompletionPath");
    expect(runner).toContain("getTest262ShardCompletionPath(JSONL_PATH, chunkIndex, totalChunks)");
    expect(runner).toContain('schema: "test262-shard-completion-v2"');
    expect(runner).toContain("registeredTests: registeredPaths.length");
    expect(runner).toContain("recordedRows: canonicalVerdicts");
    expect(runner).toContain("canonicalVerdicts,");
    expect(runner).toContain("allCallbacksSettled");
    expect(runner).toContain('{ flag: "wx" }');
  });

  it("rejects a missing marker before any shard workflow accepts exit code 1", () => {
    expect(runShard).toContain(
      'find benchmarks/results -maxdepth 1 -name "${TEST262_RESULT_PREFIX}-results-${RUN_TIMESTAMP}.shard-*.complete.json"',
    );
    expect(runShard).toContain('if [ -z "$completion_marker" ] || [ ! -s "$completion_marker" ]');
    expect(runShard).toContain("refusing partial JSONL evidence");
    for (const workflowJob of [job(legacyShards, "shard"), job(refresh, "test262-shard")])
      expect(workflowJob).toContain(".shard-*.complete.json");
  });
});
