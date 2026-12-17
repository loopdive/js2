// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6851 — jsdom and webpack kept showing the opaque pre-#6661 "package entry
// did not produce a runnable Wasm module" on every npm-compat lane. #6661 had
// fixed the text, but neither package was ever re-measured: their JS-host
// package-entry gate times out, and the native-first JS-host lane then
// compiled the same graph IN the generator process — unbudgeted, sharing its
// ~4 GB heap — which ran out of memory ("FATAL ERROR: Ineffective
// mark-compacts near heap limit", exit 134). The measure job died without a
// partial report, so the refresh carried their 2026-09-08 rows forward as
// stale. The fix routes the native-first lane through the same bounded child
// the standalone lanes use when the host gate blocked, and names a child's
// heap exhaustion instead of quoting a native stack frame.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { childLaneFailureDiagnostic } from "../scripts/lib/npm-compat-perf.mjs";
import { laneBudgetOverrun } from "../scripts/lib/npm-compat-opt-budget.mjs";

// (#8054) The JS-host lane ended; the bounded child serves the two standalone lanes.
// A real V8 heap exhaustion, the way a lane child dies on a graph too big for it.
function oomChild() {
  const child = spawnSync(
    process.execPath,
    ["--max-old-space-size=16", "-e", "const keep = []; for (;;) keep.push(new Array(1e5).fill(keep.length));"],
    { encoding: "utf-8", env: { ...process.env, NODE_OPTIONS: "" } },
  );
  return { status: child.status, signal: child.signal, output: `${child.stderr ?? ""}${child.stdout ?? ""}` };
}

// The pre-#6851 diagnostic, verbatim in shape: the child's last output line.
function legacyChildDiagnostic(lane: string, child: { status: number | null; signal: string | null; output: string }) {
  const tail = child.output.trim().split("\n").filter(Boolean).at(-1);
  return `${lane} lane child exited ${child.status ?? child.signal ?? "abnormally"}: ${tail ?? "no output"}`;
}

describe("#6851 a bounded lane child names its budget overrun and heap exhaustion", () => {
  it("names a child's heap exhaustion; the legacy tail quoted a native stack frame", () => {
    const child = oomChild();
    expect(child.output).toMatch(/heap out of memory|Reached heap limit/);
    // Anti-vacuity: the pre-fix text for a real OOM names nothing actionable.
    const legacy = legacyChildDiagnostic("standalone-dynamic", child);
    expect(legacy).not.toMatch(/heap/i);

    const diagnostic = childLaneFailureDiagnostic("standalone-dynamic", child);
    expect(diagnostic).toMatch(
      /^standalone-dynamic lane ran out of JS heap compiling the package graph \(V8: JavaScript heap out of memory; child exit /,
    );
  });

  it("keeps the plain-exit text; an overrun names its codegen phase", () => {
    expect(childLaneFailureDiagnostic("standalone-static", { status: 1, output: "boom\nError: real reason\n" })).toBe(
      "standalone-static lane child exited 1: Error: real reason",
    );
    expect(laneBudgetOverrun("standalone-static", 120_000, { phase: "codegen", atMs: 4100 }).diagnostic).toBe(
      "standalone-static lane exceeded the 120000ms harness budget during codegen (started at 4100 ms) (compile-budget)",
    );
  });

  it("the generator marks codegen before the Prepared compile of every lane", () => {
    const source = readFileSync(join(__dirname, "..", "scripts", "generate-npm-compat-report.mjs"), "utf-8");
    const body = source.slice(source.indexOf("async function buildPreparedLaneBinary("));
    const buildFn = body.slice(0, body.indexOf("\n}\n"));
    expect(buildFn).toMatch(/\n {2}markLanePhase\("codegen"\);/);
    expect(buildFn.indexOf('markLanePhase("codegen")')).toBeLessThan(buildFn.indexOf("compilePreparedBenchmark("));
  });
});
