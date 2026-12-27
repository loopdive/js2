// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { instantiateWithRuntime } from "./equivalence/helpers.js";

const ENTRY = resolve(import.meta.dirname, "../website/playground/examples/benchmarks/array.ts");

describe("#3518 the playground's array benchmark", () => {
  it("answers the sum of its 10,000 elements", async () => {
    const result = await compileProject(ENTRY, { target: "standalone" });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const { exports } = await instantiateWithRuntime(result);
    expect((exports.bench_array as () => number)()).toBe(49_995_000);
  });
});
