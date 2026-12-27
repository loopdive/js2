// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9883) PyTorch programs that move their tensors to a graphics processor. The expected texts are those of PyTorch
 * 2.15 on a CPU. `JS2_CHROMIUM` names a Chromium, whose software driver is enough; without one the programs are only
 * compiled for the graphics processor, and run on the CPU.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import type { Accelerator } from "../src/frontend/python/staged/support.js";
import { WEBGPU_KERNEL_HOST } from "../src/shared/contracts/webgpu-kernels-abi.js";
import { runOnWebgpu } from "./helpers/webgpu-page.js";

const { JS2_CHROMIUM } = process.env;
const FIXTURES = new URL("fixtures/python/", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, FIXTURES), "utf8");
const model = { name: "model.py", text: read("nanogpt/model.py") };

const compiled = (text: string, accelerator?: Accelerator) =>
  compileEvaluatedPython({ name: "main.py", text }, (name) => (name === "model" ? model : undefined), accelerator);

const NUMBER = /(?<![\w.])-?(?:inf|nan|\d+(?:\.\d+)?(?:e[-+]?\d+)?)/g;

/** The numbers are as close as `torch.testing.assert_close` wants single floats, and the rest is the same. */
function expectClose(output: string, expected: string): void {
  const numbers = (text: string) =>
    Array.from(text.matchAll(NUMBER), ([number]) => Number(number.replace("inf", "Infinity")));
  expect(output.replace(NUMBER, "#")).toBe(expected.replace(NUMBER, "#"));
  const wanted = numbers(expected);
  const far = numbers(output).flatMap((number, at) => {
    const right = wanted[at]!;
    return Object.is(number, right) || Math.abs(number - right) <= 1e-5 + 1.3e-6 * Math.abs(right)
      ? []
      : [[number, right]];
  });
  expect(far).toEqual([]);
}

/** Leaves the program a tensor whose values it has not when it is compiled. */
const ON_GPU = `import torch
x = torch.nn.init.uniform_(torch.empty(2, 2)).to("webgpu")
`;

describe("PyTorch on a graphics processor", { timeout: 120_000 }, () => {
  it("calculates on the CPU as PyTorch does", async () => {
    const { output, error } = await runPython(compiled(read("torch-webgpu/operations.py")));
    expect(error).toBeUndefined();
    expectClose(output, read("torch-webgpu/operations.txt"));
  });

  it("finds no accelerator unless it is compiled for one", async () => {
    const text = `import torch
print(torch.accelerator.is_available(), torch.accelerator.current_accelerator(), torch.cuda.is_available())`;
    expect((await runPython(compiled(text))).output).toBe("False None False\n");
    expect((await runPython(compiled(text, "webgpu"))).output).toBe("True webgpu False\n");
  });

  it("needs a host with a graphics processor only for a program that uses it", () => {
    const hosts = (text: string) =>
      new Set(
        WebAssembly.Module.imports(new WebAssembly.Module(compiled(text, "webgpu") as BufferSource)).map(
          (each) => each.module,
        ),
      );
    expect(hosts(read("nanogpt/generate.py"))).toEqual(new Set());
    expect(hosts(read("nanogpt/generate_on_accelerator.py"))).toEqual(new Set([WEBGPU_KERNEL_HOST]));
  });

  it.each([
    [`${ON_GPU}torch.nn.init.normal_(x)`, "line 3, column 1: random numbers are made on the CPU"],
    [`import torch\ntorch.ones(2).to("cuda")`, "line 2, column 1: there is no device 'cuda' here"],
  ])("refuses %j", (text, message) => {
    expect(() => compiled(text, "webgpu")).toThrow(message);
  });

  describe.skipIf(!JS2_CHROMIUM)("in a browser", () => {
    const run = (text: string) => runOnWebgpu(JS2_CHROMIUM!, compiled(text, "webgpu"));

    it("calculates as PyTorch does", async () => {
      const { output, error } = await run(read("torch-webgpu/operations.py"));
      expect(error).toBeUndefined();
      expectClose(output, read("torch-webgpu/operations.txt"));
    });

    it("writes the same text with nanoGPT", async () => {
      expect(await run(read("nanogpt/generate_on_accelerator.py"))).toEqual({ output: read("nanogpt/generate.txt") });
    });

    it("raises for an index outside of the vocabulary when a result is read", async () => {
      const text = `import torch
table = torch.nn.Embedding(3, 2).to("webgpu")
print(table(torch.tensor([1, 3], device="webgpu")).tolist())`;
      expect((await run(text)).error).toBe("IndexError: index out of range in self");
    });

    it("raises for tensors on different devices", async () => {
      const { error } = await run(`${ON_GPU}x + torch.ones(2, 2)`);
      expect(error).toContain("found at least two devices, webgpu:0 and cpu!");
    });
  });
});
