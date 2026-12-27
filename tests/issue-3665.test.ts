// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #3665 — Unicode 17 properties of strings and finite v-set algebra.
 */
import { describe, expect, it } from "vitest";
import { parseFlags } from "../src/regexp-compiler/bytecode.js";
import { compilePattern } from "../src/regexp-compiler/compile.js";
import { compile } from "../src/index.js";

describe("#3665 Unicode properties of strings", () => {
  it("shares finite-string prefixes before bytecode emission", () => {
    const rgi = compilePattern("^\\p{RGI_Emoji}+$", parseFlags("v"));
    const zwj = compilePattern("^\\p{RGI_Emoji_ZWJ_Sequence}+$", parseFlags("v"));
    expect(rgi.prog.length / 3).toBeLessThan(2_000);
    expect(zwj.prog.length / 3).toBeLessThan(1_500);
  });
});

describe("#3665 standalone lowering", () => {
  it("validates and instantiates with no imports", async () => {
    const source = String.raw`
export function run(): boolean {
  return /^\p{Emoji_Keycap_Sequence}$/v.test("9️⃣")
    && /^\p{RGI_Emoji}$/v.test("👨‍❤️‍👨")
    && /^[\q{0|2|4|9\uFE0F\u20E3}&&\p{Emoji_Keycap_Sequence}]$/v.test("9️⃣")
    && !/^[\p{Emoji_Keycap_Sequence}--\q{9\uFE0F\u20E3}]$/v.test("9️⃣");
}
`;
    const result = await compile(source, { fileName: "issue-3665.ts", target: "standalone" });
    expect(result.success, result.errors?.[0]?.message).toBe(true);
    expect(result.imports).toHaveLength(0);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports as { run(): number }).run()).toBe(1);
  }, 120_000);
});
