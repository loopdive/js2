// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import {
  literalDynamicCodeTexts,
  pairLiteralDynamicCodeSources,
  verifyLiteralDynamicCodeSources,
} from "../src/ir/eval/literal-dynamic-code.js";
import { ts } from "../src/ts-api.js";
import { popularSpecs } from "./dogfood/popular/operations.mjs";

const parts = ["left", "right", "return left - right"];
const script = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
const entry = script("entry.js", 'import "./make.js";');
const discover = (source: string) =>
  literalDynamicCodeTexts(entry.fileName, entry.text, false, [script("make.js", source)], [parts]);

describe("#10277 observed Function parameters", () => {
  it("uses the existing guarded profile for the three original Ajv inputs", () => {
    const { ajv } = popularSpecs;
    expect(ajv.observeFunctions).toBe(true);
    expect(ajv.sampleOp).toBe("Ajv.validate(string schema)");
    expect(ajv.samples).toEqual(["a", "abc", "longer"]);
    expect(ajv.operation).toContain("minLength: 3");
  });

  it("keeps literal filters and excludes spread, shadowed, optional and non-template arguments", () => {
    expect(discover('new Function(`${names.left}`, "right", body)').map((row) => row.pieces)).toEqual([parts]);
    for (const source of [
      'new Function(`${names.left}`, "other", body)',
      'new Function(`prefix${names.left}`, "right", body)',
      "new Function(`${names.left}`, ...args, body)",
      'new Function(`${names.left}`, "right", ...body)',
      'function wrap(Function) { return Function(`${names.left}`, "right", body) }',
      'Function?.(`${names.left}`, "right", body)',
      'new Function(names.left, "right", body)',
    ])
      expect(discover(source)).toEqual([]);
  });

  it("rejects a missing parameter even when a template can match any string", () => {
    const dep = script("make.js", "new Function(`${name}`, body);");
    const body = "return typeof x === 'number' ? 101 : 201";
    const sparse = new Array<string>(2);
    sparse[1] = body;
    const dense = ["x", body];
    const rows = literalDynamicCodeTexts(entry.fileName, entry.text, false, [dep], [sparse, dense]);
    expect(rows.map((row) => row.observedArguments)).toEqual([dense]);
  });

  it("replays overlapping literal and template sites in profile order", () => {
    const dep = script("make.js", 'new Function("y", body); new Function(`${name}`, body);');
    const x = ["x", "return x"];
    const y = ["y", "return y"];
    const added = literalDynamicCodeTexts(entry.fileName, entry.text, false, [dep], [x, y]);
    expect(added.map((row) => row.pieces)).toEqual([y, x, y]);
    const files = [entry, dep, ...added.map(({ name, text }) => script(name, text))];
    const rows = pairLiteralDynamicCodeSources(entry, files, added);
    expect(rows.map((row) => row.observedArguments)).toEqual([y, x, y]);
    const receipt = verifyLiteralDynamicCodeSources(rows, files, entry);
    expect([...receipt.knownFunctionSites!.values()].map((group) => group.map((row) => row.pieces))).toEqual([
      [y],
      [x, y],
    ]);
  });

  it.each(["standalone", "linear"] as const)(
    "checks constructor, every argument and evaluation order on %s",
    async (target) => {
      const source = `export function run(mode) {
      let seen = "";
      function get(name) { seen += name; return name; }
      const body = mode === 3 ? "return 100" : "return left - right";
      if (mode === 4) globalThis.Function = function Replaced(a, b, text) {
        if (a !== "left" || b !== "right" || text !== body) throw 1;
        return function () { return 73; };
      };
      const fn = new Function(\`\${get(mode === 1 ? "other" : "left")}\`, \`\${get(mode === 2 ? "other" : "right")}\`, body);
      if (seen !== "leftright") return -1;
      return fn(9, 2);
    }`;
      const program = typedEntryProgram(source, [{ name: "run", arity: 1 }]);
      const build = await compilePreparedBenchmark({ ...program, observedFunctionTexts: [parts] }, { target });
      if (!build.ok) throw Error(build.error);
      const module = await WebAssembly.compile(build.binary as BufferSource);
      expect(WebAssembly.Module.imports(module)).toEqual([]);
      const run = (mode: number) => {
        const { exports } = new WebAssembly.Instance(module);
        (exports.__module_init as (() => void) | undefined)?.();
        return (exports.run as (mode: number) => number)(mode);
      };
      expect(run(0)).toBe(7);
      for (const mode of [1, 2, 3]) expect(() => run(mode)).toThrow();
      expect(run(4)).toBe(73);
    },
    90_000,
  );
});
