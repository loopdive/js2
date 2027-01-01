// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10958) The speed guard and the compile time report can build the compiler of the base commit.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import { bundleCompilers } from "../benchmarks/speed-guard/compilers.mjs";

it("#10958 the base commit is unpacked with every folder that the compiler imports from", async () => {
  // Inside a git hook these name the repository of the hook.
  for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
  const out = join(import.meta.dirname, "../.tmp/issue-10958");
  const { base, head } = await bundleCompilers("HEAD", out);
  expect(existsSync(base)).toBe(true);
  expect(existsSync(head)).toBe(true);
}, 60_000);
