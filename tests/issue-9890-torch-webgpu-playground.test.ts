// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9890) The playground's example with PyTorch on the graphics processor. The expected text is PyTorch 2.15's. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type CompileOptions, compileMulti } from "../src/index.js";
import { EXAMPLE_GROUPS, loadExample } from "../website/playground/examples.js";
import { instantiateStandalone, usesDevice } from "../website/playground/standalone-embedder.js";
import { runOnWebgpu } from "./helpers/webgpu-page.js";

const ENTRY = "programs/python/torch-webgpu/generate.py";
const EXAMPLE = EXAMPLE_GROUPS.flatMap(({ examples }) => examples).find(({ entry }) => entry === ENTRY)!;
const WRITTEN = `number of parameters: 3.17M
helloaaaalxxxxvtzztvtaaamaabbggfeeeeeellllwwg`;

const compile = (files: Record<string, string>, options: CompileOptions = {}) =>
  compileMulti(files, Object.keys(files).at(0)!, { ir: true, deferTopLevelInit: true, ...options });

async function linesOf(files: Record<string, string>): Promise<string[]> {
  const result = await compile(files);
  expect(result.errors).toEqual([]);
  const lines: string[] = [];
  await instantiateStandalone(result, { dateNow: () => Date.now(), onStdout: (line) => lines.push(line) });
  return lines;
}

const withoutTimes = (text: string): string => text.replace(/\d+ ms/g, "N ms").trimEnd();

describe("PyTorch in the playground", () => {
  it("runs on the CPU in a browser without WebGPU", async () => {
    const lines = await linesOf(await loadExample(EXAMPLE));
    expect(withoutTimes(lines.join("\n"))).toBe(`This browser has no WebGPU for the program.\n${WRITTEN}\ncpu: N ms`);
  });

  it("shows the model as it is", async () => {
    const model = readFileSync(new URL("fixtures/python/nanogpt/model.py", import.meta.url), "utf8");
    expect((await loadExample(EXAMPLE))["programs/python/torch-webgpu/model.py"]).toBe(model);
  });

  it("asks for a device if it was compiled for one", async () => {
    // An engine that starts the program itself could not wait, so the host does that.
    const result = await compile(await loadExample(EXAMPLE), { webgpu: true, deferTopLevelInit: false });
    expect(result.errors).toEqual([]);
    expect(usesDevice(result)).toBe(true);
    const module = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.exports(module).map(({ name }) => name)).toContain("__module_init");
    await expect(instantiateStandalone(result)).rejects.toThrow("This program needs WebGPU");
  });

  it("asks for none if the program uses none", async () => {
    const result = await compile({ "main.py": "import torch\nprint(torch.ones(2).tolist())\n" }, { webgpu: true });
    expect(result.errors).toEqual([]);
    expect(result.imports).toEqual([]);
  });

  it("refuses the option for a JavaScript program", async () => {
    const { errors } = await compile({ "main.ts": "console.log(1);" }, { webgpu: true });
    expect(errors).toMatchObject([{ message: expect.stringContaining("'webgpu'") }]);
  });

  it("has Python's clocks", async () => {
    const main = `import time
start = time.perf_counter()
now = time.time()
print(now > 1.7e9 and now < 1e11, time.monotonic() >= start, time.perf_counter() - start < 60)
`;
    expect(await linesOf({ "main.py": main })).toEqual(["True True True"]);
  });

  const chromium = process.env.JS2_CHROMIUM;
  it.skipIf(!chromium)("writes the same on the graphics processor", { timeout: 60_000 }, async () => {
    const { binary, errors } = await compile(await loadExample(EXAMPLE), { webgpu: true });
    expect(errors).toEqual([]);
    const { output, error } = await runOnWebgpu(chromium!, binary);
    expect(error).toBeUndefined();
    expect(withoutTimes(output)).toBe(`${WRITTEN}\nwebgpu: N ms\n${WRITTEN}\ncpu: N ms`);
  });
});
