// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9389 — `import … with { type: "json" }` of a JSON file that the CommonJS loader graph supplies: a package whose
// `main` is a `.json` file, also where the program `require`s the file too.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { ModuleResolver } from "../src/index.js";
import { resolveCjsLoaderGraph } from "../src/node/commonjs/cjs-loader-graph.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** What the exported `result` of `main.mjs` answers, a number. */
async function resultOf(files: Record<string, string>): Promise<number> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-9389-")));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const main = join(root, "main.mjs");
  const graph = resolveCjsLoaderGraph(main, root, new ModuleResolver(root, { allowJs: true, target: "standalone" }));
  const key = graph.fileKeys.get(main)!;
  const driver = `import { result } from ${JSON.stringify(key)};\nexport function answer() { return result(); }\n`;
  const typed = typedEntryProgram(driver, [{ name: "answer", arity: 0 }]);
  const build = await compilePreparedBenchmark(
    { files: { ...graph.files, ...typed.files }, entry: typed.entry, projectResolutions: graph.projectResolutions },
    { target: "standalone" },
  );
  if (!build.ok) throw new Error(`${build.stage}: ${build.error}`);
  const { exports } = (await WebAssembly.instantiate(build.binary, {})).instance;
  (exports.__module_init as (() => void) | undefined)?.();
  return (exports.answer as () => number)();
}

const PACKAGE = {
  "node_modules/table/package.json": `{ "name": "table", "version": "1.0.0", "main": "dist/index.json", "types": "dist/index.d.ts" }`,
  "node_modules/table/dist/index.d.ts": `declare const table: { next: { size: number } };\nexport default table;\n`,
  "node_modules/table/dist/index.json": `{ "next": { "size": 7 } }`,
};

describe("#9389 a JSON file of the loader graph, imported as JSON", () => {
  it("is the main file of a package", { timeout: 120_000 }, async () => {
    const main = `import table from "table" with { type: "json" }; export function result() { return table.next.size; }`;
    expect(await resultOf({ ...PACKAGE, "main.mjs": main })).toBe(7);
  });

  it("is required elsewhere too", { timeout: 120_000 }, async () => {
    const main = `import table from "table" with { type: "json" }; import size from "./size.cjs";
      export function result() { return table.next.size + size(); }`;
    const size = `module.exports = () => require("table").next.size;`;
    expect(await resultOf({ ...PACKAGE, "main.mjs": main, "size.cjs": size })).toBe(14);
  });
});
