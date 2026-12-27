// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9905) PyTorch's and XNNPACK's kernels, compiled by clang, inside a program's own module. */
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import { createEmptyModule } from "../src/ir/types.js";
import { PYTORCH_KERNELS } from "../src/frontend/python/staged/torch/generated/pytorch-kernels.js";
import { joinFunctions, placeFunctions } from "../src/link/compiled-functions.js";
import { defineFunction, openModule } from "../src/runtime/platform/host-functions.js";

const compiled = (text: string) => compileEvaluatedPython({ name: "main.py", text }, () => undefined);
const place = (...called: string[]) => placeFunctions(PYTORCH_KERNELS, called, () => 1024);

describe("PyTorch's kernels", { timeout: 60_000 }, () => {
  // Five rows and eight columns are one step of the kernel; the numbers are whole, so that every order of sums is exact.
  it.each([1, 3, 4, 5, 6, 11])("multiply %i rows with any number of columns", async (rows) => {
    const inner = 3;
    const widths = [1, 2, 4, 7, 8, 9, 17];
    const matrix = (height: number, width: number, start: number) =>
      Array.from({ length: height }, (_, row) =>
        Array.from({ length: width }, (_, column) => (((row * width + column + start) * 7919) % 19) - 9),
      );
    const a = matrix(rows, inner, 0);
    const factors = widths.map((width) => matrix(inner, width, 5));
    const { output, error } = await runPython(
      compiled(`import torch
import torch.nn.functional as F
a = torch.tensor(${JSON.stringify(a)}, dtype=torch.float32)
for rows in ${JSON.stringify(factors)}:
    b = torch.tensor(rows, dtype=torch.float32)
    print((a @ b).tolist())
    print(F.linear(a, b.transpose(0, 1).contiguous()).tolist())`),
    );
    expect(error).toBeUndefined();
    const products = factors.map((b) =>
      a.map((row) => b[0]!.map((_, column) => row.reduce((sum, value, i) => sum + value * b[i]![column]!, 0))),
    );
    // Python prints -0.0 where a sum of zeros is negative.
    const printed = output
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as number[][]).map((row) => row.map((value) => value + 0)));
    expect(printed).toEqual(
      products.flatMap((product) => [product, product]).map((p) => p.map((r) => r.map((v) => v + 0))),
    );
  });

  it("come with what they call, and nothing else", () => {
    const names = [...place("multiply").names].map((name) => (name.includes("gemm_transa_") ? "PyTorch's gemm" : name));
    expect(new Set(names)).toEqual(
      new Set([
        "multiply",
        "xnn_f32_gemm_ukernel_5x8__wasmsimd_splat",
        "xnn_x32_packw_gemm_goi_ukernel_x8__wasmsimd_u4",
        "multiply_few_rows",
        "PyTorch's gemm",
      ]),
    );
    const none = compiled("import torch\nprint(torch.ones(1).item())");
    const one = compiled("import torch\nprint(torch.nn.functional.softmax(torch.ones(3), 0).tolist())");
    expect(one.length - none.length).toBeLessThan(10_000);
  });

  it("have to be declared as they were compiled", () => {
    const module = openModule(createEmptyModule());
    defineFunction(module, "stub", { params: [], results: [] }, { locals: [], body: [] });
    const stubs = [{ name: "stub", host: "softmax", from: "pytorch" }];
    expect(() => joinFunctions(module, place("softmax"), stubs as never, { pointer: "stack", size: 0 })).toThrow(
      "stub is declared as () -> (), but was compiled as (i32,i32,i32,i32) -> ()",
    );
  });
});
