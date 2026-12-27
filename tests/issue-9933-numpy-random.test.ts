// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9933) Random numbers of NumPy: for a seed the same ones as those of NumPy 2.5.3 on CPython 3.13. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, runPython } from "../src/compiler/python-program.js";

const compiled = (text: string) =>
  compileEvaluatedPython({ name: "main.py", text: `import numpy as np\n${text}` }, () => undefined);
const importsOf = (module: Uint8Array) =>
  WebAssembly.Module.imports(new WebAssembly.Module(module as BufferSource)).map(({ name }) => name);
const programs = readFileSync(new URL("fixtures/python/evaluated/numpy-random.txt", import.meta.url), "utf8")
  .split("\n====\n")
  .slice(0, -1)
  .map((each) => each.split("\n-->\n"));

describe("numpy.random", () => {
  it.each(programs)("draws what NumPy draws: %j", async (program, expected) => {
    const module = compileEvaluatedPython({ name: "main.py", text: program! }, () => undefined);
    const { output, error } = await runPython(module);
    expect(output + (error === undefined ? "" : `!${error}`)).toBe(expected);
    expect(importsOf(module)).toEqual([]);
  });

  it("asks the host for a seed only if the program has none", async () => {
    const module = compiled(
      "print(np.random.rand(), np.random.default_rng().random(), np.random.RandomState().rand())",
    );
    expect(importsOf(module)).toEqual(["__random_bits"]);
    const outputs = [await runPython(module), await runPython(module)].map(({ output }) => output);
    expect(outputs[0]).toMatch(/^0\.\d+ 0\.\d+ 0\.\d+\n$/);
    expect(outputs[1]).not.toBe(outputs[0]);
  });

  it.each([
    ["np.random.get_state()", "'get_state' is not supported"],
    ["np.random.default_rng(1).bit_generator.state['state']", "'state' is not supported"],
    ["np.random.default_rng(1).random(3, dtype=np.float32)", "'numpy.float32' is not supported"],
    ["np.random.default_rng(1).choice(['a', 'b'])", "an array of these values is not supported"],
    ["np.random.default_rng(1).multivariate_normal([0], [[1]])", "'multivariate_normal' is not supported"],
  ])("refuses what it cannot do like NumPy: %j", (program, message) => {
    expect(() => compiled(program)).toThrow(message);
  });
});
