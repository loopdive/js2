// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #9453: a test262 worker goes on after a program that takes built-ins apart, because a program without host
// imports has its own. The rows are the ones that needed a new process while programs ran on the host's (#3426,
// #4758, #4762).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CompilerPool, type TestResult } from "../scripts/compiler-pool.js";
import { assembleOriginalHarness } from "./test262-original-harness.js";
import { parseMeta } from "./test262-runner.js";

const TEST262_ROOT = join(import.meta.dirname, "..", "test262", "test");
let pool: CompilerPool;

beforeAll(async () => {
  pool = new CompilerPool(1, "unified");
  await pool.ready();
}, 30_000);

afterAll(() => pool?.shutdown());

/** The row's variants (sloppy and strict where it has both), one after the other on the one worker. */
async function runVariants(source: string, label: string): Promise<TestResult[]> {
  const meta = parseMeta(source);
  const { primary, strictRerun, async: asyncTest } = assembleOriginalHarness(source, meta);
  const results: TestResult[] = [];
  for (const variant of strictRerun ? [primary, strictRerun] : [primary]) {
    results.push(await pool.runTest(variant.source, { originalHarness: true, asyncTest, label }, 30_000));
  }
  return results;
}

describe("#9453 a worker needs no repair after a program without host imports", () => {
  const destructiveRows = [
    "built-ins/Math/random/length.js",
    "built-ins/AsyncDisposableStack/prototype/defer/prop-desc.js",
    "built-ins/SharedArrayBuffer/prototype/slice/descriptor.js",
    "built-ins/String/prototype/concat/S15.5.4.6_A9.js",
    "language/statements/let/dstr/ary-init-iter-get-err-array-prototype.js",
    "language/expressions/instanceof/prototype-getter-with-object-throws.js",
    "language/statements/for-in/head-lhs-let.js",
  ];

  it.each(destructiveRows)(
    "goes on after %s",
    async (path) => {
      const results = await runVariants(readFileSync(join(TEST262_ROOT, path), "utf8"), path);
      for (const result of results) {
        expect(result, path).toMatchObject({ status: "pass", reachedTest: true });
        expect(result).not.toHaveProperty("recycle");
      }
    },
    70_000,
  );

  it("gives the next program its own built-ins", async () => {
    await runVariants("delete Array.prototype[Symbol.iterator]; delete String.prototype.concat.name;", "destructive");
    const results = await runVariants(
      'assert.sameValue([...[1, 2]].length, 2); assert.sameValue("".concat.name, "concat");',
      "control",
    );
    for (const result of results) expect(result.status, JSON.stringify(result)).toBe("pass");
  }, 70_000);

  it("replaces the worker after a program with host imports", async () => {
    const result = await pool.runTest(
      "declare function host(): void; export function test(): number { host(); return 1; }",
      { label: "host imports" },
      30_000,
    );
    expect(result).toMatchObject({ recycle: true, recycleReason: "the program had host imports" });
  }, 40_000);
});
