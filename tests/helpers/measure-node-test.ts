// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Measures the tests its parent names, one after the other: a program with Node's `process` needs more memory than a worker of vitest has. */
import { loadToolchain } from "../../scripts/ir-census/prepared-toolchain.mts";
import { measureFile } from "../../scripts/node-tests/measure.mts";
import { REPO_ROOT } from "./repo-paths.js";

const tools = await loadToolchain(REPO_ROOT);
process.on("message", async ({ root, name }: { root: string; name: string }) => {
  const phases: string[] = [];
  const row = await measureFile(tools, root, name, (phase) => phases.push(phase));
  process.send!({ row, phases });
});
process.send!("ready");
