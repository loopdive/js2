// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9974) `js2wasm explain` names the code that takes the type analysis the most work. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { analysisCosts } from "../src/compiler/analysis-costs.js";
import { compile } from "../src/index.js";
import { programTypes, reportedTypes } from "../src/ir/analysis/object-flow/whole-program.js";
import { createModuleExports } from "../src/ir/modules/module-export-resolution.js";
import { type AnalysisCosts, analysisCostLines } from "../src/ir/text/analysis-costs.js";
import { ts } from "../src/ts-api.js";

// The path of every user, not the one that this repository's tests set (#9177).
beforeAll(() => void vi.stubEnv("JS2WASM_DEFAULT_PATH", undefined));
afterAll(() => void vi.unstubAllEnvs());
// A compile does not give way to the messages of the test runner.
afterEach(() => new Promise<void>((done) => void setImmediate(done)));

const each = (line: (name: string, index: number) => string, count = 40): string =>
  Array.from({ length: count }, (_, index) => line(`f${index}`, index)).join("\n");

/** Getters for functions, as a bundler exports them, on an object that code outside can get. */
const program = (define: string, count?: number): string => `const all = {};
${define}
${each((name, index) => `function ${name}(o) { return { a: o.x${index}, b: o.y, c: o.z }; }`, count)}
export function run(o, key) {
  const out = [];
  ${each((name) => `out.push(${name}(o), all.${name}(o).a);`, count)}
  o[key] = all;
  return out;
}`;
const helper = (
  count?: number,
): string => `const define = (to, from) => { for (const name in from) Object.defineProperty(to, name, { get: from[name] }); };
define(all, { ${each((name) => `${name}: () => ${name},`, count)} });`;
const SPELLED = each((name) => `Object.defineProperty(all, "${name}", { get: () => ${name} });`);

async function costsOf(source: string): Promise<AnalysisCosts> {
  const result = await compile(source, { fileName: "app.js", allowJs: true, performanceReport: "unknowns" });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result.performanceReport!.unknowns!.analysis;
}

/** What a compile of `source` finds, and then the report, without the rest of the compile. */
function analysed(source: string): AnalysisCosts {
  const file = ts.createSourceFile("/app.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const options = { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest };
  const isFile = (name: string): boolean => name === file.fileName;
  const host = {
    ...ts.createCompilerHost(options),
    fileExists: isFile,
    getSourceFile: (name: string) => (isFile(name) ? file : undefined),
  };
  const checker = ts.createProgram([file.fileName], options, host).getTypeChecker();
  const program = { sourceFiles: [file], entry: file, isScript: false };
  const exports = createModuleExports(checker, [file]);
  programTypes(program, checker, exports);
  const { work, isOverLimit } = reportedTypes(program, checker, exports)!;
  return analysisCosts(work, [file], isOverLimit);
}

describe("#9974 what makes a program slow to analyse", () => {
  it("names the helper whose getters run at reads all over the program, and a fix that works", async () => {
    const { costs, isOverLimit } = await costsOf(program(helper()));
    expect(isOverLimit).toBe(false);
    expect(costs[0]).toMatchObject({
      what: expect.stringContaining("can not tell the names"),
      place: { file: "app.js", line: 2, code: expect.stringMatching(/^Object\.defineProperty\(to, name/) },
      fix: "write out the names",
    });
    expect(costs[0]!.share).toBeGreaterThan(0.3);
    const spelled = await costsOf(program(SPELLED));
    expect(spelled.costs.filter(({ fix }) => fix !== undefined)).toEqual([]);
  });

  // Without its exports, nothing of the program would be reached.
  const exported = (count: number): string => `${program(helper(count), count)}\nexport { all };`;

  it("gives the same shares in each run, which are parts of one whole", () => {
    const { costs } = analysed(exported(80));
    expect(costs[0]).toMatchObject({ place: { code: expect.stringMatching(/^Object\.defineProperty\(to, name/) } });
    expect(costs.reduce((sum, { share }) => sum + share, 0)).toBeLessThanOrEqual(1);
    expect(analysed(exported(80)).costs).toEqual(costs);
  });

  it("tells where a compile gives up", () => {
    expect(analysed(exported(80)).isOverLimit).toBe(true);
    expect(analysed(exported(20)).isOverLimit).toBe(false);
  });

  it("does not blame a copy of getters for the reads that find them in their class", () => {
    const getters = each((name) => `get ${name}() { return this.o.${name}; }`, 60);
    const source = `class P { constructor(o) { this.o = o; } ${getters} }
const rare = {};
for (const key of Object.getOwnPropertyNames(P.prototype))
  Object.defineProperty(rare, key, Object.getOwnPropertyDescriptor(P.prototype, key));
export function run(o, k) { const p = new P(o); const out = []; ${each(() => "out.push(p[k]);", 400)} return out; }`;
    const copy = analysed(source).costs.find(({ place }) => place.code.startsWith("Object.defineProperty"));
    // Its own part is a tenth; the reads of `p` made it 83 % before they counted for the class.
    expect(copy?.share ?? 0).toBeLessThan(0.2);
  });

  it("has no fix where the names are written out and js2 does not see them", () => {
    const getters = each((name) => `${name}: { get: () => ${name} },`, 80);
    const { costs } = analysed(`${program(`Object.defineProperties(all, { ${getters} });`, 80)}\nexport { all };`);
    expect(costs.filter(({ fix }) => fix !== undefined)).toEqual([]);
  });

  it("says nothing of a program that takes little work", async () => {
    expect(await costsOf("export function sum(a, b) { return a + b; }")).toEqual({ costs: [], isOverLimit: false });
  });
});

describe("#9974 the text of the report", () => {
  const cost = {
    what: "it runs often",
    place: { file: "app.js", line: 3, column: 1, code: "define(all)" },
    share: 0.5,
  };

  it("shows the share of the work, that of the source, and the fix", () => {
    const text = analysisCostLines({ costs: [{ ...cost, ofSource: 0.01, fix: "spell it" }], isOverLimit: false });
    expect(text.slice(1)).toEqual([
      "  50.0 %  app.js:3  define(all)",
      "          it runs often; without the functions in it, it is 1.0 % of the source",
      "          fix: spell it",
    ]);
  });

  it("tells that a compile gives up, also where no code stands out", () => {
    expect(analysisCostLines({ costs: [], isOverLimit: true }).join(" ")).toContain("It gives up");
    expect(analysisCostLines({ costs: [], isOverLimit: false })).toEqual([]);
  });
});
