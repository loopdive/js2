// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9887) `torch.nn` from PyTorch's own files, and what Python's objects do for them. Expected: PyTorch 2.15, CPython 3.13. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import type { Accelerator } from "../packages/frontend-python/src/staged/support.js";
import { expectClose } from "./helpers/close-numbers.js";

const read = (name: string): string =>
  readFileSync(new URL(`fixtures/python/evaluated/${name}`, import.meta.url), "utf8");
const compiled = (text: string, accelerator?: Accelerator) =>
  compileEvaluatedPython({ name: "main.py", text }, () => undefined, { accelerator });

describe("PyTorch's own files", { timeout: 60_000 }, () => {
  it.each(["objects", "modules"])("print what the original prints: %s", async (name) => {
    const { output, error } = await runPython(compiled(read(`${name}.py`)));
    expect(error).toBeUndefined();
    expectClose(output, read(`${name}.txt`));
  });

  it("move a model to the graphics processor and back", () => {
    const text = `import torch
model = torch.nn.Sequential(torch.nn.Linear(2, 2), torch.nn.ReLU()).to("webgpu")
print(model(torch.ones(1, 2, device="webgpu")).tolist(), model.cpu()[0].weight.device)`;
    expect(() => compiled(text, "webgpu")).not.toThrow();
  });

  it("distinguishes tensor identities when tracking shared parameters", async () => {
    const binary = compiled(`import torch
a = torch.ones(2)
b = a.detach()
print(hash(a) == id(a), hash(b) == id(b), len({a, a, b}))`);
    expect(await runPython(binary)).toMatchObject({ output: "True True 2\n", error: undefined });
  });

  it("dispatches a metaclass call before allocating the module", async () => {
    const text = "class M(type):\n    def __call__(self): pass\nclass A(metaclass=M): pass\nprint(A())";
    expect(await runPython(compiled(text))).toMatchObject({ output: "None\n", error: undefined });
  });

  it.each([
    ["import torch\ntorch.nn.functional.conv1d", "'torch.conv1d' is not supported"],
    ["import torch\nhasattr(torch, 'erfinv')", "'torch.erfinv' is not supported"],
    ["from torch import erfinv", "'torch.erfinv' is not supported"],
    ["import torch\ntorch.nn.ELU()(torch.ones(1))", "'torch._C._nn.elu' is not supported"],
    ["import torch\ntorch.ones(1).half()", "'torch.Tensor.half' is not supported"],
    ["class A: pass\nA().__class__ = A", "a change of __class__ is not supported"],
  ])("refuses what is not there: %j", (text, message) => {
    expect(() => compiled(text)).toThrow(message);
  });
});
