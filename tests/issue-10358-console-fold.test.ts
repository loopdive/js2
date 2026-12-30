// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";

it.each(["linear", "standalone"] as const)(
  "folds already evaluated numbers for console on %s",
  async (target) => {
    const result = await compile(
      "function add(a,b) { return a+b; } console.log(add(3,4)); console.log(-0); console.log(1.25);",
      {
        target,
        ir: true,
        fileName: "calendar.ts",
        platform: "web",
        deferTopLevelInit: true,
        emitWat: true,
        preserveNames: true,
      },
    );
    expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
    const printed: string[] = [];
    await instantiateStandalone(result, { onStdout: (line) => printed.push(line) });
    expect(printed).toEqual(["7", "-0", "1.25"]);
    expect(result.wat).not.toContain("__num_ryu");
  },
  120_000,
);
