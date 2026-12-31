/**
 * #3549 (#2860) — length-scaled regex step budget.
 *
 * The flat 1M step cap killed legitimate LINEAR matches over long subjects:
 * `^\p{L}+$`(u) costs a measured ~5 steps/unit (the surrogate-alternation
 * program executes CLASS+SPLIT per unit), so the cap tripped at ~200k units —
 * and the `RegExp/property-escapes` conformance tests match complement
 * strings of ~1.1M units (304/311 failed exactly there; 290 pass after this
 * fix). budget = CAP + 50·min(len, 20M) preserves the runaway-backtracking
 * guard: catastrophic patterns are super-linear, so on any subject long
 * enough to raise the budget they still exceed it.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

describe("#3549 standalone Wasm VM — long-subject property-escape match", () => {
  it("matches ^\\p{L}+$ over a 256k-unit subject in-module (formerly RangeError)", async () => {
    const source = `
var chunk = "abcdefghijklmnop";
var s = chunk;
for (var i = 0; i < 14; i++) s += s;
var re = RegExp("^\\\\p{L}+$", "u");
if (s.length !== 262144) throw new Error("bad length " + s.length);
if (!re.test(s)) throw new Error("expected match");
`;
    const result = await compile(source, {
      allowJs: true,
      fileName: "test.js",
      skipSemanticDiagnostics: true,
      target: "standalone",
      deferTopLevelInit: true,
    });
    expect(result.success).toBe(true);
    expect(result.imports).toHaveLength(0);
    const importObj = buildImports(result.imports, undefined, result.stringPool) as Record<string, unknown>;
    const { instance } = await WebAssembly.instantiate(result.binary, importObj as WebAssembly.Imports);
    const init = (instance.exports as Record<string, unknown>).__module_init;
    expect(typeof init).toBe("function");
    (init as () => void)(); // throws if the step budget still trips
  });
});
