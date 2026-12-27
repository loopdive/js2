// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9920) A Python program whose host calculates the heavy kernels, on the program's own memory. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython } from "../src/compiler/python-program.js";
import { HOST_KERNELS, PYTORCH } from "../src/shared/contracts/compiled-functions.js";
import { printedText } from "../src/shared/contracts/native-output.js";

const compiled = (text: string) =>
  new WebAssembly.Module(
    compileEvaluatedPython({ name: "main.py", text }, () => undefined, { hostKernels: true }) as BufferSource,
  );
const imported = (module: WebAssembly.Module) => WebAssembly.Module.imports(module).map(({ name }) => name);

describe("kernels of the host", { timeout: 60_000 }, () => {
  it("get the addresses in the program's memory", async () => {
    const module = compiled("import torch\nprint(torch.nn.functional.gelu(torch.tensor([1.0, 2.0, 3.0])).tolist())");
    expect(imported(module)).toEqual(["gelu"]);
    const double = (to: number, x: number, count: number) => {
      const { buffer } = exports.memory as WebAssembly.Memory;
      new Float32Array(buffer, to, count).set(new Float32Array(buffer, x, count).map((value) => 2 * value));
    };
    const { exports } = await WebAssembly.instantiate(module, { [PYTORCH]: { gelu: double } });
    (exports.__module_init as () => void)();
    expect(printedText(exports)).toBe("[2.0, 4.0, 6.0]\n");
  });

  it("are the heavy ones only", () => {
    const module = compiled(`import torch
import torch.nn.functional as F
torch.manual_seed(1)
x = torch.empty(4, 4).normal_()
print(F.layer_norm(F.softmax(F.gelu(F.gelu(x @ x), approximate="tanh"), -1), (4,)).tolist())`);
    expect(new Set(imported(module))).toEqual(HOST_KERNELS);
  });
});
