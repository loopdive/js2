// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10961) The speed guard and the compile time report build the compiler of the base commit from a copy of its
// sources. The copy holds every folder that the compiler imports from: `src/` alone stopped the bundle of every base
// after the first package left `src/` (#10820), and the merge queue parked each PR behind that one.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { bundleCompilers } from "../benchmarks/speed-guard/compilers.mjs";

it("#10961 the compiler of a base commit is bundled from all of its sources, also its packages", async () => {
  // Below the repository, as the guard's own folder is: the bundle finds the dependencies there.
  const out = join(import.meta.dirname, "..", ".tmp", `issue-10961-${process.pid}`);
  try {
    const { base, head } = await bundleCompilers("HEAD", out);
    expect([existsSync(base), existsSync(head)]).toEqual([true, true]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 120_000);
