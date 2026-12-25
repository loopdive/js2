// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9550) Python programs without types, evaluated while they are compiled. The expected texts are CPython 3.13's, and
 * PyTorch 2's on a CPU for `tensors` and `nanogpt/generate`. `nanogpt/model.py` is Karpathy's file, unchanged.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import { residualProgram, type SourceFile } from "../src/frontend/python/staged/program.js";
import type { Statement } from "../src/frontend/python/syntax.js";

const FIXTURES = new URL("fixtures/python/", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, FIXTURES), "utf8");
const besides =
  (path: string) =>
  (name: string): SourceFile | undefined => {
    const file = new URL(`${name}.py`, new URL(path, FIXTURES));
    return existsSync(file) ? { name: `${name}.py`, text: readFileSync(file, "utf8") } : undefined;
  };
const run = (text: string) => runPython(compileEvaluatedPython({ name: "main.py", text }, () => undefined));

describe("evaluated Python", () => {
  it.each(["evaluated/language", "evaluated/tensors", "nanogpt/generate"])(
    "prints what Python prints: %s",
    async (name) => {
      const module = compileEvaluatedPython({ name: `${name}.py`, text: read(`${name}.py`) }, besides(name));
      const { output, error } = await runPython(module);
      expect(error).toBeUndefined();
      expect(output).toBe(read(`${name}.txt`));
    },
  );

  it("leaves one loop over the tokens of nanoGPT, and no class or dictionary", () => {
    const name = "nanogpt/generate";
    const program = residualProgram({ name, text: read(`${name}.py`) }, besides(name));
    const main = program.find(({ kind }) => kind === "function") as Statement & { readonly body: readonly Statement[] };
    const loops = main.body.filter(({ kind }) => kind === "for").map((loop) => JSON.stringify(loop));
    const tokens = loops.filter((loop) => loop.includes("multinomial"));
    expect(tokens).toHaveLength(1);
    // One attention for each of the two layers.
    expect(tokens[0]!.match(/"name":"kernel_attention"/g)).toHaveLength(2);
    expect(program.some(({ kind }) => kind === "class")).toBe(false);
  });

  // Each stops with an exception, at compile time or in the program that remains.
  it.each([
    ["def f(a): return a\nf()", "TypeError: f() missing 1 required positional argument: 'a'"],
    ["a, b = [1]", "ValueError: not enough values to unpack (expected 2, got 1)"],
    [
      "class A: pass\nclass B(A): pass\nclass C(A, B): pass",
      "TypeError: Cannot create a consistent method resolution order (MRO) for bases A, B",
    ],
    ["print(missing)", "NameError: name 'missing' is not defined"],
    ["[1][3]", "IndexError: list index out of range"],
  ])("raises what Python raises: %j", async (program, error) => {
    expect((await run(program)).error).toBe(error);
  });

  it.each([
    ["x = [1]\nx.sort()", "line 2, column 1: 'list.sort' is not supported"],
    ["import os\nos.getcwd()", "line 2, column 1: the module 'os' is not supported"],
    ["print({}['a'])", "line 1, column 7: Python raises KeyError here: 'a'"],
    ["class A:\n    __slots__ = ('x',)", "line 1, column 1: __slots__ is not supported"],
    ["import torch\nx = torch.zeros(2)\nx.cumsum(0)", "line 3, column 1: 'Tensor.cumsum' is not supported"],
    [
      "import torch\nfor step in range(3):\n    x = torch.nn.init.normal_(torch.empty(1)).item()\n    if x > 0.5:\n        y = 1\nprint(y)",
      "'y'",
    ],
  ])("refuses what it cannot do like Python: %j", async (program, message) => {
    await expect(async () => run(program)).rejects.toThrow(message);
  });
});
