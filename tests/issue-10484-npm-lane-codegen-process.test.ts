// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10484: a bounded npm-compat lane compiles in a process of its own. For TypeScript, the compiler's 12 GB and what
// follows the compile did not fit on a CI runner together.
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { compileInOwnProcess } from "../scripts/lib/npm-compat-codegen.mjs";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

const PROGRAM = typedEntryProgram("export function triple(n) { return n * 3; }", [{ name: "triple", arity: 1 }]);
const LIMITS = { lane: "standalone-dynamic", timeoutMs: 120_000, nodeArgs: ["--import", "tsx"] };

const leftovers = () => readdirSync(tmpdir()).filter((name) => name.startsWith("js2-npm-codegen-"));

describe("#10484 the codegen of a bounded npm-compat lane", () => {
  it("answers the build of its own process, and leaves no files", { timeout: 150_000 }, async () => {
    const before = leftovers();
    const build = await compileInOwnProcess(PROGRAM, { target: "standalone", unsupportedCode: "throw" }, LIMITS);
    expect(build).toMatchObject({ ok: true, target: "standalone", abortSites: [] });
    const { instance } = await WebAssembly.instantiate(build.binary, {});
    expect((instance.exports.triple as (n: number) => number)(14)).toBe(42);
    expect(leftovers()).toEqual(before);
  });

  it("hands on what the compiler says of a program that it refuses", { timeout: 150_000 }, async () => {
    const broken = { ...PROGRAM, entry: "missing.ts" };
    const options = { target: "standalone" } as const;
    const { compileMs: _, ...refusal } = await compilePreparedBenchmark(broken, options);
    expect(refusal).toMatchObject({ ok: false });
    expect(await compileInOwnProcess(broken, options, LIMITS)).toMatchObject(refusal);
  });

  it("names the time limit that ended it", async () => {
    const build = await compileInOwnProcess(PROGRAM, { target: "standalone" }, { ...LIMITS, timeoutMs: 1 });
    expect(build).toEqual({
      ok: false,
      stage: "threw",
      error: "standalone-dynamic codegen did not end within the 1 ms that the lane had left (compile-budget)",
    });
  });

  it.runIf(process.platform === "linux")(
    "ends before the machine runs out of memory, and says so",
    { timeout: 60_000 },
    async () => {
      const limits = { ...LIMITS, minFreeBytes: 2 ** 60 };
      const build = await compileInOwnProcess(PROGRAM, { target: "standalone" }, limits);
      expect(build).toMatchObject({ ok: false, stage: "threw" });
      expect(build.error).toMatch(/^standalone-dynamic codegen was ended because it left the machine less than /);
    },
  );

  it("names the heap that ran out", { timeout: 60_000 }, async () => {
    const nodeArgs = ["--max-old-space-size=20", ...LIMITS.nodeArgs];
    const build = await compileInOwnProcess(PROGRAM, { target: "standalone" }, { ...LIMITS, nodeArgs });
    expect(build).toMatchObject({ ok: false, stage: "threw" });
    expect(build.error).toMatch(/^standalone-dynamic lane ran out of JS heap/);
  });
});
