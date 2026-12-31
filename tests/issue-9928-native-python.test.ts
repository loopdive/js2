// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9928) Python programs, also those that use `torch`, on linear memory and as programs for this machine. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileEvaluatedPython, compilePython, runPython } from "../src/compiler/python-program.js";
import { PYTHON_MAIN } from "../src/native/python-c.js";
import { nativeProgram } from "./native-helpers.js";

const evaluated = (text: string, hostKernels = false) =>
  compileEvaluatedPython({ name: "main.py", text }, () => undefined, { backend: "linear", hostKernels });

/** Texts that nothing keeps, beside tensors for which the program's own code makes the memory grow. */
const BOTH_KINDS_OF_MEMORY = `import torch
n = int(torch.tensor([1.0, 2.0]).tolist()[1])
total = 0
for i in range(n * 1000000):
    total += len(f"text {i}")
big = torch.ones(1000, 1000)
print(total, (big @ big)[1, 1].item())
`;
const PRINTED = "22888890 1000.0\n";

describe("a Python program with torch", { timeout: 120_000 }, () => {
  it("keeps objects and tensors in one linear memory", async () => {
    expect(await runPython(evaluated(BOTH_KINDS_OF_MEMORY))).toMatchObject({ output: PRINTED, error: undefined });
  });

  it("becomes a program for this machine", () => {
    const program = nativeProgram(evaluated(BOTH_KINDS_OF_MEMORY), {}, PYTHON_MAIN);
    const { stdout, stderr, status } = program.run();
    program.remove();
    expect([String(stdout), stderr, status]).toEqual([PRINTED, "", 0]);
  });

  it("calls functions of a library with its memory", () => {
    const folder = mkdtempSync(join(tmpdir(), "js2-library-test-"));
    const source = join(folder, "library.c");
    writeFileSync(
      source,
      `typedef struct { char *base; } memory;
void js2_pytorch_gelu(const memory *m, unsigned to, unsigned x, int count) {
  for (int i = 0; i < count; i++) ((float *)(m->base + to))[i] = 2 * ((float *)(m->base + x))[i];
}`,
    );
    const binary = evaluated(
      "import torch\nprint(torch.nn.functional.gelu(torch.tensor([1.0, 2.0, 3.0])).tolist())",
      true,
    );
    const program = nativeProgram(binary, { library: { module: "pytorch", link: [source] } }, PYTHON_MAIN);
    const { stdout } = program.run();
    program.remove();
    rmSync(folder, { recursive: true });
    expect(String(stdout)).toBe("[2.0, 4.0, 6.0]\n");
    expect(() => nativeProgram(binary, {}, PYTHON_MAIN)).toThrow("the import pytorch.gelu");
  });
});

it("prints every character, and an exception on the other stream", { timeout: 60_000 }, () => {
  const text = 'print("a\u00fc\u20ac🚀\u{10000}\u{10ffff}")\nraise ValueError("n\u00f6")\n';
  const program = nativeProgram(compilePython(text, { backend: "linear" }), {}, PYTHON_MAIN);
  const { stdout, stderr, status } = program.run();
  program.remove();
  expect([String(stdout), stderr, status]).toEqual([
    "a\u00fc\u20ac🚀\u{10000}\u{10ffff}\n",
    "ValueError: n\u00f6\n",
    1,
  ]);
});
