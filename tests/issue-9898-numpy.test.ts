// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9898) Python programs with NumPy. The expected texts are those of NumPy 2.5.3 on CPython 3.13, errors of Python itself those of 3.14. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";
import { residualProgram } from "../packages/frontend-python/src/staged/program.js";

const run = (text: string) => runPython(compileEvaluatedPython({ name: "main.py", text }, () => undefined));
const programs = readFileSync(new URL("fixtures/python/evaluated/numpy.txt", import.meta.url), "utf8")
  .split("\n====\n")
  .slice(0, -1)
  .map((each) => each.split("\n-->\n"));

describe("NumPy", () => {
  it.each(programs)("prints what NumPy prints: %j", async (program, expected) => {
    const { output, error } = await run(program!);
    expect(output + (error === undefined ? "" : `!${error}`)).toBe(expected);
  });

  it("keeps only the loops that a program uses", () => {
    const text = "import numpy as np\nprint((np.arange(3.0) + 1).sum())";
    const { statements } = residualProgram({ name: "main.py", text }, () => undefined);
    const called = new Set(JSON.stringify(statements).match(/kernel_[A-Z]+_\w+/g));
    expect(called).toEqual(new Set(["kernel_DOUBLE_add"]));
  });

  it("shares its memory with PyTorch, each in its own loops", async () => {
    const loops = ["x = np.zeros(3)", "for i in range(5000):", "    x = x + 1.5", "t = torch.zeros(2)"];
    loops.push("for i in range(5000):", "    t = t + 1", "print(x, t.tolist())");
    const { output } = await run(["import torch", "import numpy as np", ...loops].join("\n"));
    expect(output).toBe("[7500. 7500. 7500.] [5000.0, 5000.0]\n");
  });

  it.each([
    ["np.array([1], dtype='float32')", "only the types bool, int64 and float64 are supported"],
    ["np.arange(6).reshape(2, 3).ravel(order='F')", "only the order 'C' is supported"],
    ["np.zeros((2, 3), order='F')", "only the order 'C' is supported"],
    ["np.sum([1.0, 2.0], where=[True, False])", "where= is not supported here"],
    ["np.array(['a'])", "an array of these values is not supported"],
    ["np.linalg.norm([3.0, 4.0])", "'numpy.linalg' is not supported"],
    ["np.sqrt(np.array([True]))", "numbers of 8 or 16 bits"],
  ])("refuses what it cannot do like NumPy: %j", async (program, message) => {
    await expect(async () => run(`import numpy as np\n${program}`)).rejects.toThrow(message);
  });
});
