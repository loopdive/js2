// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9916) PyTorch programs that train. The expected texts are those of PyTorch 2.15 on a CPU. `JS2_CHROMIUM` names a
 * Chromium that runs them on a graphics processor too.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import type { Accelerator } from "../packages/frontend-python/src/staged/support.js";
import { expectClose } from "./helpers/close-numbers.js";
import { runOnWebgpu } from "./helpers/webgpu-page.js";

const { JS2_CHROMIUM } = process.env;
const FIXTURES = new URL("fixtures/python/training/", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, FIXTURES), "utf8");
const compiled = (program: string, accelerator?: Accelerator) =>
  compileEvaluatedPython({ name: "main.py", text: read(`${program}.py`) }, () => undefined, { accelerator });

describe("PyTorch programs that train", { timeout: 120_000 }, () => {
  it.each(["gradients", "spiral", "shapes", "long_list", "careful"])(
    "%s: calculates as PyTorch does",
    async (program) => {
      const { output, error } = await runPython(compiled(program));
      expect(error).toBeUndefined();
      expectClose(output, read(`${program}.txt`));
    },
  );

  it("has the code of a training step only once, though each parameter counts its own steps", () => {
    const sizeFor = (steps: number): number => {
      const text = `import torch
one, two = torch.nn.Parameter(torch.ones(2)), torch.nn.Parameter(torch.ones(2))
optimizer = torch.optim.Adam([one, two])
for step in range(${steps}):
    optimizer.zero_grad()
    (one * two).sum().backward()
    optimizer.step()
print(one.tolist())
`;
      return compileEvaluatedPython({ name: "main.py", text }, () => undefined).length;
    };
    expect(sizeFor(600)).toBeLessThan(sizeFor(5) + 100);
  });

  it("writes numbers in formats as Python does", async () => {
    expect((await runPython(compiled("number_formats"))).output).toBe(read("number_formats.txt"));
  });

  it.skipIf(!JS2_CHROMIUM).each(["gradients", "spiral"])("%s: does so on a graphics processor", async (program) => {
    const { output, error } = await runOnWebgpu(JS2_CHROMIUM!, compiled(program, "webgpu"));
    expect(error).toBeUndefined();
    expectClose(output, read(`${program}.txt`));
  });
});
