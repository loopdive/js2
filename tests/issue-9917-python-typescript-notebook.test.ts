// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9917) A notebook of Python with PyTorch and TypeScript becomes one module. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { compileMulti } from "../src/index.js";
import { WEBGPU_KERNEL_HOST } from "../src/shared/contracts/webgpu-kernels-abi.js";
import { cellsOf, outputByCell, programOf } from "../website/demos/notebook/notebook.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";
import { expectClose } from "./helpers/close-numbers.js";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const NOTEBOOK = "../website/demos/notebook/notebooks/spiral/";
const main = read(`${NOTEBOOK}main.py`);

const compiled = (files: Record<string, string>, webgpu = false) =>
  compileMulti(files, "main.py", { deferTopLevelInit: true, emitWat: false, prefer: "quick-build", webgpu });

async function printed(files: Record<string, string>): Promise<string> {
  const result = await compiled(files);
  expect(result.errors).toEqual([]);
  const lines: string[] = [];
  await instantiateStandalone(result, { onStdout: (line) => lines.push(line) });
  return `${lines.join("\n")}\n`;
}

describe("Python with PyTorch beside TypeScript", { timeout: 120_000 }, () => {
  beforeAll(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
  afterAll(() => void vi.unstubAllEnvs());

  it("calls TypeScript with numbers of tensors, and gets numbers back", async () => {
    const output = await printed({
      "main.py": `import torch
from chart import total
weight = torch.nn.Parameter(torch.tensor([1.0, 2.0]))
for step in range(3):
    (weight * weight).sum().backward()
    print(step, total(step, weight.grad.tolist()))
`,
      "chart.ts": `let calls = 0;
export function total(step: number, values: number[]): number {
  console.log("call", ++calls, "of step", step);
  return values.reduce((sum, value) => sum + value, 0.5);
}`,
    });
    expect(output).toBe("call 1 of step 0\n0 6.5\ncall 2 of step 1\n1 12.5\ncall 3 of step 2\n2 18.5\n");
  });

  it("trains the notebook's model as PyTorch does", async () => {
    const chart = `export function plot_points(x: number[], y: number[], arm: number[]): void {}
export function plot_model(step: number, loss: number, guess: number[]): void {}
export function learning_rate(): number { return 0.01; }`;
    expectClose(await printed({ "main.py": main, "chart.ts": chart }), read("fixtures/python/training/notebook.txt"));
  });

  it("asks for a graphics processor where it is compiled for one", async () => {
    const { files } = programOf(cellsOf(main, { "chart.ts": read(`${NOTEBOOK}chart.ts`) }));
    const { errors, binary } = await compiled({ ...files }, true);
    expect(errors).toEqual([]);
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(binary as BufferSource));
    expect(imports.map(({ module }) => module)).toContain(WEBGPU_KERNEL_HOST);
  });
});

describe("the cells of a notebook", () => {
  const cells = cellsOf("# %% [markdown]\n# ## Text\n# %%\na = 1\n# %% [typescript] b.ts\n# %%\n\nprint(a)\n", {
    "b.ts": "export {};\n",
  });
  const program = programOf(cells);

  it("are those of Jupytext's percent format", () => {
    expect(cells).toEqual([
      { kind: "text", text: "## Text" },
      { kind: "python", text: "a = 1" },
      { kind: "file", name: "b.ts", text: "export {};" },
      { kind: "python", text: "print(a)" },
    ]);
  });

  it("find their lines and their output again", () => {
    expect(program.files["main.py"]!.split("\n")[3]).toBe("print(a)");
    expect(program.place("main.py", 4)).toEqual({ cell: 3, line: 1 });
    expect(program.place("b.ts", 1)).toEqual({ cell: 2, line: 1 });
    const lines: [number, string][] = [];
    const print = outputByCell((cell, line) => lines.push([cell, line]));
    for (const line of ["\u00011", "x", "\u00013", "y"]) print(line);
    expect(lines).toEqual([
      [1, "x"],
      [3, "y"],
    ]);
  });
});
