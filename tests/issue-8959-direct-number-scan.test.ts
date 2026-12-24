// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8959 — the direct path shares the number scanner. Its own file: a strict Prepared compile forbids a direct one after it.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";

it("answers extreme exponents and a lone sign without a stall or a trap", async () => {
  const texts = ["1e4294967297", "1e-4294967297", "0e4294967297", "5e-324", "1e-320", "1e309", "-1e400", "-", "+"];
  const { binary, errors } = await compile(
    texts.map((text, i) => `export function f${i}(): number { return Number("${text}"); }`).join("\n"),
    { target: "standalone", fileName: "extremes.ts" },
  );
  expect(errors).toEqual([]);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {});
  const start = performance.now();
  expect(texts.map((_, i) => (exports[`f${i}`] as () => number)())).toEqual(texts.map(Number));
  // One division per unit of the exponent took more than a second.
  expect(performance.now() - start).toBeLessThan(200);
});
