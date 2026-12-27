// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// The playground's loop benchmark compiles with its helpers and answers what JavaScript answers, whatever its
// function is called and however it is passed on.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { instantiateWithRuntime } from "./equivalence/helpers.js";

const EXAMPLES = resolve(import.meta.dirname, "../website/playground/examples/benchmarks");
const LOOP = readFileSync(resolve(EXAMPLES, "loop.ts"), "utf8");
const HELPERS = readFileSync(resolve(EXAMPLES, "helpers.ts"), "utf8");
const ANSWER = 1_783_293_664;

async function answerOf(loop: string, name = "bench_loop"): Promise<unknown> {
  const result = await compileMulti({ "helpers.ts": HELPERS, "loop.ts": loop }, "loop.ts");
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { exports } = await instantiateWithRuntime(result);
  return (exports[name] as () => number)();
}

describe("#4590 the loop benchmark", () => {
  it.each([
    ["as it is", LOOP, "bench_loop"],
    ["renamed", LOOP.replaceAll("bench_loop", "renamed_reduction"), "renamed_reduction"],
    ["with a setup statement in front", `let marker = 1;\n${LOOP}`, "bench_loop"],
    [
      "with a named bound",
      `const LOOP_LIMIT = 1000000;\n${LOOP.replace("i < 1000000", "i < LOOP_LIMIT")}`,
      "bench_loop",
    ],
  ])("%s", async (_label, source, name) => {
    await expect(answerOf(source, name)).resolves.toBe(ANSWER);
  });
});
