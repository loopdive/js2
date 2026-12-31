// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

async function compileLinear(source: string) {
  const result = await compile(source, { target: "linear" });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return { exports: instance.exports as Record<string, CallableFunction> };
}

describe("linear string search and literal caching", () => {
  it("folds bounded literal repeat and searches from an ASCII position", async () => {
    const { exports } = await compileLinear(`
      export function run(): number {
        const text = "abc".repeat(4);
        let score = text.indexOf("bc", 4) * 100;
        if (text.includes("bc", 4)) score = score + 10;
        if (text.includes("zz")) score = score + 1;
        return score;
      }
    `);
    expect(exports.run()).toBe(410);
  });

  it("handles allocation-free includes and endsWith over UTF-8 strings", async () => {
    const { exports } = await compileLinear(`
      export function run(): number {
        const text = "naïve🚀";
        let score = 0;
        if (text.includes("ïve")) score = score + 100;
        if (text.endsWith("🚀")) score = score + 10;
        if (text.endsWith("na")) score = score + 1;
        return score;
      }
    `);
    expect(exports.run()).toBe(110);
  });

  it("counts a search position in UTF-16 units when the text is not ASCII", async () => {
    const { exports } = await compileLinear(`
      export function run(): number {
        const text = "é".repeat(2);
        return (text.includes("é", 1) ? 10 : 0) + (text.includes("é", 2) ? 1 : 0);
      }
    `);
    expect(exports.run()).toBe(10);
  });
});
