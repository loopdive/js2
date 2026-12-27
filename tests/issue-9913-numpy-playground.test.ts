// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9913) The playground's NumPy example. The expected text is that of NumPy 2.5.3 on CPython 3.13. */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { EXAMPLE_GROUPS, loadExample } from "../website/playground/examples.js";
import { instantiateStandalone } from "../website/playground/standalone-embedder.js";
import { parseWasmSpans } from "../website/playground/wasm-treemap.js";

const ENTRY = "programs/python/numpy-temperatures.py";
const EXAMPLE = EXAMPLE_GROUPS.flatMap(({ examples }) => examples).find(({ entry }) => entry === ENTRY)!;
const EXPECTED = new URL("fixtures/python/evaluated/numpy-temperatures.txt", import.meta.url);

it("runs, and the byte view of its module ends", async () => {
  const result = await compileMulti(await loadExample(EXAMPLE), ENTRY, { ir: true, deferTopLevelInit: true });
  expect(result.errors).toEqual([]);
  const lines: string[] = [];
  await instantiateStandalone(result, { onStdout: (line) => lines.push(line) });
  expect(`${lines.join("\n")}\n`).toBe(readFileSync(EXPECTED, "utf8"));

  const { binary } = result;
  const spans = parseWasmSpans(binary.slice().buffer);
  expect(spans.length).toBeLessThan(2 * binary.length);
  const bodies = spans.filter(({ label }) => label === "body size");
  expect(bodies).toHaveLength(Number(spans.findLast(({ label }) => label === "function count")!.value));
});
