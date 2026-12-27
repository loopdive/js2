// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// @ts-expect-error — .mjs dogfood lane has no declaration file
import { UPSTREAM_TARGET_ENV } from "../dogfood/upstream-standalone-lane.mjs";
// @ts-expect-error — .mjs dogfood runner has no declaration file
import { compileAndRunUpstreamModule } from "../dogfood/upstream-suite-runner.mjs";

/**
 * Compile and run one generated suite file as the npm suites do: in the worker process, next to a native run in Node. A
 * compile this long inside the test's own process would make Vitest report a lost worker.
 */
export async function runUpstreamLane(source: string) {
  const root = mkdtempSync(join(tmpdir(), "js2-upstream-standalone-"));
  const generatedPath = join(root, "suite.ts");
  const previousNodeOptions = process.env.NODE_OPTIONS;
  const previousTarget = process.env[UPSTREAM_TARGET_ENV];
  process.env.NODE_OPTIONS = [previousNodeOptions, "--import=tsx"].filter(Boolean).join(" ");
  // No opt-in: standalone is the default lane.
  // biome-ignore lint/performance/noDelete: `process.env.X = undefined` stores the string "undefined"
  delete process.env[UPSTREAM_TARGET_ENV];
  try {
    const result = await compileAndRunUpstreamModule({ generatedPath, source, timeoutMs: 400_000 });
    return { result, written: readFileSync(generatedPath, "utf8") };
  } finally {
    // biome-ignore lint/performance/noDelete: `process.env.X = undefined` stores the string "undefined"
    if (previousNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousNodeOptions;
    // biome-ignore lint/performance/noDelete: see above
    if (previousTarget === undefined) delete process.env[UPSTREAM_TARGET_ENV];
    else process.env[UPSTREAM_TARGET_ENV] = previousTarget;
    rmSync(root, { recursive: true, force: true });
  }
}
