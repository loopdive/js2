// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3522 / #4402 — Test262 shard completion must fail closed.
 *
 * Vitest exits 1 both for ordinary conformance failures and when its test-file fork dies, so the exit code cannot tell a
 * complete failing shard from a partial JSONL left by an OOM. These assertions pin the parent heap and the afterAll marker.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(fileURLToPath(import.meta.url), "..", "..");
const sharded = readFileSync(resolve(ROOT, ".github/workflows/test262-sharded.yml"), "utf8");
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

const shard = job(sharded, "test262-ir-measurement-shard");

describe("#3522 Test262 shard completion evidence", () => {
  it("#8931 retries only a failed sparse checkout and requires the second attempt to succeed", () => {
    const steps = shard.split("\n      - name: ").slice(1);
    const checkouts = steps.filter((step) => step.includes("uses: actions/checkout@"));
    expect(checkouts).toHaveLength(2);
    expect(steps.slice(0, 2)).toEqual(checkouts);
    expect(checkouts[0]).toContain("id: shard_checkout");
    expect(checkouts[0]).toContain("continue-on-error: true");
    expect(checkouts[0]).toContain("with: &shard-checkout");
    expect(checkouts[1]).toContain("if: steps.shard_checkout.outcome == 'failure'");
    expect(checkouts[1]).toContain("with: *shard-checkout");
    expect(checkouts[1]).not.toContain("continue-on-error");
    expect(steps.filter((step) => step.includes(RUN_SHARD))).toHaveLength(1);
  });

  it("gives the shard's Vitest parent a 1 GiB heap", () => {
    expect(shard).toContain('VITEST_FORK_MAX_OLD_SPACE_SIZE: "1024"');
  });

  it("the matrix uses the dynamic runner's actual index/total contract", () => {
    const dynamic = readFileSync(resolve(ROOT, "tests/test262-chunk-dynamic.test.ts"), "utf8");
    expect(dynamic).toContain("process.env.TEST262_CHUNK_INDEX");
    expect(dynamic).toContain("process.env.TEST262_CHUNK_TOTAL");
    expect(shard).toContain("TEST262_CHUNK_TOTAL: ${{ needs.compiler-path-measurement-plan.outputs.chunks }}");
    expect(runShard).toContain("export TEST262_CHUNK_INDEX=$((chunk - 1))");
    expect(runShard).toContain("run tests/test262-chunk-dynamic.test.ts");
    expect(shard).toContain(RUN_SHARD);
  });

  it("writes the completion marker only from the shard afterAll hook", () => {
    const afterAllStart = runner.indexOf("  afterAll(() => {");
    expect(afterAllStart).toBeGreaterThan(-1);
    expect(runner.slice(0, afterAllStart)).not.toContain("writeFileSync(shardCompletionPath");
    expect(runner.slice(afterAllStart)).toContain("writeFileSync(shardCompletionPath");
    expect(runner).toContain("getTest262ShardCompletionPath(lane.recorder.path, chunkIndex, totalChunks)");
    expect(runner).toContain('schema: "test262-shard-completion-v2"');
    expect(runner).toContain("registeredTests: registeredPaths.length");
    expect(runner).toContain("recordedRows: canonicalVerdicts");
    expect(runner).toContain("canonicalVerdicts,");
    expect(runner).toContain("allCallbacksSettled");
    expect(runner).toContain('{ flag: "wx" }');
  });

  it("rejects a missing marker before the shard workflow accepts exit code 1", () => {
    expect(runShard).toContain(
      'find benchmarks/results -maxdepth 1 -name "$prefix-results-${RUN_TIMESTAMP}.shard-*.complete.json"',
    );
    expect(runShard).toContain('if [ -z "$completion_marker" ] || [ ! -s "$completion_marker" ]');
    expect(runShard).toContain("refusing partial JSONL evidence");
    expect(shard).toContain(".shard-*.complete.json");
  });
});
