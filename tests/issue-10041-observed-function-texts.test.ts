// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10041) Dynamic function bodies in an imported package are predictions only.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import {
  literalDynamicCodeTexts,
  pairLiteralDynamicCodeSources,
  verifyLiteralDynamicCodeSources,
} from "../src/ir/eval/literal-dynamic-code.js";

const script = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
const increment = ["x", "return x+1"];
const double = ["x", "return x*2"];
const samples = [increment, double, [...increment], ["y", "return y"], ["x", "return ("]];
const moduleSource = `export function run(n) {
  const body = n > 0 ? "return x+1" : n < 0 ? "return x*2" : "return 400";
  const fn = new Function("x",body);
  return fn(n);
}
export function other() { return Function("return 3")(); }`;

describe("#10041 module Function candidates", () => {
  const entry = script("entry.js", 'import "./make.js";');
  const dep = script("make.js", moduleSource);
  const added = literalDynamicCodeTexts(entry.fileName, entry.text, false, [dep], samples);
  const sources = [entry, dep, ...added.map(({ name, text }) => script(name, text))];

  it("validates and deduplicates observations and preserves literal numbering on retry", () => {
    const literals = literalDynamicCodeTexts(entry.fileName, entry.text, false, [dep]);
    expect(literals).toHaveLength(1);
    expect(added.filter((row) => !row.pieces)).toEqual(literals);
    expect(added.filter((row) => row.isComposed).map((row) => row.pieces)).toEqual([increment, double]);
    const rows = pairLiteralDynamicCodeSources(entry, sources, added);
    const receipt = verifyLiteralDynamicCodeSources(rows, sources, entry);
    expect(receipt.functionSites?.size).toBe(1);
    expect([...receipt.knownFunctionSites!.values()].map((group) => group.map((row) => row.pieces))).toEqual([
      [increment, double],
    ]);
    const retained = sources.slice(0, 3);
    const retry = pairLiteralDynamicCodeSources(entry, retained, literals);
    expect(verifyLiteralDynamicCodeSources(retry, retained, entry).functionSites?.size).toBe(1);
    const altered = rows.map((row) =>
      row.observedArguments?.[1] === increment[1] ? { ...row, observedArguments: ["x", "return 0"] } : row,
    );
    expect(altered.some((item, index) => item !== rows[index])).toBe(true);
    expect(() => verifyLiteralDynamicCodeSources(altered, sources, entry)).toThrow(/source text/);
  });

  it("keeps inferred entry texts out of modules which happen to take the same parameters", () => {
    const main = script("entry.js", 'function make(b){return Function("x","return "+b)} make("x+1");');
    const texts = literalDynamicCodeTexts(main.fileName, main.text, true, [dep]);
    expect(texts.filter((row) => row.pieces)).toHaveLength(1);
    expect(texts.some((row) => row.observedArguments)).toBe(false);
    const files = [main, dep, ...texts.map(({ name, text }) => script(name, text))];
    const rows = pairLiteralDynamicCodeSources(main, files, texts, true);
    expect(rows.some((row) => row.observedArguments)).toBe(false);
    expect(rows[1]?.site.getText()).toBe('Function("return 3")');
  });

  it("keeps script URL predictions in their own file on replay", () => {
    const source = script(
      "make.js",
      'const s = "javascript:return 77"; function make(a) { return Function(a.slice(11)) }',
    );
    const other = script("other.js", "export function other(b) { return Function(b) }");
    const texts = literalDynamicCodeTexts(entry.fileName, entry.text, false, [source, other], [["return 88"]]);
    expect(texts.map((row) => row.pieces)).toEqual([["return 88"], ["return 77"], ["return 88"]]);
    const files = [entry, source, other, ...texts.map(({ name, text }) => script(name, text))];
    const rows = pairLiteralDynamicCodeSources(entry, files, texts);
    expect(rows.filter((item) => item.observedArguments)).toHaveLength(2);
    expect(verifyLiteralDynamicCodeSources(rows, files, entry).knownFunctionSites?.size).toBe(2);
  });

  it("drops oversized profiles before matching and preserves ordinary literal sites", () => {
    const many = Array.from({ length: 17 }, (_, i) => ["x", "return " + i]);
    const literal = literalDynamicCodeTexts(entry.fileName, entry.text, false, [dep]);
    for (const profile of [many, [["x", "return 1" + " ".repeat(200_001)]]]) {
      expect(literalDynamicCodeTexts(entry.fileName, entry.text, false, [dep], profile)).toEqual(literal);
    }
    const repeats = Array.from({ length: 24 }, () => [...increment]);
    expect(literalDynamicCodeTexts(entry.fileName, entry.text, false, [dep], repeats)).toHaveLength(2);
  });

  it.each([
    'function f(Function,b){return Function("x",b)}',
    'function f(b){return Function?.("x",b)}',
    'function f(b){return new Function("x",...b)}',
    'function f(b){return Function("z",b)}',
    "function f(a,b){return Function(a,b)}",
  ])("excludes %s", (source) => {
    expect(literalDynamicCodeTexts(entry.fileName, entry.text, false, [script("make.js", source)], samples)).toEqual(
      [],
    );
  });

  it.each(["standalone", "linear"] as const)(
    "checks every argument on %s and refuses an unknown body",
    async (target) => {
      const program = typedEntryProgram(moduleSource, [
        { name: "run", arity: 1 },
        { name: "other", arity: 0 },
      ]);
      const build = await compilePreparedBenchmark({ ...program, observedFunctionTexts: samples }, { target });
      if (!build.ok) throw Error(build.error);
      const { instance } = await WebAssembly.instantiate(build.binary as BufferSource, {});
      const api = instance.exports as Record<string, (n?: number) => number>;
      api.__module_init?.();
      expect(api.other!()).toBe(3);
      expect(api.run!(8)).toBe(9);
      expect(api.run!(-3)).toBe(-6);
      expect(() => api.run!(0)).toThrow();
    },
    90000,
  );
});

it("starts the observed package probe without an adapter manifest", () => {
  const dir = mkdtempSync(join(tmpdir(), "observed-package-"));
  try {
    const probe = fileURLToPath(new URL("./helpers/compile-project-run-probe.mjs", import.meta.url));
    const entry = join(dir, "driver.mjs");
    writeFileSync(join(dir, "make.mjs"), 'export function apply(body,x) { return new Function("x",body)(x); }');
    writeFileSync(
      entry,
      'import {apply} from "./make.mjs"; const initial = 7; export function runCase() { return apply("return x + 12",initial); }',
    );
    const output = execFileSync(
      process.execPath,
      ["--import", "tsx", probe, entry, "{}", "runCase", "--observe-functions"],
      {
        encoding: "utf8",
        timeout: 45_000,
      },
    );
    expect(JSON.parse(output.split("__JS2_COMPILE_PROJECT_RUN_PROBE__").at(-1)!)).toMatchObject({
      success: true,
      valid: true,
      runtime: { ran: true, value: 19, error: null },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
