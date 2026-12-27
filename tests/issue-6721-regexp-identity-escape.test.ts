// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #6721 — Annex B IdentityEscape for non-Unicode `\\p` / `\\P`.
 *
 * Keep non-u/v forms on the existing code-unit path while retaining the
 * property-escape parser and its invalid-bare-escape guards in u/v mode.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("#6721 non-Unicode p/P identity escapes", () => {
  it("emits the original literal and class forms without a RegExp host import", async () => {
    const source = String.raw`
      export function original(): number {
        const match = /O\PQ/.exec("MNOPQRS");
        return match !== null && match[0] === "OPQ" ? 1 : 0;
      }
      export function classes(): number {
        return /[\p{L}]/.test("{") && /[\P]/.test("P") ? 1 : 0;
      }
    `;
    const result = await compile(source, { fileName: "issue-6721.ts", target: "standalone" });
    expect(result.success, result.success ? "" : JSON.stringify(result.errors)).toBe(true);
    const module = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(module).filter(({ name }) => /RegExp/.test(name))).toEqual([]);
    const instance = new WebAssembly.Instance(module, {});
    const exports = instance.exports as unknown as {
      original(): number;
      classes(): number;
    };
    expect(exports.original()).toBe(1);
    expect(exports.classes()).toBe(1);
  });

  it("retains the non-constant dynamic parser route without a RegExp host import", async () => {
    const source = String.raw`
      export function dynamic(selector: number): number {
        const pattern = selector === 0 ? "\\p{L}" : "\\P{L}";
        const input = selector === 0 ? "p{L}" : "P{L}";
        const expected = selector === 0 ? "p{L}" : "P{L}";
        const match = new RegExp(pattern).exec(input);
        return match !== null && match[0] === expected ? 1 : 0;
      }
    `;
    const result = await compile(source, { fileName: "issue-6721-dynamic.ts", target: "standalone" });
    expect(result.success, result.success ? "" : JSON.stringify(result.errors)).toBe(true);
    const module = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(module).filter(({ name }) => /RegExp/.test(name))).toEqual([]);
    const instance = new WebAssembly.Instance(module, {});
    const dynamic = (instance.exports as { dynamic(selector: number): number }).dynamic;
    expect(dynamic(0)).toBe(1);
    expect(dynamic(1)).toBe(1);
  });
});
