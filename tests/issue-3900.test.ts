import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { instantiateOnWasi } from "./helpers/on-wasi.js";

/**
 * #3900 — gc-native `toLowerCase`/`toUpperCase` grew an ASCII fast path and
 * moved its Unicode tables into module globals.
 *
 * The risk the fast path introduces is that an all-ASCII input silently skips
 * the Unicode path, and that a non-ASCII code unit at an awkward offset (index
 * 0, the last index, immediately after a fold) fails to bail out. The risk the
 * globals introduce is that the tables stop being reachable, or get rebuilt.
 * Both are covered below by comparing against the host JS engine's own result
 * for the same literal.
 *
 * Runs under `--target standalone` so there is no JS host import to fall back
 * on: everything asserted here is executed by the pure-Wasm case-mapping path.
 */

/** Every string is checked in BOTH directions against the host engine. */
const CASES = [
  // ── ASCII fast path ──
  "",
  " ",
  // Exhaust the byte-sized ASCII domain: the fast path's unsigned interval
  // check must fold exactly A-Z/a-z and preserve every boundary/control unit.
  String.fromCharCode(...Array.from({ length: 128 }, (_, codeUnit) => codeUnit)),
  "a",
  "Z",
  "Hello World Test String",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  "abcdefghijklmnopqrstuvwxyz",
  "0123456789",
  // The ASCII characters that bracket the A-Z / a-z runs: @[`{ must NOT fold.
  "@[`{",
  "!\"#$%&'()*+,-./:;<=>?\\]^_|~",
  "The quick brown fox JUMPS over 13 lazy dogs.",
  // ── bail-out position coverage ──
  "éabcdef", // non-ASCII first
  "abcédef", // non-ASCII in the middle
  "abcdefé", // non-ASCII last
  "Aé", // non-ASCII right after a folded ASCII char
  "éA", // folded ASCII right after non-ASCII
  // ── simple (1:1) Unicode mappings ──
  "àÀéÉ", // àÀéÉ
  "café",
  "АБВабв", // Cyrillic
  // ── length-changing special casing (1:N) ──
  "straße", // ß → SS
  "ﬁ", // ﬁ → FI
  "İı", // İ ı
  "ßẞ", // ß ẞ
  "ǅǆǄ", // ǅ ǆ Ǆ title/digraph
  "ᾀ", // ᾀ
  // Vithkuqi letters in the holes between the old overlapping stride-two runs.
  "\u{10572}\u{10599}\u{10574}\u{1059B}",
  // ── Final_Sigma (context-sensitive) ──
  "Σ",
  "ΑΣ", // ΑΣ  → final
  "ΑΣΒ", // ΑΣΒ → medial
  "ΣΣ", // ΣΣ
  "ΟΔΟΣ", // ΟΔΟΣ
  "aΣb",
  "ASCIIΣ", // ASCII prefix then a final sigma
  "ΣASCII",
] as const;

function literal(source: string): string {
  return JSON.stringify(source);
}

/**
 * Compile one module that self-checks every case against the value the host
 * engine computed at build time, and returns 0 or the 1-based failing index.
 */
async function checkAll(target: "standalone" | "wasi"): Promise<number> {
  const checks = CASES.map(
    (source, index) =>
      `  if (${literal(source)}.toLowerCase() !== ${literal(source.toLowerCase())}) return ${index * 2 + 1};\n` +
      `  if (${literal(source)}.toUpperCase() !== ${literal(source.toUpperCase())}) return ${index * 2 + 2};`,
  ).join("\n");
  const result = await compile(`export function test(): number {\n${checks}\n  return 0;\n}`, { target });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  expect(result.imports).toEqual([]);
  const { instance } = await instantiateOnWasi(result.binary);
  return (instance.exports as Record<string, () => number>).test();
}

function describeFailure(code: number): string {
  if (code === 0) return "";
  const source = CASES[Math.floor((code - 1) / 2)];
  const method = code % 2 === 1 ? "toLowerCase" : "toUpperCase";
  return `${literal(source)}.${method}() mismatched the host engine`;
}

describe("#3900 ASCII fast path in native case conversion", () => {
  for (const target of ["standalone", "wasi"] as const) {
    it(`matches the host engine for ASCII and Unicode inputs under ${target}`, async () => {
      const code = await checkAll(target);
      expect(describeFailure(code)).toBe("");
    }, 120_000);
  }

  it("uses Unicode 17 mappings and Final_Sigma context in standalone Wasm", async () => {
    const source = `export function check(input: number): number {
      let s = String.fromCharCode(input);
      if (s.toLowerCase() !== "\uA7CF") return 1;
      if ((s + "Σ").toLowerCase() !== "\uA7CFς") return 2;
      if (("ΑΣ" + s).toLowerCase() !== "ασ\uA7CF") return 3;
      return 0;
    }`;
    const result = await compile(source, { target: "standalone" });
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(result.imports).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    const check = instance.exports.check as (input: number) => number;
    expect(check(0xa7ce)).toBe(0);
    expect(check(0x41)).toBe(1);
  });
});
