// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10727) A compile analyzes a program up to four times: as given, with the console library, and with the text of a
// `Function` call. Of a large program only the last syntax tree is in memory while its module is made.
import { queryObjects } from "node:v8";
import { afterEach, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { subscribePreparedIrProgram } from "../src/ir/prepared-program/program-observation.js";
import * as prepared from "../src/test262/test262-prepared-entry.js";
import { KeptAnalysis } from "../src/test262/kept-analysis.js";
import { analyzeMultiSource } from "../src/checker/index.js";
import { ts } from "../src/ts-api.js";

const SourceFile = ts.createSourceFile("any.js", "", ts.ScriptTarget.Latest).constructor as new () => ts.SourceFile;
const PAIR = "export class Pair { constructor(v) { this.v = v; } sum() { return this.v + this.v; } }";
const ENTRY = `import { Pair } from "./pair.js";
const realm = Function("return this")();
export function run(name) { return name + new Pair(2).sum() + typeof realm; }
`;
const PRINTS = "export function tell(value) { console.log(value); }\n";
/** As long as a program has to be before it pays to analyze it again. */
const PADDING = `/*${"-".repeat(250_000)}*/`;

let unsubscribe = () => {};
afterEach(() => unsubscribe());

/** How many are alive. Each test has a name of its own, because caches keep the last program's. */
const treesOf = (name: string): number =>
  (queryObjects(SourceFile, { format: "summary" }) as string[]).filter((file) => file.includes(`fileName: '${name}'`))
    .length;

/** The syntax trees of the entry that are alive as each try of the compile starts to lower it. Every try fails. */
async function treesPerTry(name: string, entry: string): Promise<number[]> {
  const alive: number[] = [];
  const stop: NonNullable<Parameters<typeof prepared.compileMulti>[4]> = () => {
    alive.push(treesOf(name));
    return { kind: "presentation-unsupported", gaps: [{ field: "graph", code: "stop", detail: "the test's end" }] };
  };
  const options = {
    target: "standalone",
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  } as const;
  const result = await prepared.compileMulti({ [name]: entry, "pair.js": PAIR }, name, options, undefined, stop);
  expect(result.errors).toMatchObject([{ code: "stop" }]);
  return alive;
}

it("holds one syntax tree of a large program, and that of the last try at the next", async () => {
  // With the console library and the text, without the text, and the same without the library.
  expect(await treesPerTry("large.js", ENTRY + PRINTS + PADDING)).toEqual([1, 2, 2, 2]);
});

it("keeps those of a small one for the next try", async () => {
  expect(Math.max(...(await treesPerTry("small.js", ENTRY + PRINTS)))).toBeGreaterThan(1);
});

it("holds none of the check before the compile when the module is made", async () => {
  let alive: number | undefined;
  unsubscribe = subscribePreparedIrProgram(({ phase }) => {
    if (phase === "emission-started") alive = treesOf("whole.js");
  });
  const result = await compileMulti({ "whole.js": ENTRY + PADDING, "pair.js": PAIR }, "whole.js", {
    target: "standalone",
    ir: true,
    allowJs: true,
    optimize: false,
  });
  expect(result.success).toBe(true);
  expect(alive).toBe(1);
}, 60_000);

it.each([
  ["a large program", PADDING, 2],
  ["a small one", "", 1],
])("analyzes %s again only if it is asked after another took its place", (_, padding, analyses) => {
  let made = 0;
  const kept = new KeptAnalysis(() => {
    made++;
    return analyzeMultiSource({ "main.js": `let a = 1;${padding}` }, "main.js", undefined, { allowJs: true });
  });
  expect(kept.ast).toBe(kept.ast);
  expect(made).toBe(1);
  kept.release();
  expect(kept.ast.entryFile.text).toContain("let a = 1;");
  expect(made).toBe(analyses);
});
