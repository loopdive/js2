// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bundleTest262Worker } from "../scripts/lib/test262-worker-bundle.mjs";

it("#9559 the test262 worker of the package holds no copy of the compiler", async () => {
  const directory = mkdtempSync(join(tmpdir(), "test262-worker-"));
  try {
    const worker = join(directory, "worker.js");
    await bundleTest262Worker(worker);
    expect(statSync(worker).size).toBeLessThan(2_000_000);
  } finally {
    rmSync(directory, { recursive: true });
  }
});
