// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6768 — functions that nothing reaches are left out; what remains still runs.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("#6768 function reachability sweep", () => {
  it("a program that uses little of the runtime runs", async () => {
    const source = `
      export function run(n: number): number {
        const xs: number[] = [];
        for (let i = 0; i < n; i++) xs.push(i * 2);
        let s = "";
        for (const x of xs) s += String(x);
        return s.length + xs.length;
      }
    `;
    const result = await compile(source, { target: "standalone", fileName: "t.ts" });
    expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary);
    expect((instance.exports.run as (n: number) => number)(12)).toBe(19 + 12); // "0246810121416182022".length + 12
  });
});
