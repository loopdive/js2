// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9550) Python programs without types, evaluated while they are compiled. The expected texts are CPython 3.13's (of a
 * division by zero 3.14's), and PyTorch 2's on a CPU for `tensors` and `nanogpt/generate`. `nanogpt/model.py` is Karpathy's file, unchanged.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import type { SourceBackend } from "../src/compiler/source-program.js";
import { residualProgram, type SourceFile } from "../packages/frontend-python/src/staged/program.js";
import type { Statement } from "../packages/frontend-python/src/syntax.js";

const FIXTURES = new URL("fixtures/python/", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, FIXTURES), "utf8");
const besides =
  (path: string) =>
  (name: string): SourceFile | undefined => {
    const file = new URL(`${name}.py`, new URL(path, FIXTURES));
    return existsSync(file) ? { name: `${name}.py`, text: readFileSync(file, "utf8") } : undefined;
  };
const run = (text: string, backend: SourceBackend = "wasmgc") =>
  runPython(compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend }));

describe.each(["wasmgc", "linear"] as const)("evaluated Python on %s", (backend) => {
  it.each(["evaluated/language", "evaluated/tensors", "nanogpt/generate"])(
    "prints what Python prints: %s",
    async (name) => {
      const module = compileEvaluatedPython({ name: `${name}.py`, text: read(`${name}.py`) }, besides(name), {
        backend,
      });
      const { output, error } = await runPython(module);
      expect(error).toBeUndefined();
      expect(output).toBe(read(`${name}.txt`));
    },
  );

  it("observes the current working directory in the guest", async () => {
    const { output, error } = await run(
      "import os\nos.chdir('/tmp')\nprint(os.getcwd())\nos.chdir('/')\ntry: os.chdir('/tmp/no-such-directory')\nexcept FileNotFoundError: print(os.getcwd())",
      backend,
    );
    expect(error).toBeUndefined();
    expect(output).toBe("/tmp\n/\n");
  });

  it("replaces a slice from a snapshot and deletes strided elements", async () => {
    const { output, error } = await run(
      "x = [1,2,3]\nx[0:1] = [2]\nx[1:2] = x\nx[::-2] = [8,7,6]\ndel x[3::-2]\nprint(x)",
      backend,
    );
    expect(error).toBeUndefined();
    expect(output).toBe("[6, 7, 8]\n");
  });

  // Small programs that once had another result here: each with what the original prints and raises behind an arrow.
  it.each(
    read("evaluated/programs.txt")
      .split("\n====\n")
      .slice(0, -1)
      .map((each) => each.split("\n-->\n")),
  )("does what the original does: %j", async (program, expected) => {
    const { output, error } = await run(program!, backend);
    expect(output + (error === undefined ? "" : `!${error}`)).toBe(expected);
  });
});

describe("evaluated Python", () => {
  it("leaves one loop over the tokens of nanoGPT, and no class or dictionary", () => {
    const name = "nanogpt/generate";
    const { statements: program } = residualProgram({ name, text: read(`${name}.py`) }, besides(name));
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
    ["def f(*, a, b): return a\nf()", "TypeError: f() missing 2 required keyword-only arguments: 'a' and 'b'"],
    ["def f(a, *, b=1): return a\nf(1, 2)", "TypeError: f() takes 1 positional argument but 2 were given"],
    ["a, b = [1]", "ValueError: not enough values to unpack (expected 2, got 1)"],
    [
      "class A: pass\nclass B(A): pass\nclass C(A, B): pass",
      "TypeError: Cannot create a consistent method resolution order (MRO) for bases A, B",
    ],
    ["print(missing)", "NameError: name 'missing' is not defined"],
    ["print({}['a'])", "KeyError: 'a'"],
    ["[1][3]", "IndexError: list index out of range"],
  ])("raises what Python raises: %j", async (program, error) => {
    expect((await run(program)).error).toBe(error);
  });

  it.each([
    ["class A: __slots__ = ('x',)\nclass B(A): __slots__ = ('x',)", "shadowed slots are not supported"],
    ["print(list({30, 1, (2,)}))", "the order of this set is not supported"],
    ["print(2.5 ** 0.3)", "line 1, column 7: a power with this exponent is not supported"],
    ["import torch\nprint(torch.ones(3) @ torch.ones(3))", "line 2, column 7: "],
    ["import torch\nx = torch.ones(2, 2)\nx += x.t()", "line 3, column 1: a change of a tensor by a part of itself"],
    ["import torch\nx = torch.zeros(2)\nx.cumsum(0)", "line 3, column 1: 'Tensor.cumsum' is not supported"],
    [
      "import torch\ntry:\n    [1, 2][torch.multinomial(torch.ones(1, 3), 1).item()]\nexcept IndexError: pass",
      "line 2, column 1: a 'try' around code that can raise an exception only when it runs is not supported",
    ],
    ["print(3 & 1.5 if False else 2 ** 3 << -(-1) & 1, 1jj)", "invalid number literal"],
    [
      "import torch\nfor step in range(3):\n    x = torch.nn.init.normal_(torch.empty(1)).item()\n    if x > 0.5:\n        y = 1\nprint(y)",
      "'y'",
    ],
  ])("refuses what it cannot do like Python: %j", async (program, message) => {
    await expect(async () => run(program)).rejects.toThrow(message);
  });
});
