// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11113: a package made for Node that requires `node:worker_threads` starts in the speed tests' programs. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { resolvedProgram } from "../scripts/lib/resolved-program.mjs";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

it("has the module with one thread alone", { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "js2-11113-"));
  try {
    const folder = join(root, "node_modules", "threads");
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "index.js"),
      `const { isMainThread, parentPort } = require("node:worker_threads");
      exports.answer = () => (isMainThread && parentPort === null ? 42 : 0);`,
    );
    const entry = join(root, "entry.js");
    writeFileSync(entry, `import threads from "threads"; export const run = () => threads.answer();`);
    const program = await resolvedProgram(root, entry, [{ name: "run", arity: 0 }], {
      privateFs: true,
      platform: "node",
    });
    await yieldToRpc();
    const build = await compilePreparedBenchmark(program, { target: "standalone", unsupportedCode: "throw" });
    if (!build.ok) throw new Error(build.error);
    const { instance } = await WebAssembly.instantiate(build.binary as BufferSource, {});
    expect((instance.exports.run as () => number)()).toBe(42);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
